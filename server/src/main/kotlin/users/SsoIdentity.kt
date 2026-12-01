package ch.nokillswit.users

import ch.nokillswit.audit.audit
import ch.nokillswit.authz.ConflictException
import ch.nokillswit.authz.NotFoundException
import ch.nokillswit.authz.caller
import ch.nokillswit.authz.requireAdmin
import ch.nokillswit.infra.ProblemTypes
import io.ktor.http.HttpStatusCode
import io.ktor.server.plugins.BadRequestException
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.put
import kotlinx.serialization.Serializable

const val MAX_SSO_ISSUER_LENGTH = 512
const val MAX_SSO_SUBJECT_LENGTH = 255

@Serializable
data class SsoIdentity(val issuer: String, val subject: String)

@Serializable
data class SsoIdentityResponse(val identity: SsoIdentity?)

@Serializable
data class SsoIdentityUpdateRequest(val subject: String)

data class SsoIdentityStanding(val identity: SsoIdentity?)

enum class SsoAssignment { ASSIGNED, UNCHANGED, NOT_FOUND, INELIGIBLE, IDENTITY_CONFLICT }

/** OIDC `sub` is opaque and case-sensitive. This surface accepts visible ASCII without trimming or folding. */
internal fun validateSsoSubject(subject: String) {
    if (subject.isEmpty() || subject.length > MAX_SSO_SUBJECT_LENGTH || subject.any { it.code !in 0x21..0x7e }) {
        throw BadRequestException("subject must be 1 to $MAX_SSO_SUBJECT_LENGTH visible ASCII characters")
    }
}

/** Mounted by the SSO module so its validated configured issuer is the only issuer an administrator can assign. */
internal fun Route.ssoIdentityRoutes(users: UserService, issuer: String?) {
    fun target(raw: String?): UInt = raw?.toUIntOrNull() ?: throw BadRequestException("id must be an unsigned integer")

    get("/api/v1/users/{id}/sso") {
        requireAdmin(call.caller())
        val standing = users.ssoIdentity(target(call.parameters["id"])) ?: throw NotFoundException("User not found")
        call.respond(HttpStatusCode.OK, SsoIdentityResponse(standing.identity))
    }
    put("/api/v1/users/{id}/sso") {
        val caller = call.caller()
        requireAdmin(caller)
        val userId = target(call.parameters["id"])
        val request = call.receive<SsoIdentityUpdateRequest>()
        validateSsoSubject(request.subject)
        val configuredIssuer = issuer ?: throw ConflictException(
            "Single sign-on is disabled",
            problemType = ProblemTypes.SSO_DISABLED,
        )
        when (users.assignSsoIdentity(userId, configuredIssuer, request.subject)) {
            SsoAssignment.NOT_FOUND -> throw NotFoundException("User not found")
            SsoAssignment.INELIGIBLE -> throw ConflictException(
                "Administrator and email-MFA accounts cannot use single sign-on",
                problemType = ProblemTypes.SSO_INELIGIBLE,
            )
            SsoAssignment.IDENTITY_CONFLICT -> throw ConflictException(
                "This single sign-on identity is already assigned",
                problemType = ProblemTypes.SSO_IDENTITY_CONFLICT,
            )
            SsoAssignment.ASSIGNED -> audit(
                "user.sso_assigned",
                "byUserId" to caller.userId.toLong(),
                "targetUserId" to userId.toLong(),
            )
            SsoAssignment.UNCHANGED -> Unit
        }
        call.respond(HttpStatusCode.NoContent)
    }
    delete("/api/v1/users/{id}/sso") {
        val caller = call.caller()
        requireAdmin(caller)
        val userId = target(call.parameters["id"])
        if (!users.clearSsoIdentity(userId)) throw NotFoundException("Single sign-on identity not found")
        audit(
            "user.sso_unlinked",
            "byUserId" to caller.userId.toLong(),
            "targetUserId" to userId.toLong(),
        )
        call.respond(HttpStatusCode.NoContent)
    }
}
