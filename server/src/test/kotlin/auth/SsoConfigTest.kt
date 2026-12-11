package ch.nokillswit.auth.sso

import io.ktor.server.config.MapApplicationConfig
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull

class SsoConfigTest {
    private val base = arrayOf(
        "sso.enabled" to "true",
        "sso.issuer" to "https://tenant.example.test/oauth2/default",
        "sso.clientId" to "client-1",
        "sso.clientSecret" to "super-secret-value",
        "sso.redirectUri" to "https://adder.test/api/v1/login/sso/callback",
    )

    private fun config(vararg overrides: Pair<String, String>) =
        SsoConfig.fromConfig(MapApplicationConfig(*base, *overrides), development = false)

    @Test
    fun `explicit valid URL ports are accepted and invalid ports are rejected`() {
        val configured = assertNotNull(config("sso.issuer" to "https://tenant.example.test:443/oauth2/default"))
        assertEquals("https://tenant.example.test:443/oauth2/default", configured.issuer)

        assertFailsWith<SsoConfigException> {
            config("sso.issuer" to "https://tenant.example.test:0/oauth2/default")
        }
    }

    @Test
    fun `provider URLs reject credentials query strings fragments and missing hosts`() {
        listOf(
            "https://user@tenant.example.test/oauth2/default",
            "https://tenant.example.test/oauth2/default?audience=adder",
            "https://tenant.example.test/oauth2/default#metadata",
            "https:/oauth2/default",
        ).forEach { issuer ->
            assertFailsWith<SsoConfigException>(issuer) {
                config("sso.issuer" to issuer)
            }
        }
    }

    @Test
    fun `provider URLs reject oversized values`() {
        val oversizedIssuer = "https://tenant.example.test/${"a".repeat(2_048)}"

        assertFailsWith<SsoConfigException> {
            config("sso.issuer" to oversizedIssuer)
        }
    }
}
