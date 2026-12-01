package ch.nokillswit.plugins

import io.ktor.server.application.*
import io.ktor.http.*
import io.ktor.http.content.*
import io.ktor.server.plugins.cachingheaders.*
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.response.*
import io.ktor.server.plugins.cors.routing.*
import io.ktor.server.plugins.compression.*
import io.ktor.server.plugins.defaultheaders.*
import io.ktor.server.plugins.forwardedheaders.*
import io.ktor.server.plugins.hsts.*
import io.ktor.server.plugins.httpsredirect.*
import io.ktor.server.routing.*
import io.ktor.server.plugins.bodylimit.*
import io.ktor.server.plugins.mutableOriginConnectionPoint
import io.ktor.server.plugins.origin
import ch.nokillswit.infra.config.requireConfigInt
import ch.nokillswit.infra.revision.EXPECTED_REVISION_HEADER
import ch.nokillswit.infra.MUTATION_ID_HEADER

/**
 * Global request-body ceiling: a memory-DoS backstop, not a business rule. 512 KiB is far above the largest legitimate body
 * (a whole-document workflow PUT: at most 20 statuses and 20 fields with up to 50 bilingual options each is well under 150 KiB) and
 * far below what lets a few concurrent callers pin real heap, since the body is buffered before it decodes. Every payload field
 * already carries its own maxLength. Exceeding it answers 413 (problem body via ErrorHandling.kt).
 */
const val MAX_REQUEST_BODY_BYTES: Long = 512L * 1024

/**
 * The tight ceiling of the routes whose bodies are a handful of short fields: the anonymous auth routes (an unauthenticated caller can
 * reach them, so they must not buffer half a megabyte per request), the room member add (up to 200 ids, ~2 KiB) and the thread status
 * and owner PUTs (one status key or one user id), the thread and message pin PUTs (one boolean), and the message link-preview POST (one
 * URL of at most 2,048 characters), and browser push registration (one endpoint of at most 2,048 characters). Same 413.
 */
const val MAX_SMALL_REQUEST_BODY_BYTES: Long = 16L * 1024

/**
 * The ceiling of a message write (`POST .../threads/{n}/messages`, `PUT /rooms/{id}/messages/{messageId}`), sized from its one big field.
 * `{"body": "..."}` carries at most 8,000 UTF-16 units (`MAX_MESSAGE_BODY_LENGTH`) after normalisation, and the widest wire spelling of a
 * unit is a JSON `\uXXXX` escape: 6 bytes, so 48,000 (a raw non-ASCII BMP unit is at most 3 bytes in UTF-8, a CRLF pair 4 bytes for the
 * one line feed it becomes). With the envelope that is about 48 KB; 64 KiB leaves a third of headroom for the leading blank lines and
 * trailing whitespace that normalisation drops. Same 413 as the other ceilings.
 */
const val MAX_MESSAGE_REQUEST_BODY_BYTES: Long = 64L * 1024

/**
 * The ceiling of a thread write (`POST /rooms/{id}/threads`, `PUT /rooms/{id}/threads/{number}`): a title, a message body and at most 20
 * field values. Worst legitimate case: the title is 200 units at 6 bytes each (1,200), the body 8,000 units at 6 (48,000), and each of the
 * 20 live fields (`MAX_FIELDS`) a key of up to 40 bytes with its quotes, colon and comma (44) plus its widest value - a URL of 2,000 units
 * (6,002 as raw UTF-8 at 3 bytes a unit; 2,002 when ASCII, which the SPA's percent-encoded links are), a 50-key MULTI_SELECT (2,152) or a
 * 500-unit TEXT (at most 3,002 escaped) - so 6,046 and 120,920 for the 20. That is about 170 KB in all; 192 KiB covers it with margin.
 * Not covered, on purpose: a client that `\u`-escapes every non-ASCII character of 20 maximal non-ASCII URLs (12,046 each, about 290 KB),
 * which no real client sends. Likewise not covered: a body whose every line break is a CRLF pair spelled `\u000d\u000a` (12 bytes for the
 * one line feed it becomes, so up to 96,000 bytes for 8,000 of them), which a message may hold in theory and no client writes. Well
 * below [MAX_REQUEST_BODY_BYTES] (the body is buffered before it decodes, so the ceiling bounds what a few concurrent writers pin).
 */
const val MAX_THREAD_REQUEST_BODY_BYTES: Long = 192L * 1024

private const val LIVE_SOCKET_PATH = "/api/v1/live"
private val SMALL_BODY_PATHS = setOf(
    "/api/v1/login",
    "/api/v1/login/mfa",
    "/api/v1/login/sso/exchange",
    "/api/v1/refresh",
    "/api/v1/password-reset",
    "/api/v1/password-reset/confirm",
)
// An ID segment matches ANY text (`[^/]+`), not `[0-9]+`: the router hands the segment to `String.toInt()`, which also takes a leading
// `+` (`%2B1`), leading zeros and every Unicode decimal digit, so a digits-only pattern let those spellings of a real id past the
// ceiling to the global one (BodyLimitIdSpellingTest). A segment that is no id never routes, and a tighter ceiling there costs nothing.
private val ROOM_MEMBERS_PATH = Regex("^/api/v1/rooms/[^/]+/members$")
private val ROOM_SMALL_PUT_PATH =
    Regex("^/api/v1/rooms/[^/]+/(threads/[^/]+/(status|owner|read-marker|watch|mute|tags|merge)|join-requests/[^/]+)$")
private val THREAD_CREATE_PATH = Regex("^/api/v1/rooms/[^/]+/threads$")
private val THREAD_DETAILS_PATH = Regex("^/api/v1/rooms/[^/]+/threads/[^/]+$")
private val USER_SETTINGS_PATH = Regex("^/api/v1/users/[^/]+/(notification-preferences|sso)$")
private val PIN_PATH = Regex("^/api/v1/rooms/[^/]+/(threads|messages)/[^/]+/pin$")
private val MESSAGE_POST_PATH = Regex("^/api/v1/rooms/[^/]+/threads/[^/]+/messages$")
private val MESSAGE_REACTION_PATH = Regex("^/api/v1/rooms/[^/]+/messages/[^/]+/reaction$")
private val MESSAGE_LINK_PREVIEW_PATH = Regex("^/api/v1/rooms/[^/]+/messages/[^/]+/link-preview$")
private val PUSH_SUBSCRIPTIONS_PATH = Regex("^/api/v1/notifications/push/subscriptions$")
private val SMALL_POST_PATHS = listOf(ROOM_MEMBERS_PATH, MESSAGE_LINK_PREVIEW_PATH, PUSH_SUBSCRIPTIONS_PATH)
private val MESSAGE_EDIT_PATH = Regex("^/api/v1/rooms/[^/]+/messages/[^/]+$")

/**
 * The path as ROUTING sees it, which is what the ceilings must match: the raw request path split on `/`, empty segments dropped (routing
 * ignores a trailing or doubled slash) and every segment percent-decoded (`/api/v1/rooms/%31/threads` is `/api/v1/rooms/1/threads` to
 * routing). Matching the raw text let an encoded digit or letter slip past every ceiling to the 512 KiB global one. A segment that does not
 * decode cannot route either, so the raw path is returned and the call keeps the global ceiling.
 */
internal fun routedPath(rawPath: String): String = try {
    rawPath.split('/').filter { it.isNotEmpty() }.joinToString("/", prefix = "/") { it.decodeURLPart() }
} catch (_: URLDecodeException) {
    rawPath
}

/**
 * The body ceiling of this call: [MAX_SMALL_REQUEST_BODY_BYTES] for small-body POSTs and status, owner, read-marker, watch, mute, tags,
 * pin, reaction and notification-preference PUTs, [MAX_MESSAGE_REQUEST_BODY_BYTES] for a message write, [MAX_THREAD_REQUEST_BODY_BYTES] for
 * a thread create or details write, else [MAX_REQUEST_BODY_BYTES]. Matched against the [routedPath], so an encoded spelling of the same
 * route gets the same ceiling.
 */
internal fun requestBodyLimit(call: ApplicationCall): Long {
    val method = call.request.httpMethod
    val path = routedPath(call.request.path())
    return when {
        // The live WebSocket upgrade is a GET with no body: the plugin's "no limit" answer leaves the call's channel alone. Wrapping it
        // (the test host feeds the upgraded socket's frames through the request channel) starves the server of every client frame.
        method == HttpMethod.Get && path == LIVE_SOCKET_PATH -> Long.MAX_VALUE
        method == HttpMethod.Post && (path in SMALL_BODY_PATHS || SMALL_POST_PATHS.any { it.matches(path) }) ->
            MAX_SMALL_REQUEST_BODY_BYTES
        method == HttpMethod.Put && ROOM_SMALL_PUT_PATH.matches(path) -> MAX_SMALL_REQUEST_BODY_BYTES
        method == HttpMethod.Put && PIN_PATH.matches(path) -> MAX_SMALL_REQUEST_BODY_BYTES
        method == HttpMethod.Put && USER_SETTINGS_PATH.matches(path) -> MAX_SMALL_REQUEST_BODY_BYTES
        method == HttpMethod.Put && MESSAGE_REACTION_PATH.matches(path) -> MAX_SMALL_REQUEST_BODY_BYTES
        method == HttpMethod.Post && MESSAGE_POST_PATH.matches(path) -> MAX_MESSAGE_REQUEST_BODY_BYTES
        method == HttpMethod.Put && MESSAGE_EDIT_PATH.matches(path) -> MAX_MESSAGE_REQUEST_BODY_BYTES
        method == HttpMethod.Post && THREAD_CREATE_PATH.matches(path) -> MAX_THREAD_REQUEST_BODY_BYTES
        method == HttpMethod.Put && THREAD_DETAILS_PATH.matches(path) -> MAX_THREAD_REQUEST_BODY_BYTES
        else -> MAX_REQUEST_BODY_BYTES
    }
}

/**
 * Whether Swagger UI + the spec are served: `http.exposeOpenApi` when set, else development mode. ONE
 * definition for both the route install (`Routing.kt`) and the CSP exemption
 * (`SecurityHeaders.kt`) — the exemption must never apply where the UI is not actually mounted.
 */
internal fun Application.exposesOpenApi(): Boolean =
    environment.config.propertyOrNull("http.exposeOpenApi")?.getString()
        ?.takeIf { it.isNotBlank() }?.toBoolean()
        ?: developmentMode

fun Application.configureHttp() {
    install(RequestBodyLimit) {
        bodyLimit(::requestBodyLimit)
    }
    install(CachingHeaders) {
        options { call, outgoingContent ->
            when (outgoingContent.contentType?.withoutParameters()) {
                // The SPA's static assets are content-hashed by Vite, so a day-long cache is
                // safe for both stylesheets and scripts (both JS media types — the served one
                // depends on the container's mime mapping).
                ContentType.Text.CSS,
                ContentType.Text.JavaScript,
                ContentType.Application.JavaScript,
                -> CachingOptions(CacheControl.MaxAge(maxAgeSeconds = 24 * 60 * 60))
                // index.html (and every SPA deep link answered with it) is the un-hashed entry point that must
                // pick up new asset names on deploy: `no-cache` forbids reusing a stored copy without asking the
                // server first, so a deploy is never masked by a stale shell. (ConditionalHeaders is not installed, so
                // the revalidation is a plain re-fetch of this one small file, not a 304.) Without this entry the
                // header was simply absent and browsers fell back to heuristic caching.
                ContentType.Text.Html -> CachingOptions(CacheControl.NoCache(null))
                // API answers (JSON and RFC 7807 problem+json) carry per-user, bearer-authorized data:
                // `no-store` keeps them out of browser/proxy caches (a shared machine's back button, an
                // intermediary replaying one user's list to another). Scoped to /api/ so a static JSON
                // asset the SPA ships (if one ever appears) is not swept up (`.claude/docs/security.md` "Caching").
                // `problem+json` is `no-store` too.
                ContentType.Application.Json ->
                    if (call.request.path().startsWith("/api/")) CachingOptions(CacheControl.NoStore(null)) else null
                ContentType.Application.ProblemJson ->
                    if (call.request.path().startsWith("/api/")) CachingOptions(CacheControl.NoStore(null)) else null
                else -> null
            }
        }
    }
    // The client address every per-IP bucket (login lockout, rate limits, the live channel's pending share) keys by is
    // `origin.remoteHost`. On Netty that is `InetSocketAddress.getHostName()`: a REVERSE-DNS lookup, so a client with forward-confirmed
    // PTR records for many addresses gets a different key per address, and one whose PTR is shared (or whose lookup times out) shares
    // one. The numeric address (`remoteAddress`, `getHostString()`) is the key; it is copied FIRST (Setup phase, before anything reads
    // `remoteHost`: the JDK caches the resolved name), and the proxy-trust interceptor below overrides it with the trusted hop.
    intercept(ApplicationCallPipeline.Setup) {
        call.mutableOriginConnectionPoint.remoteHost = numericClientHost(call.request.local)
    }
    // No route accepts a request body that carries a `Content-Encoding` (other than `identity`): it is refused here, before any ceiling,
    // WAF or parser reads it, so a compressed or merely labelled body is never decoded and never parsed (checkup C-SEC-1; the 415
    // vocabulary of a wrong media type). `Compression` below is response-only for the same reason.
    intercept(ApplicationCallPipeline.Setup) {
        if (hasEncodedBody(call.request.headers.getAll(HttpHeaders.ContentEncoding))) {
            // Setup ends before SecurityHeaders' Plugins-phase interceptor, so this early answer sets them itself.
            call.appendSecurityHeaders()
            call.respondProblem(HttpStatusCode.UnsupportedMediaType, "Request bodies must not be encoded (Content-Encoding)")
            finish()
        }
    }
    // CORS is installed only when a cross-origin caller actually exists (an explicit allow-list
    // via CORS_ALLOWED_HOSTS). Production is single-origin (Ktor serves the SPA) and local dev
    // goes through the Vite proxy, so the default is: no CORS plugin, browsers enforce
    // same-origin, and no Access-Control-* headers are emitted.
    val corsHosts = environment.config.propertyOrNull("http.corsHosts")?.getString()
        ?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }
        .orEmpty()
    if (corsHosts.isNotEmpty()) {
        // Ktor's CORS plugin compares the Origin with the request's own authority (`origin.serverPort` parses the Host header's port) and
        // throws a NumberFormatException on a malformed one: a 500 with an ERROR log on every call that carries an Origin. A Host header
        // is client text, so it is judged ONCE, in the Setup phase, before the CORS hook (Plugins phase) can read it: unreadable is a 400.
        intercept(ApplicationCallPipeline.Setup) {
            if (!hostIsReadable(call)) {
                call.appendSecurityHeaders()
                call.respondProblem(HttpStatusCode.BadRequest, "The Host header is malformed")
                finish()
            }
        }
        // Production admits https origins only: an http page can be rewritten in transit, and with it the token it holds.
        val corsSchemes = if (developmentMode) listOf("http", "https") else listOf("https")
        install(CORS) {
            allowMethod(HttpMethod.Options)
            allowMethod(HttpMethod.Put)
            allowMethod(HttpMethod.Delete)
            allowMethod(HttpMethod.Patch)
            allowHeader(HttpHeaders.Authorization)
            allowHeader(HttpHeaders.ContentType)
            allowHeader(EXPECTED_REVISION_HEADER)
            allowHeader(MUTATION_ID_HEADER)
            corsHosts.forEach { allowHost(it, schemes = corsSchemes) }
        }
    }
    // Behind a TLS-terminating reverse proxy / ingress, trust X-Forwarded-* so the client IP
    // (rate-limit buckets) and scheme (HTTPS redirect) are the real client's, not the proxy's.
    // Off by default: honoring these headers from direct clients would let them spoof both.
    if (environment.config.propertyOrNull("http.behindProxy")?.getString()?.toBoolean() == true) {
        val proxyHops = requireConfigInt(environment.config, "http.proxyHops", min = 1)
        // HAProxy's `option forwardedfor` APPENDS a fresh X-Forwarded-For header LINE instead of
        // merging into a line the client already sent, so the request can carry the client's own
        // (spoofed) line first and the proxy's real one second. XForwardedHeaders resolves the
        // for-header via Headers.get(name) — the FIRST header LINE only — so it would key the
        // rate limiter on the spoofable client line. Fold every X-Forwarded-For line ourselves
        // (RFC 2616: multiple header fields sharing a name may be combined by joining their
        // values with a comma, in the order received) and resolve the trusted hop directly,
        // BEFORE XForwardedHeaders reads anything: the Setup phase always runs before its
        // Plugins-phase onCall (RawForwardedForLinesTest pins the ordering against a real
        // Netty engine — ktor-client's own request writer folds repeated header() calls into
        // one wire line before send, so a plain testApplication client cannot reproduce it).
        intercept(ApplicationCallPipeline.Setup) {
            resolveForwardedForOrigin(call, proxyHops)
        }
        install(XForwardedHeaders) {
            // Only the headers the proxy contract sets — and therefore overwrites. Ktor's defaults
            // also honour X-Forwarded-Server / X-Forwarded-Protocol / X-Forwarded-SSL /
            // Front-End-Https, which a proxy that sets just the canonical ones passes through
            // from the client untouched (Lettuce's v3.6.2 finding; ForwardedHeadersTest).
            hostHeaders.clear()
            hostHeaders.add(HttpHeaders.XForwardedHost)
            protoHeaders.clear()
            protoHeaders.add(HttpHeaders.XForwardedProto)
            httpsFlagHeaders.clear()
            // Untrusted too: a client-supplied non-numeric value throws a NumberFormatException
            // inside Ktor's own handler (a 500 raised from CallSetup, before any route runs), and
            // nothing reads it — the scheme-derived default port set via protoHeaders above is
            // all the HTTPS redirect needs.
            portHeaders.clear()
            // X-Forwarded-For is resolved by resolveForwardedForOrigin above (multi-line fold);
            // leave this empty so XForwardedHeaders never overwrites that result with its own
            // first-line-only, unfolded read.
            forHeaders.clear()
        }
    }
    // Responses only. The plugin's default mode also INFLATES request bodies (`Content-Encoding`, `maxDecodedContentLength` unlimited),
    // after `RequestBodyLimit` has counted the wire bytes: an 8 KiB gzip body could inflate past the heap (checkup C-SEC-1). A request with
    // a `Content-Encoding` is refused with a 415 above, and this keeps the plugin from decoding one even if that guard were lost.
    install(Compression) {
        mode = CompressionConfig.Mode.CompressResponse
    }
    // DefaultHeaders' own `Server: Ktor/<version>` would disclose the framework and its exact version to
    // every client (checkup 2C18); a fixed generic value replaces it. `Date` stays.
    install(DefaultHeaders) {
        header(HttpHeaders.Server, "adder")
    }
    if (!developmentMode) {
        install(HSTS) {
            includeSubDomains = true
        }
        install(HttpsRedirect) {
            // The port to redirect to. By default 443, the default HTTPS port.
            sslPort = 443
            // 301 Moved Permanently, or 302 Found redirect.
            permanentRedirect = true
        }
    }
}

/**
 * The key a client is known by (see `configureHttp`): the connection's NUMERIC remote address. The origin's `remoteHost` otherwise defaults
 * to the engine's, a reverse-DNS name. Internal for the unit test, which cannot make a test host resolve one.
 */
internal fun numericClientHost(local: RequestConnectionPoint): String = local.remoteAddress

/** Whether a request's `Content-Encoding` header lines ask for anything but `identity` (a blank value is none: nothing was encoded). */
internal fun hasEncodedBody(lines: List<String>?): Boolean =
    lines.orEmpty().flatMap { it.split(',') }.map { it.trim() }.any { it.isNotEmpty() && !it.equals("identity", ignoreCase = true) }

/** Whether the request's own authority can be read: `origin.serverPort` throws on a `Host` port that is not a number. */
private fun hostIsReadable(call: ApplicationCall): Boolean =
    try {
        call.request.origin.serverPort
        true
    } catch (_: IllegalArgumentException) {
        false
    }

/**
 * The proxy-trust counterpart to XForwardedHeaders' built-in for-header handling — the identical
 * trust-from-the-end selection (`http.proxyHops`; ForwardedHeadersTest), but folding EVERY
 * X-Forwarded-For header LINE first (`getAll`, not `get`), so a line a trusted proxy APPENDS
 * rather than merges is not shadowed by a client-supplied line of the same name. A hop count in
 * excess of what the request actually carries falls back to the last available value — same
 * fallback Ktor's own useLastProxy()/skipLastProxies() apply — never an exception. Writes
 * directly into the call's MutableOriginConnectionPoint (the same attribute XForwardedHeaders
 * itself populates), so RateLimits' `call.request.origin.remoteHost` sees the resolved value
 * whether or not X-Forwarded-For is present at all.
 */
private fun resolveForwardedForOrigin(call: ApplicationCall, proxyHops: Int) {
    val hops = call.request.headers.getAll(HttpHeaders.XForwardedFor)
        ?.flatMap { it.split(',') }
        ?.map { it.trim() }
        ?.filter { it.isNotEmpty() }
        ?.takeIf { it.isNotEmpty() }
        ?: return
    val chosen = hops.getOrNull(hops.size - proxyHops) ?: hops.last()
    val origin = call.mutableOriginConnectionPoint
    origin.remoteHost = chosen
    // Ktor's own resolution (io.ktor.server.plugins.forwardedheaders.isNotHostAddress, internal)
    // also sets remoteAddress only for a value that looks like an IP rather than a hostname — no
    // letters, or an IPv6 literal (which always contains ':'); reimplemented here since the
    // original is not visible outside its module.
    if (chosen.contains(':') || chosen.none { it.isLetter() }) origin.remoteAddress = chosen
}
