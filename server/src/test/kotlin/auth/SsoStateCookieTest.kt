package ch.nokillswit.auth.sso

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class SsoStateCookieTest {
    private val cookie = SsoStateCookie("jwt-secret")

    @Test
    fun `production cookies use the host-only prefix`() {
        assertEquals("adder_sso", ssoCookieName(production = false))
        assertEquals("__Host-adder_sso", ssoCookieName(production = true))
    }

    @Test
    fun `missing empty and oversized cookies are refused`() {
        assertNull(cookie.open(null))
        assertNull(cookie.open(""))
        assertNull(cookie.open("x".repeat(2_049)))
    }

    @Test
    fun `cookies with the wrong number of segments are refused`() {
        assertNull(cookie.open("payload-only"))
        assertNull(cookie.open("payload.signature.extra"))
    }

    @Test
    fun `cookies with a malformed signature are refused`() {
        assertNull(cookie.open("payload.*"))
    }
}
