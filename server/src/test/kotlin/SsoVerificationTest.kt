package ch.nokillswit.auth.sso

import com.auth0.jwt.JWT
import com.auth0.jwt.algorithms.Algorithm
import io.ktor.server.config.MapApplicationConfig
import java.math.BigInteger
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPrivateKey
import java.security.interfaces.RSAPublicKey
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.Base64
import java.util.Date
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.runBlocking

class SsoVerificationTest {
    @Test
    fun `configuration rejects incomplete and unsafe provider settings`() {
        val base = mapOf(
            "sso.enabled" to "true",
            "sso.issuer" to ISSUER,
            "sso.clientId" to CLIENT_ID,
            "sso.clientSecret" to "secret",
            "sso.redirectUri" to "https://adder.test/api/v1/login/sso/callback",
        )
        fun read(overrides: Map<String, String> = emptyMap(), development: Boolean = false): SsoConfig? {
            val values = (base + overrides).map { it.key to it.value }.toTypedArray()
            return SsoConfig.fromConfig(MapApplicationConfig(*values), development)
        }
        listOf("issuer", "clientId", "clientSecret", "redirectUri").forEach { required ->
            assertFailsWith<SsoConfigException>(required) { read(mapOf("sso.$required" to "")) }
        }
        listOf(
            mapOf("sso.label" to "x\u0000"),
            mapOf("sso.label" to "x".repeat(51)),
            mapOf("sso.issuer" to "not a url"),
            mapOf("sso.issuer" to "https://user:password@idp.test"),
            mapOf("sso.issuer" to "https://idp.test/path?query=yes"),
            mapOf("sso.issuer" to "https://idp.test/path#fragment"),
            mapOf("sso.issuer" to "https://idp.test:70000/path"),
            mapOf("sso.redirectUri" to "https://adder.test/api/v1/login/sso/callback?query=yes"),
        ).forEach { overrides ->
            assertFailsWith<SsoConfigException>(overrides.toString()) { read(overrides) }
        }

        assertFailsWith<SsoConfigException> { read(mapOf("sso.issuer" to "https://${"x".repeat(2_100)}.test")) }
        assertFailsWith<SsoConfigException> { read(mapOf("sso.issuer" to "https://idp.test/${"x".repeat(512)}")) }
        val development = read(
            mapOf(
                "sso.issuer" to "http://idp.test/oauth2/default",
                "sso.redirectUri" to "http://localhost/api/v1/login/sso/callback",
            ),
            development = true,
        )
        assertEquals("http://idp.test/oauth2/default", development?.issuer)
    }

    @Test
    fun `verified tokens return canonical identity and reject malformed security claims`() = runBlocking {
        val rig = Rig()
        val verified = rig.verifier.verify(rig.token(email = "Ada@Example.TEST"), NONCE)
        assertEquals("subject-1", verified.subject)
        assertEquals("ada@example.test", verified.email)
        assertEquals("subject-1", rig.verifier.verify(rig.token(azp = CLIENT_ID), NONCE).subject)

        assertInvalid(rig) { "x".repeat(8_193) }
        assertInvalid(rig) { "not-a-jwt" }
        assertInvalid(rig) { rig.token(kid = null) }
        assertInvalid(rig) { rig.token(kid = "") }
        assertInvalid(rig) { rig.token(algorithm = Algorithm.HMAC256("test-secret")) }
        assertInvalid(rig) { rig.token(audiences = arrayOf(CLIENT_ID, "another-client")) }
        assertInvalid(rig) { rig.token(azp = "another-client") }
        assertInvalid(rig) { rig.token(nonce = null) }
        assertInvalid(rig) { rig.token(nonce = "another-nonce") }
        assertInvalid(rig) { rig.token(subject = "") }
        assertInvalid(rig) { rig.token(subject = "s".repeat(256)) }
        assertInvalid(rig) { rig.token(email = null) }
        assertInvalid(rig) { rig.token(email = "not-an-email") }

        val unverified = assertFailsWith<IdTokenRejectedException> {
            rig.verifier.verify(rig.token(emailVerified = false), NONCE)
        }
        assertEquals("email_unverified", unverified.reason)
    }

    @Test
    fun `JWKS parsing ignores unusable keys and keeps the first duplicate kid`() = runBlocking {
        val poisonedKeyPair = rsaKey()
        val modulus = encoded((poisonedKeyPair.public as RSAPublicKey).modulus)
        val poisoned = mapOf(
            "key-ec" to "{\"kid\":\"key-ec\",\"kty\":\"EC\",\"n\":\"x\",\"e\":\"x\"}",
            "key-enc" to "{\"kid\":\"key-enc\",\"kty\":\"RSA\",\"use\":\"enc\",\"n\":\"x\",\"e\":\"x\"}",
            "key-missing" to "{\"kid\":\"key-missing\",\"kty\":\"RSA\"}",
            "key-no-exponent" to "{\"kid\":\"key-no-exponent\",\"kty\":\"RSA\",\"n\":\"$modulus\"}",
            "key-b64" to "{\"kid\":\"key-b64\",\"kty\":\"RSA\",\"n\":\"%%%\",\"e\":\"AQAB\"}",
            "key-small" to "{\"kid\":\"key-small\",\"kty\":\"RSA\",\"n\":\"AQ\",\"e\":\"AQAB\"}",
            "key-spec" to "{\"kid\":\"key-spec\",\"kty\":\"RSA\",\"n\":\"$modulus\",\"e\":\"\"}",
        )
        val ignored = listOf(
            "null",
            "{}",
        )
        val unusable = Rig(jwks = "{\"keys\":[${(ignored + poisoned.values).joinToString()}]}")
        poisoned.keys.forEach { kid ->
            assertInvalid(unusable) { unusable.token(keyPair = poisonedKeyPair, kid = kid) }
        }

        val rig = Rig()
        rig.http.jwks = "{\"keys\":[${rig.jwk()},${poisoned.getValue("key-ec").replace("key-ec", KEY_ID)}]}"
        assertEquals("subject-1", rig.verifier.verify(rig.token(), NONCE).subject)

        val unknownKey = rsaKey()
        assertInvalid(rig) { rig.token(keyPair = unknownKey, kid = "unknown") }
        assertEquals(1, rig.http.jwksFetches, "an unknown kid inside the retry window reuses the cached key set")
    }

    @Test
    fun `JWKS transport and document failures remain upstream failures`() = runBlocking {
        listOf(
            SsoHttpResponse(503, "{}"),
            SsoHttpResponse(200, "not-json"),
            SsoHttpResponse(200, "[]"),
        ).forEach { response ->
            val rig = Rig(jwks = response.body, jwksStatus = response.status)
            assertFailsWith<SsoUpstreamException> { rig.verifier.verify(rig.token(), NONCE) }
        }
    }

    @Test
    fun `discovery accepts only exact issuer and safe provider endpoints`() = runBlocking {
        val good = discoveryDocument()
        val rig = Rig(discovery = good)
        assertEquals("$ISSUER/token", rig.discovery.endpoints().tokenEndpoint)
        assertEquals("$ISSUER/token", rig.discovery.endpoints().tokenEndpoint)
        assertEquals(1, rig.http.discoveryFetches)

        listOf(
            503 to good,
            200 to "not-json",
            200 to "[]",
            200 to discoveryDocument(issuer = "$ISSUER/other"),
            200 to discoveryDocument(token = null),
            200 to discoveryDocument(token = "http://idp.test/token"),
            200 to discoveryDocument(token = "https://user:password@idp.test/token"),
            200 to discoveryDocument(token = "https://idp.test/token#fragment"),
            200 to discoveryDocument(token = "not-a-url"),
        ).forEach { (status, document) ->
            val invalid = Rig(discovery = document, discoveryStatus = status)
            assertFailsWith<SsoUpstreamException>(document) { invalid.discovery.endpoints() }
        }

        val development = Rig(
            config = config(allowHttp = true),
            discovery = discoveryDocument(token = "http://localhost/token"),
        )
        assertEquals("http://localhost/token", development.discovery.endpoints().tokenEndpoint)
    }

    private suspend fun assertInvalid(rig: Rig, token: () -> String) {
        val rejected = assertFailsWith<IdTokenRejectedException> { rig.verifier.verify(token(), NONCE) }
        assertEquals("id_token_invalid", rejected.reason)
    }

    private class Rig(
        val config: SsoConfig = config(),
        discovery: String = discoveryDocument(),
        discoveryStatus: Int = 200,
        jwks: String? = null,
        jwksStatus: Int = 200,
    ) {
        val keyPair = rsaKey()
        val http = FakeHttp(discoveryStatus, discovery, jwksStatus, jwks ?: jwksDocument(keyPair))
        val discovery = SsoDiscovery(config, { http }) { NOW.toEpochMilli() }
        val verifier = IdTokenVerifier(config, this.discovery, { http }, Clock.fixed(NOW, ZoneOffset.UTC))

        fun token(
            keyPair: KeyPair = this.keyPair,
            kid: String? = KEY_ID,
            algorithm: Algorithm = Algorithm.RSA256(keyPair.public as RSAPublicKey, keyPair.private as RSAPrivateKey),
            audiences: Array<String> = arrayOf(CLIENT_ID),
            subject: String? = "subject-1",
            email: String? = "ada@example.test",
            emailVerified: Boolean? = true,
            nonce: String? = NONCE,
            azp: String? = null,
        ): String {
            val builder = JWT.create().withIssuer(config.issuer).withAudience(*audiences)
                .withIssuedAt(Date.from(NOW.minusSeconds(1))).withExpiresAt(Date.from(NOW.plusSeconds(3_600)))
            kid?.let(builder::withKeyId)
            subject?.let(builder::withSubject)
            email?.let { builder.withClaim("email", it) }
            emailVerified?.let { builder.withClaim("email_verified", it) }
            nonce?.let { builder.withClaim("nonce", it) }
            azp?.let { builder.withClaim("azp", it) }
            return builder.sign(algorithm)
        }

        fun jwk(): String = jwk(keyPair)
    }

    private class FakeHttp(
        private val discoveryStatus: Int,
        private val discovery: String,
        private val jwksStatus: Int,
        var jwks: String,
    ) : SsoHttp {
        var discoveryFetches = 0
        var jwksFetches = 0

        override suspend fun getJson(url: String): SsoHttpResponse = when {
            url.endsWith("/.well-known/openid-configuration") -> {
                discoveryFetches++
                SsoHttpResponse(discoveryStatus, discovery)
            }
            url == "$ISSUER/keys" -> {
                jwksFetches++
                SsoHttpResponse(jwksStatus, jwks)
            }
            else -> error("Unexpected SSO GET $url")
        }

        override suspend fun postForm(
            url: String,
            fields: Map<String, String>,
            basicAuth: Pair<String, String>,
        ): SsoHttpResponse = error("Token exchange is outside this verifier test")
    }

    private companion object {
        const val ISSUER = "https://idp.test/oauth2/default"
        const val CLIENT_ID = "adder-client"
        const val KEY_ID = "key-1"
        const val NONCE = "nonce-1"
        val NOW: Instant = Instant.parse("2030-01-01T00:00:00Z")

        fun config(allowHttp: Boolean = false) = SsoConfig(
            label = "Okta",
            issuer = ISSUER,
            clientId = CLIENT_ID,
            clientSecret = "secret",
            redirectUri = "https://adder.test/api/v1/login/sso/callback",
            scopes = "openid email",
            allowHttp = allowHttp,
        )

        fun discoveryDocument(
            issuer: String = ISSUER,
            token: String? = "$ISSUER/token",
        ): String {
            val tokenMember = token?.let { "\"token_endpoint\":\"$it\"," }.orEmpty()
            return """{
                "issuer":"$issuer",
                "authorization_endpoint":"$ISSUER/authorize",
                $tokenMember
                "jwks_uri":"$ISSUER/keys"
            }""".trimIndent()
        }

        fun rsaKey(): KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()

        fun jwksDocument(keyPair: KeyPair): String = "{\"keys\":[${jwk(keyPair)}]}"

        fun jwk(keyPair: KeyPair): String {
            val publicKey = keyPair.public as RSAPublicKey
            return """{
                "kty":"RSA","use":"sig","kid":"$KEY_ID",
                "n":"${encoded(publicKey.modulus)}","e":"${encoded(publicKey.publicExponent)}"
            }""".trimIndent()
        }

        fun encoded(number: BigInteger): String {
            val bytes = number.toByteArray().let { if (it.firstOrNull() == 0.toByte()) it.copyOfRange(1, it.size) else it }
            return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        }
    }
}
