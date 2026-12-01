package com.jpluker.spotifyalt

import com.jpluker.spotifyalt.UrlPolicy.Decision.BLOCK
import com.jpluker.spotifyalt.UrlPolicy.Decision.EXTERNAL
import com.jpluker.spotifyalt.UrlPolicy.Decision.LOAD
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlPolicyTest {
    @Test fun playerAndSignInStayInTheApp() {
        assertEquals(LOAD, UrlPolicy.decide("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"))
        assertEquals(LOAD, UrlPolicy.decide("https://accounts.spotify.com/en/login"))
        assertEquals(LOAD, UrlPolicy.decide("https://accounts.google.com/o/oauth2/auth"))
        assertEquals(LOAD, UrlPolicy.decide("about:blank"))
    }

    @Test fun otherSitesGoToTheBrowser() {
        assertEquals(EXTERNAL, UrlPolicy.decide("https://www.spotify.com/us/premium/"))
        assertEquals(EXTERNAL, UrlPolicy.decide("http://open.spotify.com/"))
        assertEquals(EXTERNAL, UrlPolicy.decide("https://open.spotify.com.evil.example/"))
    }

    @Test fun appLinksAndScriptsGoNowhere() {
        assertEquals(BLOCK, UrlPolicy.decide("spotify:track:4uLU6hMCjMI75M1A2tKUQC"))
        assertEquals(BLOCK, UrlPolicy.decide("intent://open#Intent;scheme=spotify;end"))
        assertEquals(BLOCK, UrlPolicy.decide("javascript:alert(1)"))
        assertEquals(BLOCK, UrlPolicy.decide("file:///sdcard/x"))
        assertEquals(BLOCK, UrlPolicy.decide("https://user:pw@open.spotify.com/"))
        assertEquals(BLOCK, UrlPolicy.decide("not a url"))
        assertEquals(BLOCK, UrlPolicy.decide(null))
    }

    @Test fun onlyPlayerLinksFromOtherApps() {
        assertTrue(UrlPolicy.isPlayer("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=1"))
        assertFalse(UrlPolicy.isPlayer("https://accounts.spotify.com/"))
        assertNull(UrlPolicy.playerUrlFrom("https://example.com/"))
        assertEquals("https://open.spotify.com/album/x", UrlPolicy.playerUrlFrom("https://open.spotify.com/album/x"))
    }

    @Test fun spotifyLinksBecomePlayerPages() {
        assertEquals("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M", UrlPolicy.fromSpotifyUri("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M"))
        assertEquals("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", UrlPolicy.fromSpotifyUri("spotify://track/4uLU6hMCjMI75M1A2tKUQC"))
        assertEquals("https://open.spotify.com/user/joe/playlist/abc", UrlPolicy.fromSpotifyUri("spotify:user:joe:playlist:abc"))
        assertNull(UrlPolicy.fromSpotifyUri("spotify:evil:x"))
        assertNull(UrlPolicy.fromSpotifyUri("spotify://track/../x"))
        assertNull(UrlPolicy.fromSpotifyUri("spotify:track"))
    }

    @Test fun sharedTextAndTrackingLinks() {
        assertEquals("https://open.spotify.com/album/1?si=x", UrlPolicy.firstUrl("Listen: https://open.spotify.com/album/1?si=x."))
        assertNull(UrlPolicy.firstUrl("no link here"))
        assertEquals(UrlPolicy.LinkTarget.Direct("https://open.spotify.com/album/1"), UrlPolicy.linkTarget("https://open.spotify.com/album/1"))
        assertEquals(UrlPolicy.LinkTarget.Direct("https://open.spotify.com/track/2"), UrlPolicy.linkTarget("spotify:track:2"))
        assertEquals(UrlPolicy.LinkTarget.Resolve("https://u1.ct.sendgrid.net/ls/click?upn=x"), UrlPolicy.linkTarget("https://u1.ct.sendgrid.net/ls/click?upn=x"))
        assertEquals(UrlPolicy.LinkTarget.Resolve("https://spotify.link/abc"), UrlPolicy.linkTarget("https://spotify.link/abc"))
        assertNull(UrlPolicy.linkTarget("javascript:alert(1)"))
        assertNull(UrlPolicy.linkTarget("https://user:pw@open.spotify.com/x"))
        assertEquals("https://open.spotify.com/playlist/AbC9", UrlPolicy.spotifyUrlIn("""<meta http-equiv="refresh" content="0;url=https://open.spotify.com/playlist/AbC9?si=1">"""))
        assertNull(UrlPolicy.spotifyUrlIn("<html>nothing</html>"))
    }
}
