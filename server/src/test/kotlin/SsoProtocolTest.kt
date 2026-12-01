package ch.nokillswit

import ch.nokillswit.auth.LoginResponse
import ch.nokillswit.auth.sso.LoginOptionsResponse
import ch.nokillswit.auth.sso.SsoConfig
import ch.nokillswit.auth.sso.SsoConfigException
import ch.nokillswit.auth.sso.SsoExchangeRequest
import ch.nokillswit.auth.sso.SsoHttp
import ch.nokillswit.auth.sso.SsoHttpKey
import ch.nokillswit.auth.sso.SsoHttpResponse
import ch.nokillswit.auth.sso.SsoStateCookie
import ch.nokillswit.auth.sso.SsoStore
import ch.nokillswit.infra.db.R2dbcDatabaseKey
import ch.nokillswit.infra.db.SEED_ADMIN_EMAIL
import ch.nokillswit.users.SsoAssignment
import ch.nokillswit.users.UserRole
import ch.nokillswit.users.UserServiceKey
import com.auth0.jwt.JWT
import com.auth0.jwt.algorithms.Algorithm
import io.ktor.client.call.body
import io.ktor.client.request.header
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.contentType
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPrivateKey
import java.security.interfaces.RSAPublicKey
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import java.util.Date
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SsoProtocolTest {
    private val base = arrayOf(
        "sso.enabled" to "true",
        "sso.issuer" to "https://tenant.okta.com/oauth2/default",
        "sso.clientId" to "client-1",
        "sso.clientSecret" to "super-secret-value",
        "sso.redirectUri" to "https://adder.test/api/v1/login/sso/callback",
    )

    private fun config(vararg overrides: Pair<String, String>, development: Boolean = false) =
        SsoConfig.fromConfig(MapApplicationConfig(*base, *overrides), development)

    @Test
    fun `disabled SSO reads none of the provider configuration`() {
        assertNull(SsoConfig.fromConfig(MapApplicationConfig(), development = false))
        assertNull(
            SsoConfig.fromConfig(
                MapApplicationConfig("sso.enabled" to "false", "sso.issuer" to "not a URL"),
                development = false,
            ),
        )
    }

    @Test
    fun `enabled SSO validates its fixed redirect and keeps the secret out of diagnostics`() {
        val value = assertNotNull(config())
        assertEquals("Okta", value.label)
        assertEquals("openid email", value.scopes)
        assertFalse("super-secret-value" in value.toString())
        assertFailsWith<SsoConfigException> {
            config("sso.redirectUri" to "https://adder.test/another/path")
        }
        assertFailsWith<SsoConfigException> {
            config("sso.issuer" to "http://tenant.example.test")
        }
    }

    @Test
    fun `attempt cookie is signed bound to Adder and expires`() {
        val clock = MutableClock(1_000)
        val cookie = SsoStateCookie("jwt-secret", clock)
        val attempt = cookie.newAttempt()
        val sealed = cookie.seal(attempt)
        assertEquals(attempt.state, assertNotNull(cookie.open(sealed)).state)
        assertNull(SsoStateCookie("another-secret", clock).open(sealed))
        assertNull(SsoStateCookie("jwt-secret", clock, "another-provider").open(sealed))
        assertNull(cookie.open(sealed + "x"))
        clock.millis += 10 * 60 * 1000 + 1
        assertNull(cookie.open(sealed))
    }

    @Test
    fun `disabled SSO advertises no provider and registers no flow routes`() = testApplication {
        usePostgresTestcontainer()
        val options = jsonClient().get("/api/v1/login/options")
        assertEquals(HttpStatusCode.OK, options.status)
        assertNull(options.body<LoginOptionsResponse>().sso)
        assertEquals(HttpStatusCode.NotFound, client.get("/api/v1/login/sso/start").status)
        assertEquals(HttpStatusCode.NotFound, client.get("/api/v1/login/sso/callback?state=x").status)
        assertEquals(HttpStatusCode.NotFound, client.post("/api/v1/login/sso/exchange").status)
    }

    @Test
    fun `replay and handoff state are shared single use and bound to browser and provider`() = testApplication {
        usePostgresTestcontainer()
        val database = application.attributes[R2dbcDatabaseKey]
        val first = SsoStore(database)
        val second = SsoStore(database)
        val state = "state-${UUID.randomUUID()}"
        assertTrue(first.firstUseState(state, 1))
        assertFalse(second.firstUseState(state, Long.MAX_VALUE), "a callback replay on another replica is refused")

        val (userId, user) = assertNotNull(application.attributes[UserServiceKey].findWithIdByEmail(SEED_ADMIN_EMAIL))
        val binding = ByteArray(32) { 1 }
        val providerA = "a".repeat(64)
        val providerB = "b".repeat(64)
        val code = first.issueHandoff(userId, user.credentialRevision, binding, providerA)
        assertNull(second.consumeHandoff(code, ByteArray(32) { 2 }, providerA))
        assertNull(second.consumeHandoff(code, binding, providerB))
        val handoff = assertNotNull(second.consumeHandoff(code, binding, providerA))
        assertEquals(userId, handoff.userId)
        assertNull(first.consumeHandoff(code, binding, "provider-a"), "a handoff cannot be replayed")
    }

    @Test
    fun `the HTTP flow verifies provider claims and rechecks the linked account at exchange`() = testApplication {
        val provider = StubSsoProvider()
        configureApp(
            "sso.enabled" to "true",
            "sso.issuer" to TEST_ISSUER,
            "sso.clientId" to TEST_CLIENT_ID,
            "sso.clientSecret" to "test-client-secret",
            "sso.redirectUri" to "http://localhost/api/v1/login/sso/callback",
        )
        application { attributes.put(SsoHttpKey, provider) }
        startApplication()
        val http = createClient {
            followRedirects = false
            testClientDefaults()
        }
        val email = uniqueEmail("sso-flow")
        provider.email = email
        val userId = TestUsers.seed(email, "pw-123456789", role = UserRole.USER)
        assertEquals(SsoAssignment.ASSIGNED, TestUsers.service.assignSsoIdentity(userId, TEST_ISSUER, TEST_SUBJECT))

        suspend fun begin(mode: StubTokenMode): Pair<String, String> {
            val start = http.get("/api/v1/login/sso/start")
            assertEquals(HttpStatusCode.Found, start.status)
            val cookie = assertNotNull(start.headers[HttpHeaders.SetCookie]).substringBefore(';')
            val authorization = Url(assertNotNull(start.headers[HttpHeaders.Location]))
            val state = assertNotNull(authorization.parameters["state"])
            provider.nonce = assertNotNull(authorization.parameters["nonce"])
            provider.mode = mode
            return cookie to state
        }

        suspend fun callback(mode: StubTokenMode): Pair<String, io.ktor.client.statement.HttpResponse> {
            val (cookie, state) = begin(mode)
            val response = http.get("/api/v1/login/sso/callback?code=provider-code&state=$state") {
                header(HttpHeaders.Cookie, cookie)
            }
            return cookie to response
        }

        val (successCookie, callback) = callback(StubTokenMode.VALID)
        assertEquals(HttpStatusCode.Found, callback.status)
        val handoff = assertNotNull(callback.headers[HttpHeaders.Location]).substringAfter("/login/sso#code=")
        val login = http.post("/api/v1/login/sso/exchange") {
            header(HttpHeaders.Cookie, successCookie)
            contentType(ContentType.Application.Json)
            setBody(SsoExchangeRequest(handoff))
        }
        assertEquals(HttpStatusCode.OK, login.status)
        assertEquals(userId, login.body<LoginResponse>().userId)

        mapOf(
            StubTokenMode.WRONG_ISSUER to "/login#sso_error=failed",
            StubTokenMode.WRONG_AUDIENCE to "/login#sso_error=failed",
            StubTokenMode.WRONG_NONCE to "/login#sso_error=failed",
            StubTokenMode.EMAIL_UNVERIFIED to "/login#sso_error=not_allowed",
        ).forEach { (mode, expectedLocation) ->
            val (_, rejection) = callback(mode)
            assertEquals(HttpStatusCode.Found, rejection.status)
            assertEquals(expectedLocation, rejection.headers[HttpHeaders.Location])
        }

        val (staleCookie, staleCallback) = callback(StubTokenMode.VALID)
        val staleHandoff = assertNotNull(staleCallback.headers[HttpHeaders.Location]).substringAfter("/login/sso#code=")
        assertEquals(true, TestUsers.service.clearSsoIdentity(userId))
        repeat(2) {
            val rejected = http.post("/api/v1/login/sso/exchange") {
                header(HttpHeaders.Cookie, staleCookie)
                contentType(ContentType.Application.Json)
                setBody(SsoExchangeRequest(staleHandoff))
            }
            assertEquals(HttpStatusCode.Unauthorized, rejected.status)
        }
    }
}

private class MutableClock(var millis: Long) : Clock() {
    override fun getZone(): ZoneId = ZoneOffset.UTC
    override fun withZone(zone: ZoneId): Clock = this
    override fun instant(): Instant = Instant.ofEpochMilli(millis)
}

private const val TEST_ISSUER = "http://idp.test/oauth2/default"
private const val TEST_CLIENT_ID = "adder-test"
private const val TEST_SUBJECT = "00u-stable-subject"

private enum class StubTokenMode { VALID, WRONG_ISSUER, WRONG_AUDIENCE, WRONG_NONCE, EMAIL_UNVERIFIED }

private class StubSsoProvider : SsoHttp {
    private val keyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    private val publicKey = keyPair.public as RSAPublicKey
    private val privateKey = keyPair.private as RSAPrivateKey
    var nonce = ""
    var email = ""
    var mode = StubTokenMode.VALID

    override suspend fun getJson(url: String): SsoHttpResponse = when {
        url.endsWith("/.well-known/openid-configuration") -> SsoHttpResponse(
            200,
            """{
                "issuer":"$TEST_ISSUER",
                "authorization_endpoint":"$TEST_ISSUER/authorize",
                "token_endpoint":"$TEST_ISSUER/token",
                "jwks_uri":"$TEST_ISSUER/keys"
            }""".trimIndent(),
        )
        url == "$TEST_ISSUER/keys" -> SsoHttpResponse(
            200,
            """{
                "keys":[{
                    "kty":"RSA","use":"sig","kid":"test-key",
                    "n":"${encoded(publicKey.modulus)}","e":"${encoded(publicKey.publicExponent)}"
                }]
            }""".trimIndent(),
        )
        else -> error("Unexpected SSO GET: $url")
    }

    override suspend fun postForm(
        url: String,
        fields: Map<String, String>,
        basicAuth: Pair<String, String>,
    ): SsoHttpResponse {
        check(url == "$TEST_ISSUER/token")
        check(fields["code"] == "provider-code")
        check(basicAuth.first == TEST_CLIENT_ID)
        val now = Instant.now()
        val token = JWT.create()
            .withKeyId("test-key")
            .withIssuer(if (mode == StubTokenMode.WRONG_ISSUER) "$TEST_ISSUER/wrong" else TEST_ISSUER)
            .withAudience(if (mode == StubTokenMode.WRONG_AUDIENCE) "another-client" else TEST_CLIENT_ID)
            .withSubject(TEST_SUBJECT)
            .withClaim("email", email)
            .withClaim("email_verified", mode != StubTokenMode.EMAIL_UNVERIFIED)
            .withClaim("nonce", if (mode == StubTokenMode.WRONG_NONCE) "another-nonce" else nonce)
            .withIssuedAt(Date.from(now.minusSeconds(1)))
            .withExpiresAt(Date.from(now.plusSeconds(60)))
            .sign(Algorithm.RSA256(publicKey, privateKey))
        return SsoHttpResponse(200, """{"id_token":"$token"}""")
    }

    private fun encoded(number: BigInteger): String {
        val bytes = number.toByteArray().let { if (it.firstOrNull() == 0.toByte()) it.copyOfRange(1, it.size) else it }
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
