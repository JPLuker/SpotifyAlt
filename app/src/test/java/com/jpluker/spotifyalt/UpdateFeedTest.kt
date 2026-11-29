package com.jpluker.spotifyalt

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateFeedTest {
    private val sha = "a".repeat(64)

    private fun release(tag: String, pre: Boolean, apk: String, draft: Boolean = false, host: String = "github.com") = """
        {"tag_name":"$tag","prerelease":$pre,"draft":$draft,"html_url":"https://github.com/JPLuker/SpotifyAlt/releases/tag/$tag",
         "assets":[
           {"name":"update.json","browser_download_url":"https://$host/JPLuker/SpotifyAlt/releases/download/$tag/update.json"},
           {"name":"$apk","browser_download_url":"https://$host/JPLuker/SpotifyAlt/releases/download/$tag/$apk"}]}
    """.trimIndent()

    private val feed = "[" + listOf(
        release("android-v0.4.2-untested-android", true, "SpotifyAlt-0.4.2-Android-arm64-UNTESTED.apk"),
        release("android-v0.4.1", false, "SpotifyAlt-0.4.1-Android-arm64.apk"),
        release("desktop-v0.3.0", false, "Heartline-0.3.0-Linux-x64.deb"),
        release("android-v0.4.3-untested-android", true, "x.apk", draft = true),
        release("android-v0.4.4-untested-android", true, "y.apk", host = "evil.example"),
    ).joinToString(",") + "]"

    @Test fun onlyAndroidReleasesTheChannelAllows() {
        val all = UpdateFeed.candidates(feed, includeTest = true).map { it.tag }
        assertEquals(listOf("android-v0.4.2-untested-android", "android-v0.4.1"), all)
        val stable = UpdateFeed.candidates(feed, includeTest = false).map { it.tag }
        assertEquals(listOf("android-v0.4.1"), stable)
    }

    @Test fun manifestMustMatchItsRelease() {
        val cand = UpdateFeed.candidates(feed, true).first()
        val ok = UpdateFeed.parseManifest(
            """{"versionName":"0.4.2","versionCode":17,"apk":"SpotifyAlt-0.4.2-Android-arm64-UNTESTED.apk","sha256":"$sha"}""", cand,
        )!!
        assertEquals(17, ok.versionCode)
        assertTrue(ok.test)
        assertTrue(ok.apkUrl.endsWith("SpotifyAlt-0.4.2-Android-arm64-UNTESTED.apk"))
        // Wrong version for the tag, an asset that isn't in the release, a bad hash.
        assertNull(UpdateFeed.parseManifest("""{"versionName":"0.9.0","versionCode":99,"apk":"SpotifyAlt-0.4.2-Android-arm64-UNTESTED.apk","sha256":"$sha"}""", cand))
        assertNull(UpdateFeed.parseManifest("""{"versionName":"0.4.2","versionCode":17,"apk":"other.apk","sha256":"$sha"}""", cand))
        assertNull(UpdateFeed.parseManifest("""{"versionName":"0.4.2","versionCode":17,"apk":"SpotifyAlt-0.4.2-Android-arm64-UNTESTED.apk","sha256":"nope"}""", cand))
        assertNull(UpdateFeed.parseManifest("not json", cand))
    }

    @Test fun newestVersionFirstNotGithubsNameOrder() {
        // GitHub's order on 2026-11-29: by name, so 0.4.10 sat below 0.4.2 and the check missed it.
        val tags = listOf("0.4.9", "0.4.8", "0.4.7", "0.4.4", "0.4.3", "0.4.2", "0.4.10", "0.4.1")
        val list = "[" + tags.joinToString(",") { release("android-v$it-untested-android", true, "SpotifyAlt-$it-Android-arm64-UNTESTED.apk") } + "]"
        val order = UpdateFeed.candidates(list, true).map { it.tag.removePrefix("android-v").removeSuffix("-untested-android") }
        assertEquals(listOf("0.4.10", "0.4.9", "0.4.8", "0.4.7", "0.4.4"), order.take(5))
        assertEquals(listOf(0, 5, 0), UpdateFeed.versionOf("android-v0.5.0-untested-android"))
    }

    @Test fun manifestVersionMustBeTheTagsExactly() {
        val cand = UpdateFeed.candidates("[" + release("android-v0.4.10-untested-android", true, "x.apk") + "]", true).first()
        assertNull(UpdateFeed.parseManifest("""{"versionName":"0.4.1","versionCode":16,"apk":"x.apk","sha256":"$sha"}""", cand))
        assertEquals(25L, UpdateFeed.parseManifest("""{"versionName":"0.4.10","versionCode":25,"apk":"x.apk","sha256":"$sha"}""", cand)!!.versionCode)
    }

    @Test fun newestOnlyIfNewer() {
        val a = UpdateFeed.Update("0.4.1", 16, "a.apk", "https://github.com/a", sha, "https://github.com/n", false)
        val b = UpdateFeed.Update("0.4.2", 17, "b.apk", "https://github.com/b", sha, "https://github.com/n", true)
        assertEquals(b, UpdateFeed.newest(listOf(a, b), 15))
        assertEquals(b, UpdateFeed.newest(listOf(a, b), 16))
        assertNull(UpdateFeed.newest(listOf(a, b), 17))
    }

    @Test fun onlyGithubHostsOverHttps() {
        assertTrue(UpdateFeed.isAllowedUrl("https://objects.githubusercontent.com/x"))
        assertTrue(UpdateFeed.isAllowedUrl("https://release-assets.githubusercontent.com/x"))
        assertFalse(UpdateFeed.isAllowedUrl("http://github.com/x"))
        assertFalse(UpdateFeed.isAllowedUrl("https://github.com.evil.example/x"))
        assertFalse(UpdateFeed.isAllowedUrl("https://user:pw@github.com/x"))
        assertFalse(UpdateFeed.isAllowedUrl(null))
    }

    @Test fun savedUpdateRoundTrips() {
        val u = UpdateFeed.Update("0.4.2", 17, "b.apk", "https://github.com/b", sha, "https://github.com/n", true)
        assertEquals(u, UpdateFeed.Update.fromJson(u.toJson()))
        assertNull(UpdateFeed.Update.fromJson(u.toJson().put("apkUrl", "https://evil.example/b")))
    }
}
