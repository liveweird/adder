package ch.nokillswit

import ch.nokillswit.auth.sso.SsoStore
import ch.nokillswit.infra.db.R2dbcDatabaseKey
import ch.nokillswit.users.UserRole
import io.ktor.server.testing.testApplication
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class SsoHandoffTest {
    @Test
    fun `zero capacity refuses new replay state and handoffs`() = testApplication {
        usePostgresTestcontainer()
        val store = SsoStore(application.attributes[R2dbcDatabaseKey], handoffCap = 0, stateCap = 0)
        val userId = TestUsers.seed(uniqueEmail("sso-capacity"), "pw-123456789", role = UserRole.USER)

        assertFailsWith<SsoStore.CapacityExceededException> {
            store.firstUseState("state-${UUID.randomUUID()}", Long.MAX_VALUE)
        }
        assertFailsWith<SsoStore.CapacityExceededException> {
            store.issueHandoff(
                userId,
                credentialRevision = 0,
                expectedBindHash = ByteArray(32),
                expectedProviderHash = "a".repeat(64),
            )
        }
    }

    @Test
    fun `an expired handoff is rejected and removed without affecting a new handoff`() = testApplication {
        usePostgresTestcontainer()
        val store = SsoStore(application.attributes[R2dbcDatabaseKey])
        val userId = TestUsers.seed(uniqueEmail("sso-expired-handoff"), "pw-123456789", role = UserRole.USER)
        val binding = ByteArray(32) { 7 }
        val provider = UUID.randomUUID().toString().replace("-", "").repeat(2)
        val expiredCode = store.issueHandoff(userId, credentialRevision = 11, binding, provider)
        expireHandoff(userId, credentialRevision = 11)

        assertNull(store.consumeHandoff(expiredCode, binding, provider))
        val currentCode = store.issueHandoff(userId, credentialRevision = 12, binding, provider)
        val current = assertNotNull(store.consumeHandoff(currentCode, binding, provider))
        assertEquals(12L, current.credentialRevision)
        assertEquals("Handoff(userId=$userId)", current.toString())
    }

    private fun expireHandoff(userId: UInt, credentialRevision: Long) {
        PostgresTestSupport.connect().use { connection ->
            connection.prepareStatement(
                "UPDATE sso_handoffs SET expires_at = 0 WHERE user_id = ? AND credential_revision = ?",
            ).use { statement ->
                statement.setLong(1, userId.toLong())
                statement.setLong(2, credentialRevision)
                assertEquals(1, statement.executeUpdate())
            }
        }
    }
}
