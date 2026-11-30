package com.jpluker.spotifyalt

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeepDiveAuthTest {
    private val id = "0123456789abcdef0123456789ABCDEF"

    @Test fun clientIdIs32Hex() {
        assertEquals(id.lowercase(), DeepDiveAuth.cleanClientId("  $id "))
        assertNull(DeepDiveAuth.cleanClientId("not-a-client-id"))
        assertNull(DeepDiveAuth.cleanClientId(id + "0"))
        assertNull(DeepDiveAuth.cleanClientId(null))
    }

    @Test fun challengeIsRfc7636() {
        // RFC 7636 appendix B.
        assertEquals(
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            DeepDiveAuth.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        )
    }

    @Test fun randomTokensDiffer() {
        val a = DeepDiveAuth.randomToken(16)
        assertNotEquals(a, DeepDiveAuth.randomToken(16))
        assertTrue(a.matches(Regex("^[A-Za-z0-9_-]+$")))
    }

    @Test fun authorizeUrlCarriesOurRedirectAndPkce() {
        val url = DeepDiveAuth.authorizeUrl(id, "CH", "ST")
        assertTrue(url.startsWith("https://accounts.spotify.com/authorize?"))
        assertTrue(url.contains("redirect_uri=heartline%3A%2F%2Fdeepdive"))
        assertTrue(url.contains("code_challenge_method=S256&code_challenge=CH"))
        assertTrue(url.contains("state=ST"))
        assertTrue(url.contains("client_id=$id"))
    }

    @Test fun callbackNeedsOurStateAndScheme() {
        assertEquals(DeepDiveAuth.Callback.Code("abc"), DeepDiveAuth.parseCallback("heartline://deepdive?code=abc&state=S1", "S1"))
        assertEquals(DeepDiveAuth.Callback.BadState, DeepDiveAuth.parseCallback("heartline://deepdive?code=abc&state=S2", "S1"))
        assertEquals(DeepDiveAuth.Callback.BadState, DeepDiveAuth.parseCallback("heartline://deepdive?code=abc&state=S1", null))
        assertEquals(DeepDiveAuth.Callback.Refused("access_denied"), DeepDiveAuth.parseCallback("heartline://deepdive?error=access_denied&state=S1", "S1"))
        assertEquals(DeepDiveAuth.Callback.NotOurs, DeepDiveAuth.parseCallback("https://open.spotify.com/playlist/x", "S1"))
        assertEquals(DeepDiveAuth.Callback.NotOurs, DeepDiveAuth.parseCallback("heartline://other?code=abc&state=S1", "S1"))
    }

    @Test fun tokensKeepTheOldRefreshWhenLeftOut() {
        val t = DeepDiveAuth.parseTokens("""{"access_token":"A","refresh_token":"R","expires_in":3600,"scope":"x"}""", 1000L)!!
        assertEquals("A", t.access)
        assertEquals("R", t.refresh)
        assertEquals(1000L + 3_600_000L, t.expiresAtMs)
        val r = DeepDiveAuth.parseTokens("""{"access_token":"B","expires_in":3600}""", 0L)!!
        assertNull(r.refresh)
        assertNull(DeepDiveAuth.parseTokens("""{"error":"invalid_grant"}""", 0L))
        assertNull(DeepDiveAuth.parseTokens("not json", 0L))
    }

    @Test fun bodiesAreFormEncoded() {
        val b = DeepDiveAuth.codeExchangeBody(id, "c/d", "v")
        assertTrue(b.contains("grant_type=authorization_code"))
        assertTrue(b.contains("code=c%2Fd"))
        assertTrue(b.contains("redirect_uri=heartline%3A%2F%2Fdeepdive"))
        assertTrue(b.contains("code_verifier=v"))
        assertTrue(DeepDiveAuth.refreshBody(id, "r+t").contains("refresh_token=r%2Bt"))
    }
}
