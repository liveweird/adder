package ch.nokillswit.auth.sso

import ch.nokillswit.users.UserService
import io.ktor.util.AttributeKey
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import kotlinx.coroutines.flow.toList
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.r2dbc.R2dbcDatabase
import org.jetbrains.exposed.v1.r2dbc.*
import org.jetbrains.exposed.v1.r2dbc.transactions.suspendTransaction
import org.jetbrains.exposed.v1.r2dbc.transactions.TransactionManager

val SsoStoreKey = AttributeKey<SsoStore>("SsoStore")

private const val HANDOFF_CODE_BYTES = 32
internal const val MAX_SSO_HANDOFF_CODE_LENGTH = (HANDOFF_CODE_BYTES * 4 + 2) / 3
private const val HANDOFF_TTL_MILLIS = 60_000L
private const val STATE_RETENTION_MILLIS = 10 * 60 * 1000L
private const val MAX_PENDING_HANDOFFS = 10_000L
private const val MAX_TRACKED_STATES = 10_000L
private const val STORE_ADVISORY_LOCK = 0x53534f41L
private const val DATABASE_NOW = "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint"

class SsoStore(
    private val database: R2dbcDatabase,
    private val handoffCap: Long = MAX_PENDING_HANDOFFS,
    private val stateCap: Long = MAX_TRACKED_STATES,
) {
    object SeenStates : Table("sso_seen_states") {
        val stateHash = char("state_hash", 64)
        val expiresAt = long("expires_at")
        override val primaryKey = PrimaryKey(stateHash)
    }

    object Handoffs : Table("sso_handoffs") {
        val codeHash = char("code_hash", 64)
        val userId = reference("user_id", UserService.Users)
        val credentialRevision = long("credential_revision")
        val bindHash = binary("bind_hash", 32)
        val providerHash = char("provider_hash", 64)
        val expiresAt = long("expires_at")
        override val primaryKey = PrimaryKey(codeHash)
    }

    class CapacityExceededException : RuntimeException("SSO transient state capacity is exhausted")

    class Handoff(val userId: UInt, val credentialRevision: Long) {
        override fun toString(): String = "Handoff(userId=$userId)"
    }

    suspend fun firstUseState(state: String, expiresAt: Long): Boolean = suspendTransaction(database) {
        exec("SELECT pg_advisory_xact_lock(?)", listOf(LongColumnType() to STORE_ADVISORY_LOCK)) { Unit }?.toList()
        val now = databaseNow()
        SeenStates.deleteWhere { SeenStates.expiresAt lessEq now }
        val hash = sha256(state)
        if (SeenStates.selectAll().where { SeenStates.stateHash eq hash }.count() != 0L) return@suspendTransaction false
        if (SeenStates.selectAll().count() >= stateCap) throw CapacityExceededException()
        SeenStates.insert {
            it[stateHash] = hash
            it[SeenStates.expiresAt] = maxOf(expiresAt, now + STATE_RETENTION_MILLIS)
        }
        true
    }

    suspend fun issueHandoff(
        userId: UInt,
        credentialRevision: Long,
        expectedBindHash: ByteArray,
        expectedProviderHash: String,
    ): String = suspendTransaction(database) {
        exec("SELECT pg_advisory_xact_lock(?)", listOf(LongColumnType() to STORE_ADVISORY_LOCK)) { Unit }?.toList()
        val now = databaseNow()
        Handoffs.deleteWhere { expiresAt lessEq now }
        if (Handoffs.selectAll().count() >= handoffCap) throw CapacityExceededException()
        val code = randomCode()
        Handoffs.insert {
            it[codeHash] = sha256(code)
            it[Handoffs.userId] = userId
            it[Handoffs.credentialRevision] = credentialRevision
            it[bindHash] = expectedBindHash
            it[providerHash] = expectedProviderHash
            it[expiresAt] = now + HANDOFF_TTL_MILLIS
        }
        code
    }

    suspend fun consumeHandoff(code: String, expectedBindHash: ByteArray, expectedProviderHash: String): Handoff? =
        suspendTransaction(database) {
            val hash = sha256(code)
            val row = Handoffs.selectAll().where { Handoffs.codeHash eq hash }.forUpdate().toList().singleOrNull()
                ?: return@suspendTransaction null
            if (row[Handoffs.expiresAt] <= databaseNow()) {
                Handoffs.deleteWhere { Handoffs.codeHash eq hash }
                return@suspendTransaction null
            }
            if (!MessageDigest.isEqual(row[Handoffs.bindHash], expectedBindHash) ||
                row[Handoffs.providerHash] != expectedProviderHash
            ) {
                return@suspendTransaction null
            }
            Handoffs.deleteWhere { Handoffs.codeHash eq hash }
            Handoff(row[Handoffs.userId].value, row[Handoffs.credentialRevision])
        }

    private suspend fun databaseNow(): Long = TransactionManager.current().exec(
        DATABASE_NOW,
        explicitStatementType = org.jetbrains.exposed.v1.core.statements.StatementType.SELECT,
    ) { result -> result.get(0, Long::class.javaObjectType) }?.toList()?.single()
        ?: error("Database clock returned no row")

    private companion object {
        val random = SecureRandom()
        fun randomCode(): String = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(ByteArray(HANDOFF_CODE_BYTES).also(random::nextBytes))
        fun sha256(value: String): String = MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray()).joinToString("") { "%02x".format(it) }
    }
}
