package ch.nokillswit.auth.sso

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.supervisorScope

class SsoCacheTest {
    @Test
    fun `a fresh value is reused and a requested refresh is rate limited`() = runBlocking {
        var now = 0L
        var loads = 0
        val cache = StaleServingCache(ttlMillis = 1_000, clock = { now }) { "value-${++loads}" }

        assertEquals("value-1", cache.get())
        assertEquals("value-1", cache.get())
        assertEquals("value-1", cache.get { true }, "an unknown key must not hammer JWKS inside the retry interval")
        assertEquals(1, loads)

        now = 60_001
        assertEquals("value-2", cache.get { true })
        assertEquals(2, loads)
    }

    @Test
    fun `a refresh outage serves bounded stale data and retries after one minute`() = runBlocking {
        var now = 0L
        var loads = 0
        var available = true
        val cache = StaleServingCache(ttlMillis = 1_000, clock = { now }) {
            loads++
            check(available) { "provider unavailable" }
            "value-$loads"
        }

        assertEquals("value-1", cache.get())
        available = false
        now = 60_001
        assertEquals("value-1", cache.get())
        assertEquals(2, loads)
        assertEquals("value-1", cache.get(), "a failed refresh is not immediately repeated")
        assertEquals(2, loads)

        now += 60_001
        assertEquals("value-1", cache.get())
        assertEquals(3, loads)

        now = 1_001 + 24 * 60 * 60 * 1000L
        assertFailsWith<IllegalStateException> { cache.get() }
        assertEquals(4, loads)
        available = true
        assertEquals("value-5", cache.get(), "a failed load is never cached as a successful value")
    }

    @Test
    fun `concurrent callers share both a successful load and its failure`() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        var loads = 0
        val cache = StaleServingCache(ttlMillis = 1_000, clock = { 0L }) {
            loads++
            entered.complete(Unit)
            release.await()
            "shared"
        }
        val leader = async(start = CoroutineStart.UNDISPATCHED) { cache.get() }
        entered.await()
        val follower = async(start = CoroutineStart.UNDISPATCHED) { cache.get() }
        release.complete(Unit)
        assertEquals("shared", leader.await())
        assertEquals("shared", follower.await())
        assertEquals(1, loads)

        supervisorScope {
            val failedEntered = CompletableDeferred<Unit>()
            val fail = CompletableDeferred<Unit>()
            var failedLoads = 0
            val failing = StaleServingCache(ttlMillis = 1_000, clock = { 0L }) {
                failedLoads++
                failedEntered.complete(Unit)
                fail.await()
                throw IllegalArgumentException("bad discovery")
            }
            val failedLeader = async(start = CoroutineStart.UNDISPATCHED) { failing.get() }
            failedEntered.await()
            val failedFollower = async(start = CoroutineStart.UNDISPATCHED) { failing.get() }
            fail.complete(Unit)
            assertFailsWith<IllegalArgumentException> { failedLeader.await() }
            assertFailsWith<IllegalArgumentException> { failedFollower.await() }
            assertEquals(1, failedLoads)
        }
    }

    @Test
    fun `a cancelled leader abandons the flight so a waiting caller can recover`() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        var loads = 0
        val cache = StaleServingCache(ttlMillis = 1_000, clock = { 0L }) {
            loads++
            if (loads == 1) {
                entered.complete(Unit)
                awaitCancellation()
            }
            "recovered"
        }

        val leader = async(start = CoroutineStart.UNDISPATCHED) { cache.get() }
        entered.await()
        val follower = async(start = CoroutineStart.UNDISPATCHED) { cache.get() }
        leader.cancelAndJoin()

        assertEquals("recovered", follower.await())
        assertEquals(2, loads)
    }
}
