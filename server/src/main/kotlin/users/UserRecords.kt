package ch.nokillswit.users

import ch.nokillswit.infra.catchingFailures
import ch.nokillswit.infra.db.active
import ch.nokillswit.infra.notify.notifyLiveAccount
import ch.nokillswit.infra.validation.canonicalEmail
import ch.nokillswit.plugins.isUniqueViolation
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.toList
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.core.vendors.ForUpdateOption
import org.jetbrains.exposed.v1.r2dbc.*
import org.jetbrains.exposed.v1.r2dbc.transactions.suspendTransaction
import org.jetbrains.exposed.v1.r2dbc.update

/** Materializes user records and owns the persistence boundary for their optional SSO identity. */
internal class UserRecords(private val database: R2dbcDatabase) {
    suspend fun materialize(row: ResultRow): User = materialize(row, featuresOf(row[UserService.Users.id].value))

    fun materialize(row: ResultRow, disabledFeatures: Set<Feature>): User = User(
        name = row[UserService.Users.name],
        email = row[UserService.Users.email],
        passwordHash = row[UserService.Users.passwordHash],
        role = UserRole.valueOf(row[UserService.Users.role]),
        disabledFeatures = disabledFeatures,
        passwordChangedAt = row[UserService.Users.passwordChangedAt],
        credentialRevision = row[UserService.Users.credentialRevision],
        language = row[UserService.Users.language],
    )

    suspend fun disabledFeaturesByUserIds(ids: List<UInt>): Map<UInt, List<Feature>> =
        if (ids.isEmpty()) emptyMap()
        else UserService.UserDisabledFeatures.selectAll()
            .where { UserService.UserDisabledFeatures.userId inList ids }
            .toList()
            .groupBy(
                { it[UserService.UserDisabledFeatures.userId].value },
                { Feature.valueOf(it[UserService.UserDisabledFeatures.feature]) },
            )

    /** The callback snapshot is serialized with identity and eligibility-changing writes. */
    suspend fun findSsoUser(issuer: String, subject: String, email: String): Pair<UInt, User>? = suspendTransaction(database) {
        val row = UserService.Users.selectAll().where {
            (UserService.Users.ssoIssuer eq issuer) and
                (UserService.Users.ssoSubject eq subject) and UserService.Users.active()
        }.forUpdate(ForUpdateOption.PostgreSQL.ForNoKeyUpdate).toList().singleOrNull() ?: return@suspendTransaction null
        val id = row[UserService.Users.id].value
        val user = materialize(row)
        (id to user).takeIf { user.email == canonicalEmail(email) && user.ssoEligible }
    }

    /** An old handoff cannot cross any identity, role, email, MFA, or password revision. */
    suspend fun readSsoUser(userId: UInt, credentialRevision: Long): User? = suspendTransaction(database) {
        val row = UserService.Users.selectAll().where {
            (UserService.Users.id eq userId) and
                (UserService.Users.credentialRevision eq credentialRevision) and UserService.Users.active()
        }.forUpdate(ForUpdateOption.PostgreSQL.ForNoKeyUpdate).toList().singleOrNull() ?: return@suspendTransaction null
        materialize(row).takeIf { it.ssoEligible && row[UserService.Users.ssoIssuer] != null }
    }

    suspend fun ssoIdentity(id: UInt): SsoIdentityStanding? = suspendTransaction(database) {
        UserService.Users.select(UserService.Users.ssoIssuer, UserService.Users.ssoSubject)
            .where { (UserService.Users.id eq id) and UserService.Users.active() }
            .toList().singleOrNull()?.let { row ->
                val issuer = row[UserService.Users.ssoIssuer]
                val subject = row[UserService.Users.ssoSubject]
                SsoIdentityStanding(if (issuer == null || subject == null) null else SsoIdentity(issuer, subject))
            }
    }

    suspend fun assignSsoIdentity(id: UInt, issuer: String, subject: String): SsoAssignment {
        require(issuer.isNotEmpty() && issuer.length <= MAX_SSO_ISSUER_LENGTH)
        validateSsoSubject(subject)
        return catchingFailures({
            suspendTransaction(database) {
                val row = UserService.Users.selectAll()
                    .where { (UserService.Users.id eq id) and UserService.Users.active() }
                    .forUpdate(ForUpdateOption.PostgreSQL.ForNoKeyUpdate).toList().singleOrNull()
                    ?: return@suspendTransaction SsoAssignment.NOT_FOUND
                if (!materialize(row).ssoEligible) return@suspendTransaction SsoAssignment.INELIGIBLE
                if (row[UserService.Users.ssoIssuer] == issuer && row[UserService.Users.ssoSubject] == subject) {
                    return@suspendTransaction SsoAssignment.UNCHANGED
                }
                val occupied = UserService.Users.select(UserService.Users.id).where {
                    (UserService.Users.ssoIssuer eq issuer) and (UserService.Users.ssoSubject eq subject)
                }.limit(1).toList().isNotEmpty()
                if (occupied) return@suspendTransaction SsoAssignment.IDENTITY_CONFLICT
                UserService.Users.update({ UserService.Users.id eq id }) {
                    it[ssoIssuer] = issuer
                    it[ssoSubject] = subject
                    it[credentialRevision] = credentialRevision + 1
                }
                notifyLiveAccount(id)
                SsoAssignment.ASSIGNED
            }
        }) { failure ->
            if (failure.isUniqueViolation()) SsoAssignment.IDENTITY_CONFLICT else throw failure
        }
    }

    /** Returns true only for the transaction that removes an active user's assignment. */
    suspend fun clearSsoIdentity(id: UInt): Boolean = suspendTransaction(database) {
        val row = UserService.Users.select(UserService.Users.ssoIssuer)
            .where { (UserService.Users.id eq id) and UserService.Users.active() }
            .forUpdate(ForUpdateOption.PostgreSQL.ForNoKeyUpdate).toList().singleOrNull() ?: return@suspendTransaction false
        if (row[UserService.Users.ssoIssuer] == null) return@suspendTransaction false
        UserService.Users.update({ UserService.Users.id eq id }) {
            it[ssoIssuer] = null
            it[ssoSubject] = null
            it[credentialRevision] = credentialRevision + 1
        }
        notifyLiveAccount(id)
        true
    }

    suspend fun featuresOf(id: UInt): Set<Feature> = UserService.UserDisabledFeatures.selectAll()
        .where { UserService.UserDisabledFeatures.userId eq id }
        .map { Feature.valueOf(it[UserService.UserDisabledFeatures.feature]) }
        .toList().toSet()

    private val User.ssoEligible: Boolean
        get() = role == UserRole.USER && Feature.MFA in disabledFeatures
}
