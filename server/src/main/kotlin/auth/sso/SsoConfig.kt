package ch.nokillswit.auth.sso

import io.ktor.server.config.ApplicationConfig
import ch.nokillswit.users.MAX_SSO_ISSUER_LENGTH
import java.net.URI
import java.net.URISyntaxException

internal const val SSO_PATH_PREFIX = "/api/v1/login/sso"
internal const val SSO_START_PATH = "$SSO_PATH_PREFIX/start"
internal const val SSO_CALLBACK_PATH = "$SSO_PATH_PREFIX/callback"
internal const val SSO_EXCHANGE_PATH = "$SSO_PATH_PREFIX/exchange"
internal const val LOGIN_OPTIONS_PATH = "/api/v1/login/options"

private const val DEFAULT_LABEL = "Okta"
private const val SCOPES = "openid email"
private const val MAX_LABEL_LENGTH = 50
private const val MAX_CONFIG_URL_LENGTH = 2048

class SsoConfigException(message: String) : IllegalStateException(message)

class SsoConfig internal constructor(
    val label: String,
    val issuer: String,
    val clientId: String,
    val clientSecret: String,
    val redirectUri: String,
    val scopes: String,
    val allowHttp: Boolean,
) {
    override fun toString(): String = "SsoConfig(label=$label, issuerHost=${URI(issuer).host})"

    companion object {
        fun fromConfig(config: ApplicationConfig, development: Boolean): SsoConfig? {
            fun read(key: String) = config.propertyOrNull("sso.$key")?.getString().orEmpty()
            if (!read("enabled").trim().toBoolean()) return null

            val label = read("label").trim().ifEmpty { DEFAULT_LABEL }
            if (label.length > MAX_LABEL_LENGTH || label.any(Char::isISOControl)) {
                throw SsoConfigException("sso.label must be at most $MAX_LABEL_LENGTH characters without control characters")
            }
            val issuer = read("issuer").trim()
            val clientId = read("clientId").trim()
            val clientSecret = read("clientSecret").trim()
            val redirectUri = read("redirectUri").trim()
            if (issuer.isEmpty()) throw SsoConfigException("sso.issuer is required when SSO is enabled (SSO_ISSUER)")
            if (clientId.isEmpty()) throw SsoConfigException("sso.clientId is required when SSO is enabled (SSO_CLIENT_ID)")
            if (clientSecret.isEmpty()) {
                throw SsoConfigException("sso.clientSecret is required when SSO is enabled (SSO_CLIENT_SECRET)")
            }
            if (redirectUri.isEmpty()) {
                throw SsoConfigException("sso.redirectUri is required when SSO is enabled (SSO_REDIRECT_URI)")
            }
            requireUrl("sso.issuer", issuer, development)
            requireUrl("sso.redirectUri", redirectUri, development)
            if (issuer.length > MAX_SSO_ISSUER_LENGTH) {
                throw SsoConfigException("sso.issuer must be at most $MAX_SSO_ISSUER_LENGTH characters")
            }
            if (URI(redirectUri).rawPath.orEmpty() != SSO_CALLBACK_PATH) {
                throw SsoConfigException("sso.redirectUri must have exactly the path $SSO_CALLBACK_PATH")
            }
            return SsoConfig(label, issuer, clientId, clientSecret, redirectUri, SCOPES, development)
        }

        private fun requireUrl(property: String, value: String, development: Boolean) {
            val uri = try {
                URI(value)
            } catch (_: URISyntaxException) {
                throw SsoConfigException("$property is not a valid URL")
            }
            val schemeOk = uri.scheme == "https" || (development && uri.scheme == "http")
            val validPort = uri.port == -1 || uri.port in 1..65535
            val clean = !uri.host.isNullOrBlank() && uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null
            if (!schemeOk || !validPort || !clean || value.length > MAX_CONFIG_URL_LENGTH) {
                throw SsoConfigException("$property must be an absolute https URL without credentials, query or fragment")
            }
        }
    }
}
