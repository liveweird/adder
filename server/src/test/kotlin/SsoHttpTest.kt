package ch.nokillswit

import ch.nokillswit.auth.sso.BoundedSsoHttp
import ch.nokillswit.auth.sso.MAX_SSO_HTTP_BODY_BYTES
import ch.nokillswit.auth.sso.SsoHttpException
import ch.nokillswit.auth.sso.SsoHttpFailure
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URLDecoder
import java.time.Duration
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

class SsoHttpTest {
    @Test
    fun `GET returns JSON without ambient credentials and never follows redirects`() = withServer { server ->
        val requests = AtomicInteger()
        val headers = AtomicReference<Map<String, List<String>>>()
        server.createContext("/json") { exchange ->
            requests.incrementAndGet()
            headers.set(exchange.requestHeaders.toMap())
            val body = "{\"ready\":true}".toByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/redirect") { exchange ->
            requests.incrementAndGet()
            exchange.responseHeaders.add("Location", "/json")
            exchange.sendResponseHeaders(302, -1)
            exchange.close()
        }
        server.start()
        val client = BoundedSsoHttp(allowHttp = true)

        val response = client.getJson(base(server) + "/json")
        assertEquals(200, response.status)
        assertEquals("{\"ready\":true}", response.body)
        assertEquals("SsoHttpResponse(status=200)", response.toString())
        val received = headers.get()
        assertEquals("application/json", received.entries.first { it.key.equals("Accept", true) }.value.single())
        assertEquals("identity", received.entries.first { it.key.equals("Accept-Encoding", true) }.value.single())
        assertFalse(received.keys.any { it.equals("Cookie", true) })
        assertEquals(302, client.getJson(base(server) + "/redirect").status)
        assertEquals(2, requests.get())
    }

    @Test
    fun `POST form encodes fields and OAuth basic credentials`() = withServer { server ->
        val method = AtomicReference<String>()
        val contentType = AtomicReference<String>()
        val credentials = AtomicReference<String>()
        val form = AtomicReference<String>()
        server.createContext("/token") { exchange ->
            method.set(exchange.requestMethod)
            contentType.set(exchange.requestHeaders.getFirst("Content-Type"))
            val authorization = exchange.requestHeaders.getFirst("Authorization").removePrefix("Basic ")
            credentials.set(String(Base64.getDecoder().decode(authorization)))
            form.set(exchange.requestBody.bufferedReader().readText())
            val body = "{\"id_token\":\"signed\"}".toByteArray()
            exchange.sendResponseHeaders(201, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()

        val response = BoundedSsoHttp(allowHttp = true).postForm(
            base(server) + "/token",
            linkedMapOf("code" to "a+b", "scope" to "openid email"),
            "client id" to "s:secret",
        )
        assertEquals(201, response.status)
        assertTrue("id_token" in response.body)
        assertEquals("POST", method.get())
        assertEquals("application/x-www-form-urlencoded", contentType.get())
        assertEquals("client+id:s%3Asecret", credentials.get())
        val parsed = form.get().split('&').associate { field ->
            field.substringBefore('=') to URLDecoder.decode(field.substringAfter('='), Charsets.UTF_8)
        }
        assertEquals(mapOf("code" to "a+b", "scope" to "openid email"), parsed)
    }

    @Test
    fun `URL validation rejects malformed insecure and credential-bearing targets`() = runBlocking {
        val production = BoundedSsoHttp(allowHttp = false)
        val development = BoundedSsoHttp(allowHttp = true)
        listOf(
            production to "http://example.test/",
            development to "not a URL",
            development to "http://[::1",
            development to "http://user:secret@example.test/",
            development to "ftp://example.test/file",
            development to "http:///missing-host",
        ).forEach { (client, target) ->
            val failure = assertFailsWith<SsoHttpException>(target) { client.getJson(target) }
            assertEquals(SsoHttpFailure.INVALID_URL, failure.kind)
            assertTrue("INVALID_URL" in failure.message.orEmpty())
        }
    }

    @Test
    fun `declared and streamed oversized bodies are rejected at the same cap`() = withServer { server ->
        val oversized = ByteArray(MAX_SSO_HTTP_BODY_BYTES + 1) { 'x'.code.toByte() }
        server.createContext("/declared") { exchange ->
            exchange.sendResponseHeaders(200, oversized.size.toLong())
            exchange.close()
        }
        server.createContext("/streamed") { exchange ->
            exchange.sendResponseHeaders(200, 0)
            exchange.responseBody.use { it.write(oversized) }
        }
        server.start()
        val client = BoundedSsoHttp(allowHttp = true)

        for (path in listOf("/declared", "/streamed")) {
            val failure = assertFailsWith<SsoHttpException> { client.getJson(base(server) + path) }
            assertEquals(SsoHttpFailure.TOO_LARGE, failure.kind)
            assertEquals("http", failure.scheme)
            assertEquals("127.0.0.1", failure.host)
        }
    }

    @Test
    fun `connection failures and the total deadline return bounded failure kinds`() = withServer { server ->
        server.createContext("/slow") { exchange ->
            Thread.sleep(250)
            runCatching { exchange.sendResponseHeaders(204, -1) }
            exchange.close()
        }
        server.start()
        val timed = BoundedSsoHttp(allowHttp = true, timeout = Duration.ofMillis(30))
        val timeout = assertFailsWith<SsoHttpException> { timed.getJson(base(server) + "/slow") }
        assertEquals(SsoHttpFailure.TIMEOUT, timeout.kind)

        val unusedPort = ServerSocket(0).use { it.localPort }
        val unavailable = assertFailsWith<SsoHttpException> {
            BoundedSsoHttp(allowHttp = true, timeout = Duration.ofSeconds(2))
                .getJson("http://127.0.0.1:$unusedPort/")
        }
        assertEquals(SsoHttpFailure.UNAVAILABLE, unavailable.kind)
    }

    @Test
    fun `cancelling the caller cancels an active provider request`() = withServer { server ->
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        server.createContext("/blocked") { exchange ->
            entered.countDown()
            release.await(2, TimeUnit.SECONDS)
            runCatching { exchange.sendResponseHeaders(204, -1) }
            exchange.close()
        }
        server.start()
        val client = BoundedSsoHttp(allowHttp = true, timeout = Duration.ofSeconds(5))
        val request = async { client.getJson(base(server) + "/blocked") }
        withTimeout(2_000) {
            while (entered.count != 0L) delay(5)
        }

        request.cancelAndJoin()
        assertTrue(request.isCancelled)
        release.countDown()
    }

    @Test
    fun `a full outbound queue refuses new calls while allowing active requests to finish`() = withServer { server ->
        val entered = CountDownLatch(2)
        val release = CountDownLatch(1)
        server.createContext("/busy") { exchange ->
            entered.countDown()
            release.await(5, TimeUnit.SECONDS)
            runCatching { exchange.sendResponseHeaders(204, -1) }
            exchange.close()
        }
        server.start()
        val client = BoundedSsoHttp(allowHttp = true)
        val url = base(server) + "/busy"
        val active = List(2) { async(start = CoroutineStart.UNDISPATCHED) { client.getJson(url) } }
        val queued = mutableListOf<kotlinx.coroutines.Deferred<*>>()
        try {
            withTimeout(3_000) {
                while (entered.count != 0L) delay(5)
            }
            repeat(8) { queued += async(start = CoroutineStart.UNDISPATCHED) { client.getJson(url) } }
            val failure = assertFailsWith<SsoHttpException> { client.getJson(url) }
            assertEquals(SsoHttpFailure.BUSY, failure.kind)
        } finally {
            queued.forEach { it.cancelAndJoin() }
            release.countDown()
        }
        active.forEach { assertEquals(204, it.await().status) }
    }

    private fun base(server: HttpServer) = "http://127.0.0.1:${server.address.port}"

    private fun withServer(block: suspend CoroutineScope.(HttpServer) -> Unit) = runBlocking {
        val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        val executor = Executors.newCachedThreadPool()
        server.executor = executor
        try {
            block(server)
        } finally {
            server.stop(0)
            executor.shutdownNow()
            assertTrue(executor.awaitTermination(2, TimeUnit.SECONDS))
        }
    }
}
