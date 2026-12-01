package ch.nokillswit

import ch.nokillswit.auth.sso.SsoExchangeRequest
import io.ktor.client.request.get
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

class SsoRateLimitTest {
    @Test
    fun `throttled browser steps redirect without repeating query secrets while exchange answers 429`() = testApplication {
        configureApp(
            "sso.enabled" to "true",
            "sso.issuer" to "https://provider.test",
            "sso.clientId" to "adder-test",
            "sso.clientSecret" to "test-secret",
            "sso.redirectUri" to "http://localhost/api/v1/login/sso/callback",
            "security.rateLimit.ssoPerMinute" to "1",
        )
        val browser = createClient {
            testClientDefaults()
            followRedirects = false
        }
        val callback = "/api/v1/login/sso/callback?code=provider-code&state=provider-state"
        assertEquals(HttpStatusCode.OK, browser.get("/api/v1/login/options").status)
        assertEquals("/login#sso_error=expired", browser.get(callback).headers[HttpHeaders.Location])
        for (path in listOf("/api/v1/login/sso/start", callback)) {
            val limited = browser.get(path)
            assertEquals(HttpStatusCode.Found, limited.status)
            assertEquals("/login#sso_error=failed", limited.headers[HttpHeaders.Location])
            assertNotNull(limited.headers[HttpHeaders.RetryAfter])
        }
        val exchange = browser.postJson("/api/v1/login/sso/exchange", SsoExchangeRequest("a".repeat(43)))
        assertEquals(HttpStatusCode.TooManyRequests, exchange.status)
    }
}
