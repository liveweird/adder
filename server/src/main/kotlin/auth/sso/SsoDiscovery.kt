package ch.nokillswit.auth.sso

import java.net.URI
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

class SsoUpstreamException(message: String) : RuntimeException(message)

class SsoEndpoints(val authorizationEndpoint: String, val tokenEndpoint: String, val jwksUri: String)

private const val DISCOVERY_TTL_MILLIS = 60 * 60 * 1000L

class SsoDiscovery(
    private val config: SsoConfig,
    private val http: () -> SsoHttp,
    clock: () -> Long = System::currentTimeMillis,
) {
    private val cache = StaleServingCache(DISCOVERY_TTL_MILLIS, clock) { fetch() }

    suspend fun endpoints(): SsoEndpoints = cache.get()

    private suspend fun fetch(): SsoEndpoints {
        val url = config.issuer.let { if (it.endsWith('/')) it else "$it/" } + ".well-known/openid-configuration"
        val response = http().getJson(url)
        if (response.status != 200) throw SsoUpstreamException("Discovery returned a non-success status")
        val document = parseObject(response.body) ?: throw SsoUpstreamException("Discovery document is invalid")
        if (document.string("issuer") != config.issuer) throw SsoUpstreamException("Discovery issuer mismatch")
        return SsoEndpoints(
            endpoint(document, "authorization_endpoint"),
            endpoint(document, "token_endpoint"),
            endpoint(document, "jwks_uri"),
        )
    }

    private fun endpoint(document: JsonObject, name: String): String {
        val value = document.string(name) ?: throw SsoUpstreamException("Discovery is missing $name")
        val uri = runCatching { URI(value) }.getOrNull()
        val valid = uri != null && !uri.host.isNullOrBlank() && uri.rawUserInfo == null && uri.rawFragment == null &&
            (uri.scheme == "https" || (config.allowHttp && uri.scheme == "http"))
        if (!valid) throw SsoUpstreamException("Discovery $name is not an acceptable URL")
        return value
    }
}

private val strictJson = Json { isLenient = false; ignoreUnknownKeys = true }
internal fun parseObject(body: String): JsonObject? = try {
    strictJson.parseToJsonElement(body).jsonObject
} catch (_: SerializationException) {
    null
} catch (_: IllegalArgumentException) {
    null
}
internal fun JsonObject.string(name: String): String? = (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.content
