package ch.nokillswit.auth.sso

import ch.nokillswit.audit.audit
import ch.nokillswit.auth.authResponse
import ch.nokillswit.authz.NotFoundException
import ch.nokillswit.authz.UnauthorizedException
import ch.nokillswit.infra.db.R2dbcDatabaseKey
import ch.nokillswit.plugins.JwtConfigKey
import ch.nokillswit.plugins.RateLimits
import ch.nokillswit.plugins.routedPath
import ch.nokillswit.users.UserServiceKey
import ch.nokillswit.users.ssoIdentityRoutes
import io.ktor.http.Cookie
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.ApplicationCallPipeline
import io.ktor.server.application.call
import io.ktor.server.application.log
import io.ktor.server.auth.authenticate
import io.ktor.server.plugins.BadRequestException
import io.ktor.server.plugins.ratelimit.RateLimitName
import io.ktor.server.plugins.ratelimit.rateLimit
import io.ktor.server.request.path
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondRedirect
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import io.ktor.util.date.GMTDate
import java.security.MessageDigest
import java.time.Clock

private const val COOKIE_MAX_AGE_SECONDS = 10 * 60
private val NO_STORE_PATHS = setOf(LOGIN_OPTIONS_PATH, SSO_START_PATH, SSO_CALLBACK_PATH, SSO_EXCHANGE_PATH)
private val HANDOFF_CODE = Regex("[A-Za-z0-9_-]{$MAX_SSO_HANDOFF_CODE_LENGTH}")

private fun providerHash(config: SsoConfig): String = MessageDigest.getInstance("SHA-256")
    .digest("${config.issuer}\u0000${config.clientId}".toByteArray())
    .joinToString("") { "%02x".format(it) }

fun Application.configureSso() {
    val config = SsoConfig.fromConfig(environment.config, developmentMode)
    intercept(ApplicationCallPipeline.Setup) {
        if (routedPath(call.request.path()) in NO_STORE_PATHS) call.response.header("Cache-Control", "no-store")
    }
    val users = attributes[UserServiceKey]
    routing {
        get(LOGIN_OPTIONS_PATH) { call.respond(LoginOptionsResponse(config?.let { SsoOption(it.label) })) }
        authenticate { ssoIdentityRoutes(users, config?.issuer) }
    }
    if (config == null) {
        log.info("SSO login disabled (sso.enabled=false)")
        routing {
            get(SSO_START_PATH) { refuseDisabledSso() }
            get(SSO_CALLBACK_PATH) { refuseDisabledSso() }
            post(SSO_EXCHANGE_PATH) { refuseDisabledSso() }
        }
        return
    }

    val provider = providerHash(config)
    val store = SsoStore(attributes[R2dbcDatabaseKey])
    attributes.put(SsoStoreKey, store)
    val jwt = attributes[JwtConfigKey]
    val http by lazy { attributes.getOrNull(SsoHttpKey) ?: BoundedSsoHttp(config.allowHttp) }
    val discovery = SsoDiscovery(config, { http })
    val flow = SsoFlow(
        config,
        provider,
        { http },
        discovery,
        IdTokenVerifier(config, discovery, { http }),
        SsoStateCookie(jwt.secret, Clock.systemUTC(), provider),
        store,
        SsoAccounts(users),
        onUnexpected = { log.warn("SSO flow failed unexpectedly ({})", it.javaClass.name) },
    )

    val secure = !developmentMode
    val cookieName = ssoCookieName(secure)
    fun attemptCookie(value: String, maxAge: Int, expires: GMTDate? = null) = Cookie(
        name = cookieName,
        value = value,
        maxAge = maxAge,
        expires = expires,
        path = "/",
        secure = secure,
        httpOnly = true,
        extensions = mapOf("SameSite" to "Lax"),
    )
    fun ApplicationCall.setAttemptCookie(value: String) = response.cookies.append(attemptCookie(value, COOKIE_MAX_AGE_SECONDS))
    fun ApplicationCall.clearAttemptCookie() = response.cookies.append(attemptCookie("", 0, GMTDate.START))

    routing {
        rateLimit(RateLimitName(RateLimits.SSO)) {
            get(SSO_START_PATH) {
                val attempt = flow.newAttempt()
                try {
                    val location = flow.authorizationUrl(attempt)
                    call.setAttemptCookie(flow.seal(attempt))
                    call.respondRedirect(location)
                } catch (failure: SsoFlowException) {
                    audit("login.sso_failure", "reason" to failure.reason, "host" to failure.host)
                    call.respondRedirect(ssoErrorLocation(failure.error))
                }
            }
            get(SSO_CALLBACK_PATH) {
                val query = call.request.queryParameters
                try {
                    val result = flow.callback(call.request.cookies[cookieName], query["code"], query["state"], query["error"])
                    call.respondRedirect("/login/sso#code=${result.code}")
                } catch (failure: SsoFlowException) {
                    audit(
                        "login.sso_failure",
                        "reason" to failure.reason,
                        "host" to failure.host,
                    )
                    if (failure.clearCookie) call.clearAttemptCookie()
                    call.respondRedirect(ssoErrorLocation(failure.error))
                }
            }
            post(SSO_EXCHANGE_PATH) {
                val request = call.receive<SsoExchangeRequest>()
                if (!HANDOFF_CODE.matches(request.code)) {
                    throw BadRequestException("code must be exactly $MAX_SSO_HANDOFF_CODE_LENGTH URL-safe characters")
                }
                fun reject(): Nothing {
                    audit("login.sso_failure", "reason" to "handoff_invalid")
                    throw UnauthorizedException("Invalid or expired sign-in code")
                }
                val attempt = flow.open(call.request.cookies[cookieName]) ?: reject()
                val handoff = store.consumeHandoff(request.code, bindHash(attempt.bind), provider) ?: reject()
                call.clearAttemptCookie()
                val user = users.readSsoUser(handoff.userId, handoff.credentialRevision) ?: reject()
                audit("login.sso_success", "userId" to handoff.userId.toLong())
                call.respond(HttpStatusCode.OK, jwt.authResponse(handoff.userId, user))
            }
        }
    }
}

private fun refuseDisabledSso(): Nothing = throw NotFoundException("Single sign-on is unavailable")
