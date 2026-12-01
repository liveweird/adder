package ch.nokillswit.auth.sso

import ch.nokillswit.users.UserService

internal class SsoAccountRefusedException(val reason: String) : RuntimeException(reason)
internal class SsoResolved(val userId: UInt, val credentialRevision: Long)

internal class SsoAccounts(private val users: UserService) {
    suspend fun resolve(issuer: String, token: VerifiedIdToken): SsoResolved {
        val (userId, user) = users.findSsoUser(issuer, token.subject, token.email)
            ?: throw SsoAccountRefusedException("not_linked")
        return SsoResolved(userId, user.credentialRevision)
    }
}
