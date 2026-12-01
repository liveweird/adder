package ch.nokillswit.auth.sso

import ch.nokillswit.infra.outbound.DirectSocketFactory
import ch.nokillswit.infra.outbound.awaitBounded
import io.ktor.util.AttributeKey
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.net.Proxy
import java.net.URI
import java.net.URISyntaxException
import java.net.URLEncoder
import java.time.Duration
import java.util.Base64
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.CookieJar
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

val SsoHttpKey = AttributeKey<SsoHttp>("SsoHttp")

internal const val MAX_SSO_HTTP_BODY_BYTES = 1024 * 1024
private val DEFAULT_TIMEOUT = Duration.ofSeconds(10)

enum class SsoHttpFailure { INVALID_URL, TIMEOUT, UNAVAILABLE, TOO_LARGE, BUSY }

class SsoHttpException(val kind: SsoHttpFailure, val scheme: String?, val host: String?) :
    RuntimeException("SSO provider request failed: ${kind.name}")

class SsoHttpResponse(val status: Int, val body: String) {
    override fun toString(): String = "SsoHttpResponse(status=$status)"
}

interface SsoHttp {
    suspend fun getJson(url: String): SsoHttpResponse
    suspend fun postForm(url: String, fields: Map<String, String>, basicAuth: Pair<String, String>): SsoHttpResponse
}

class BoundedSsoHttp internal constructor(
    private val allowHttp: Boolean,
    private val timeout: Duration = DEFAULT_TIMEOUT,
) : SsoHttp {
    override suspend fun getJson(url: String): SsoHttpResponse {
        val target = parse(url)
        return execute(target, Request.Builder().url(target).headers().get().build())
    }

    override suspend fun postForm(
        url: String,
        fields: Map<String, String>,
        basicAuth: Pair<String, String>,
    ): SsoHttpResponse {
        val target = parse(url)
        val form = FormBody.Builder().apply { fields.forEach { (name, value) -> add(name, value) } }.build()
        val credentials = "${formEncode(basicAuth.first)}:${formEncode(basicAuth.second)}"
        val request = Request.Builder().url(target).headers()
            .header("Authorization", "Basic ${Base64.getEncoder().encodeToString(credentials.toByteArray())}")
            .post(form).build()
        return execute(target, request)
    }

    private fun Request.Builder.headers(): Request.Builder =
        header("Accept", "application/json").header("Accept-Encoding", "identity")

    private suspend fun execute(target: HttpUrl, request: Request): SsoHttpResponse {
        fun failure(kind: SsoHttpFailure) = SsoHttpException(kind, target.scheme, target.host)
        val operation = SsoCall(target, request, timeout)
        try {
            return withTimeoutOrNull(timeout.toMillis()) {
                executor.awaitBounded(operation::cancel, operation::execute)
            } ?: throw failure(SsoHttpFailure.TIMEOUT)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (known: SsoHttpException) {
            throw known
        } catch (_: RejectedExecutionException) {
            throw failure(SsoHttpFailure.BUSY)
        } catch (_: InterruptedIOException) {
            throw failure(SsoHttpFailure.TIMEOUT)
        } catch (_: IOException) {
            throw failure(SsoHttpFailure.UNAVAILABLE)
        } catch (_: InterruptedException) {
            throw failure(SsoHttpFailure.UNAVAILABLE)
        }
    }

    private fun parse(raw: String): HttpUrl {
        val trimmed = raw.trim()
        val uri = try { URI(trimmed) } catch (_: URISyntaxException) { null }
        val url = trimmed.toHttpUrlOrNull()
        val cleanAuthority = uri != null && uri.userInfo == null && !uri.host.isNullOrBlank()
        val schemeAllowed = url != null && (url.isHttps || (allowHttp && url.scheme == "http"))
        val cleanCredentials = url != null && url.username.isEmpty() && url.password.isEmpty()
        if (url == null || !cleanAuthority || !schemeAllowed || !cleanCredentials) {
            throw SsoHttpException(SsoHttpFailure.INVALID_URL, url?.scheme, url?.host)
        }
        return url
    }

    private fun formEncode(value: String) = URLEncoder.encode(value, Charsets.UTF_8)

    private companion object {
        val executor: ExecutorService = ThreadPoolExecutor(
            2, 2, 0, TimeUnit.MILLISECONDS, ArrayBlockingQueue(8),
            { runnable -> Thread(runnable, "sso-http").apply { isDaemon = true } },
            ThreadPoolExecutor.AbortPolicy(),
        )
    }
}

private class SsoCall(private val target: HttpUrl, private val request: Request, private val timeout: Duration) {
    private val cancelled = AtomicBoolean(false)
    private val call = AtomicReference<Call?>()

    fun cancel() {
        cancelled.set(true)
        call.get()?.cancel()
    }

    fun execute(): SsoHttpResponse {
        if (cancelled.get() || Thread.currentThread().isInterrupted) throw InterruptedIOException("call cancelled")
        val pool = ConnectionPool(0, 1, TimeUnit.NANOSECONDS)
        try {
            val newCall = client(pool).newCall(request)
            if (!call.compareAndSet(null, newCall) || cancelled.get()) {
                newCall.cancel()
                throw InterruptedIOException("call cancelled")
            }
            val response = newCall.execute()
            var completed = false
            try {
                val result = SsoHttpResponse(response.code, readBody(response))
                completed = true
                return result
            } finally {
                if (!completed) newCall.cancel()
                response.close()
            }
        } finally {
            call.getAndSet(null)?.cancel()
            pool.evictAll()
        }
    }

    private fun client(pool: ConnectionPool) = OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY)
        .socketFactory(DirectSocketFactory)
        .connectionPool(pool)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .fastFallback(false)
        .cookieJar(CookieJar.NO_COOKIES)
        .authenticator(Authenticator.NONE)
        .proxyAuthenticator(Authenticator.NONE)
        .callTimeout(timeout.toMillis(), TimeUnit.MILLISECONDS)
        .connectTimeout(timeout.toMillis(), TimeUnit.MILLISECONDS)
        .readTimeout(timeout.toMillis(), TimeUnit.MILLISECONDS)
        .writeTimeout(timeout.toMillis(), TimeUnit.MILLISECONDS)
        .build()

    private fun readBody(response: Response): String {
        val declared = response.body.contentLength()
        if (declared > MAX_SSO_HTTP_BODY_BYTES) throw tooLarge()
        val output = ByteArrayOutputStream(minOf(MAX_SSO_HTTP_BODY_BYTES, declared.coerceAtLeast(0).toInt()))
        val source = response.body.source()
        val buffer = ByteArray(8192)
        var received = 0
        while (true) {
            val count = source.read(buffer, 0, minOf(buffer.size, MAX_SSO_HTTP_BODY_BYTES - received + 1))
            if (count == -1) break
            received += count
            if (received > MAX_SSO_HTTP_BODY_BYTES) throw tooLarge()
            output.write(buffer, 0, count)
        }
        if (declared >= 0 && received.toLong() != declared) {
            throw SsoHttpException(SsoHttpFailure.UNAVAILABLE, target.scheme, target.host)
        }
        return output.toString(Charsets.UTF_8)
    }

    private fun tooLarge() = SsoHttpException(SsoHttpFailure.TOO_LARGE, target.scheme, target.host)
}
