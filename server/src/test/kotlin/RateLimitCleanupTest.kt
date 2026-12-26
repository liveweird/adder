package ch.nokillswit

import ch.nokillswit.plugins.launchRateLimitCleanup
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeout
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

/** The shared rate-limit cleanup loop (`launchRateLimitCleanup`): when it starts, and that a failed tick does not end it. */
class RateLimitCleanupTest {
    @Test
    fun `the cleanup waits for the application to start however long the boot takes`() = testApplication {
        val booted = AtomicBoolean(false)
        val early = AtomicInteger()
        val ticked = CompletableDeferred<Unit>()
        application {
            launchRateLimitCleanup(intervalMillis = INTERVAL_MS) {
                if (booted.get()) ticked.complete(Unit) else early.incrementAndGet()
            }
            Thread.sleep(SLOW_BOOT_MS) // a later module that keeps the boot busy, like Flyway waiting for PostgreSQL
            booted.set(true)
        }
        startApplication()
        withTimeout(TICK_TIMEOUT_MS) { ticked.await() }
        assertEquals(0, early.get(), "no tick may run before every module is installed")
    }

    @Test
    fun `a failed cleanup is logged and the next one still runs`() = testApplication {
        val log = LogCapture("ch.nokillswit.plugins.RateLimits")
        try {
            val calls = AtomicInteger()
            val second = CompletableDeferred<Unit>()
            application {
                launchRateLimitCleanup(intervalMillis = INTERVAL_MS) {
                    if (calls.incrementAndGet() == 1) error("no database")
                    second.complete(Unit)
                }
            }
            startApplication()
            withTimeout(TICK_TIMEOUT_MS) { second.await() }
            assertNotNull(log.awaitEvent { it.formattedMessage == "shared rate-limit cleanup failed (IllegalStateException)" })
        } finally {
            log.detach()
        }
    }

    private companion object {
        const val INTERVAL_MS = 10L
        const val SLOW_BOOT_MS = 200L
        const val TICK_TIMEOUT_MS = 10_000L
    }
}
