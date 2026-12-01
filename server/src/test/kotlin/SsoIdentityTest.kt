package ch.nokillswit

import ch.nokillswit.users.Feature
import ch.nokillswit.users.SsoAssignment
import ch.nokillswit.users.SsoIdentityResponse
import ch.nokillswit.users.SsoIdentityUpdateRequest
import ch.nokillswit.users.UserRole
import ch.nokillswit.plugins.ProblemDetail
import io.ktor.client.call.body
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class SsoIdentityTest {
    private val issuer = "https://example.okta.com/oauth2/default"

    @Test
    fun `the ADMIN API assigns reads and removes an identity with guards before payloads`() = testApplication {
        configureApp(
            "sso.enabled" to "true",
            "sso.issuer" to issuer,
            "sso.clientId" to "adder-test",
            "sso.clientSecret" to "test-secret",
            "sso.redirectUri" to "http://localhost/api/v1/login/sso/callback",
        )
        startApplication()
        val admin = seededClient("sso-api-admin", role = UserRole.ADMIN)
        val userEmail = uniqueEmail("sso-api-user")
        val userId = TestUsers.seed(email = userEmail, password = "pw-123456789", role = UserRole.USER)
        val plain = authedClient(userEmail, "pw-123456789")
        assertEquals(HttpStatusCode.Forbidden, plain.get("/api/v1/users/$userId/sso").status)
        assertEquals(HttpStatusCode.Forbidden, plain.delete("/api/v1/users/$userId/sso").status)

        val anonymous = jsonClient().put("/api/v1/users/$userId/sso") {
            contentType(ContentType.Application.Json)
            setBody("not-json")
        }
        assertEquals(HttpStatusCode.Unauthorized, anonymous.status)
        val forbidden = plain.put("/api/v1/users/not-an-id/sso") {
            contentType(ContentType.Application.Json)
            setBody("not-json")
        }
        assertEquals(HttpStatusCode.Forbidden, forbidden.status)

        assertEquals(
            HttpStatusCode.NoContent,
            admin.putJson("/api/v1/users/$userId/sso", SsoIdentityUpdateRequest("api-subject")).status,
        )
        assertEquals(
            HttpStatusCode.NoContent,
            admin.putJson("/api/v1/users/$userId/sso", SsoIdentityUpdateRequest("api-subject")).status,
        )
        val identity = admin.get("/api/v1/users/$userId/sso").body<SsoIdentityResponse>().identity
        assertEquals(issuer, assertNotNull(identity).issuer)
        assertEquals("api-subject", identity.subject)
        assertEquals(HttpStatusCode.NoContent, admin.delete("/api/v1/users/$userId/sso").status)
        assertNull(admin.get("/api/v1/users/$userId/sso").body<SsoIdentityResponse>().identity)
        assertEquals(HttpStatusCode.NotFound, admin.delete("/api/v1/users/$userId/sso").status)
    }

    @Test
    fun `assignment is unavailable while SSO is disabled and unlink remains available`() = testApplication {
        usePostgresTestcontainer()
        val admin = seededClient("sso-off-admin", role = UserRole.ADMIN)
        val userId = TestUsers.seed(email = uniqueEmail("sso-off-user"), password = "pw-123456789", role = UserRole.USER)
        assertEquals(SsoAssignment.ASSIGNED, TestUsers.service.assignSsoIdentity(userId, issuer, "off-subject"))

        val disabled = admin.putJson("/api/v1/users/$userId/sso", SsoIdentityUpdateRequest("replacement"))
        assertEquals(HttpStatusCode.Conflict, disabled.status)
        assertEquals("urn:adder:problem:sso-disabled", disabled.body<ProblemDetail>().type)
        assertEquals(HttpStatusCode.NoContent, admin.delete("/api/v1/users/$userId/sso").status)
    }

    @Test
    fun `the ADMIN API reports invalid missing ineligible and reserved identities precisely`() = testApplication {
        configureApp(
            "sso.enabled" to "true",
            "sso.issuer" to issuer,
            "sso.clientId" to "adder-test",
            "sso.clientSecret" to "test-secret",
            "sso.redirectUri" to "http://localhost/api/v1/login/sso/callback",
        )
        startApplication()
        val adminEmail = uniqueEmail("sso-policy-admin")
        val adminId = TestUsers.seed(adminEmail, "pw-123456789", role = UserRole.ADMIN)
        val admin = authedClient(adminEmail, "pw-123456789")

        assertEquals(HttpStatusCode.BadRequest, admin.get("/api/v1/users/not-an-id/sso").status)
        assertEquals(HttpStatusCode.NotFound, admin.get("/api/v1/users/${UInt.MAX_VALUE}/sso").status)
        assertEquals(
            HttpStatusCode.BadRequest,
            admin.putJson("/api/v1/users/${UInt.MAX_VALUE}/sso", SsoIdentityUpdateRequest("contains a space")).status,
        )
        assertEquals(
            HttpStatusCode.NotFound,
            admin.putJson("/api/v1/users/${UInt.MAX_VALUE}/sso", SsoIdentityUpdateRequest("missing-subject")).status,
        )

        val ineligible = admin.putJson(
            "/api/v1/users/$adminId/sso",
            SsoIdentityUpdateRequest("admin-subject"),
        )
        assertEquals(HttpStatusCode.Conflict, ineligible.status)
        assertEquals("urn:adder:problem:sso-ineligible", ineligible.body<ProblemDetail>().type)

        val first = TestUsers.seed(uniqueEmail("sso-reserved-first"), "pw-123456789", role = UserRole.USER)
        val second = TestUsers.seed(uniqueEmail("sso-reserved-second"), "pw-123456789", role = UserRole.USER)
        assertEquals(
            HttpStatusCode.NoContent,
            admin.putJson("/api/v1/users/$first/sso", SsoIdentityUpdateRequest("reserved-api-subject")).status,
        )
        val conflict = admin.putJson(
            "/api/v1/users/$second/sso",
            SsoIdentityUpdateRequest("reserved-api-subject"),
        )
        assertEquals(HttpStatusCode.Conflict, conflict.status)
        assertEquals("urn:adder:problem:sso-identity-conflict", conflict.body<ProblemDetail>().type)
    }

    @Test
    fun `an assigned identity resolves only with its verified local email and current revision`() = testApplication {
        usePostgresTestcontainer()
        val email = uniqueEmail("sso-assigned")
        val id = TestUsers.seed(email = email, password = "pw-123456789", role = UserRole.USER)
        val before = assertNotNull(TestUsers.service.read(id))

        assertEquals(SsoAssignment.ASSIGNED, TestUsers.service.assignSsoIdentity(id, issuer, "00u-stable-subject"))
        val assigned = assertNotNull(TestUsers.service.read(id))
        assertEquals(before.credentialRevision + 1, assigned.credentialRevision)
        assertEquals(id, TestUsers.service.findSsoUser(issuer, "00u-stable-subject", email)?.first)
        assertNull(TestUsers.service.findSsoUser(issuer, "00u-stable-subject", uniqueEmail("wrong")))
        assertNotNull(TestUsers.service.readSsoUser(id, assigned.credentialRevision))
        assertNull(TestUsers.service.readSsoUser(id, before.credentialRevision))
    }

    @Test
    fun `identity assignment is idempotent and globally reserved by a deleted account`() = testApplication {
        usePostgresTestcontainer()
        val first = TestUsers.seed(email = uniqueEmail("sso-first"), password = "pw-123456789", role = UserRole.USER)
        val second = TestUsers.seed(email = uniqueEmail("sso-second"), password = "pw-123456789", role = UserRole.USER)

        assertEquals(SsoAssignment.ASSIGNED, TestUsers.service.assignSsoIdentity(first, issuer, "reserved-subject"))
        val revision = assertNotNull(TestUsers.service.read(first)).credentialRevision
        assertEquals(SsoAssignment.UNCHANGED, TestUsers.service.assignSsoIdentity(first, issuer, "reserved-subject"))
        assertEquals(revision, assertNotNull(TestUsers.service.read(first)).credentialRevision)
        TestUsers.softDelete(first)
        assertEquals(SsoAssignment.IDENTITY_CONFLICT, TestUsers.service.assignSsoIdentity(second, issuer, "reserved-subject"))
    }

    @Test
    fun `concurrent assignment of one identity has one winner`() = testApplication {
        usePostgresTestcontainer()
        val first = TestUsers.seed(email = uniqueEmail("sso-race-a"), password = "pw-123456789", role = UserRole.USER)
        val second = TestUsers.seed(email = uniqueEmail("sso-race-b"), password = "pw-123456789", role = UserRole.USER)

        val outcomes = coroutineScope {
            listOf(
                async { TestUsers.service.assignSsoIdentity(first, issuer, "raced-subject") },
                async { TestUsers.service.assignSsoIdentity(second, issuer, "raced-subject") },
            ).map { it.await() }.toSet()
        }
        assertEquals(setOf(SsoAssignment.ASSIGNED, SsoAssignment.IDENTITY_CONFLICT), outcomes)
    }

    @Test
    fun `admins and email MFA accounts cannot be assigned and enabling either invalidates an existing assignment`() =
        testApplication {
            usePostgresTestcontainer()
            val admin = TestUsers.seed(email = uniqueEmail("sso-admin"), password = "pw-123456789")
            assertEquals(SsoAssignment.INELIGIBLE, TestUsers.service.assignSsoIdentity(admin, issuer, "admin-subject"))

            val id = TestUsers.seed(email = uniqueEmail("sso-policy"), password = "pw-123456789", role = UserRole.USER)
            assertEquals(SsoAssignment.ASSIGNED, TestUsers.service.assignSsoIdentity(id, issuer, "policy-subject"))
            val linkedRevision = assertNotNull(TestUsers.service.read(id)).credentialRevision

            TestUsers.service.setDisabledFeatures(id, emptySet())
            assertEquals(SsoAssignment.INELIGIBLE, TestUsers.service.assignSsoIdentity(id, issuer, "policy-subject"))
            val mfaRevision = assertNotNull(TestUsers.service.read(id)).credentialRevision
            assertEquals(linkedRevision + 1, mfaRevision)
            assertNull(TestUsers.service.findSsoUser(issuer, "policy-subject", assertNotNull(TestUsers.service.read(id)).email))

            TestUsers.service.setDisabledFeatures(id, setOf(Feature.MFA))
            assertEquals(mfaRevision, assertNotNull(TestUsers.service.read(id)).credentialRevision)
            TestUsers.service.updateGuarded(id, "Promoted", assertNotNull(TestUsers.service.read(id)).email, UserRole.ADMIN)
            assertEquals(mfaRevision + 1, assertNotNull(TestUsers.service.read(id)).credentialRevision)
            assertNull(TestUsers.service.readSsoUser(id, mfaRevision + 1))
        }

    @Test
    fun `unlink is idempotent and changed unlink invalidates the account`() = testApplication {
        usePostgresTestcontainer()
        val id = TestUsers.seed(email = uniqueEmail("sso-unlink"), password = "pw-123456789", role = UserRole.USER)
        assertEquals(SsoAssignment.ASSIGNED, TestUsers.service.assignSsoIdentity(id, issuer, "unlink-subject"))
        val linkedRevision = assertNotNull(TestUsers.service.read(id)).credentialRevision

        assertEquals(true, TestUsers.service.clearSsoIdentity(id))
        assertEquals(linkedRevision + 1, assertNotNull(TestUsers.service.read(id)).credentialRevision)
        assertNull(TestUsers.service.ssoIdentity(id)?.identity)
        assertEquals(false, TestUsers.service.clearSsoIdentity(id))
    }
}
