package com.jpluker.spotifyalt

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.verify.domain.DomainVerificationManager
import android.content.pm.verify.domain.DomainVerificationUserState
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.widget.Toast
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Spotify links from other apps (Joseph: "Can we make it so Spotify playlist links open in
 * heartline?"). Three ways in: Android hands Heartline open.spotify.com links once the user turns
 * them on (Spotify's own app holds them, verified, until then); Share → Heartline from any app; and
 * spotify: links. Short and tracking links (spotify.link, an email's click tracker) are followed,
 * redirect by redirect, without cookies or sign-in, and open only if they end at open.spotify.com.
 */
object Links {
    private const val TAG = "SpotifyAlt"
    private const val MAX_HOPS = 8
    private val main = Handler(Looper.getMainLooper())

    fun open(activity: Activity, raw: String?) {
        when (val target = UrlPolicy.linkTarget(raw)) {
            is UrlPolicy.LinkTarget.Direct -> PlayerSession.loadUri(target.url)
            is UrlPolicy.LinkTarget.Resolve -> {
                val app = activity.applicationContext
                thread(name = "spotifyalt-link") {
                    val url = runCatching { resolve(target.url) }
                        .onFailure { Log.w(TAG, "Link not followed: ${it.javaClass.simpleName}") }
                        .getOrNull()
                    main.post {
                        if (url != null) PlayerSession.loadUri(url)
                        else Toast.makeText(app, "That link doesn't lead to Spotify", Toast.LENGTH_SHORT).show()
                    }
                }
            }
            null -> Toast.makeText(activity, "No Spotify link in that", Toast.LENGTH_SHORT).show()
        }
    }

    /** Follows redirects by hand; returns the player address it ends at, or null. */
    private fun resolve(start: String): String? {
        var url = start
        repeat(MAX_HOPS) {
            if (UrlPolicy.isPlayer(url)) return url
            UrlPolicy.fromSpotifyUri(url)?.let { return it }
            val parsed = URL(url)
            if (parsed.protocol != "https" && parsed.protocol != "http") return null
            val conn = parsed.openConnection() as HttpURLConnection
            try {
                conn.instanceFollowRedirects = false
                conn.connectTimeout = 8000
                conn.readTimeout = 8000
                conn.useCaches = false
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Heartline/${BuildConfig.VERSION_NAME}")
                val code = conn.responseCode
                if (code in 300..399) {
                    val next = conn.getHeaderField("Location") ?: return null
                    url = URL(parsed, next).toString()
                    return@repeat
                }
                if (code != 200) return null
                // A page that sends you on with a script or a meta refresh: look for the address.
                val head = conn.inputStream.use { input ->
                    val buf = ByteArray(64 * 1024)
                    var n = 0
                    while (n < buf.size) {
                        val r = input.read(buf, n, buf.size - n)
                        if (r < 0) break
                        n += r
                    }
                    String(buf, 0, n, Charsets.UTF_8)
                }
                return UrlPolicy.spotifyUrlIn(head)
            } finally {
                conn.disconnect()
            }
        }
        return null
    }

    /** Where open.spotify.com links go: "heartline", "elsewhere", or "unknown" before Android 12. */
    fun state(c: Context): String {
        if (Build.VERSION.SDK_INT < 31) return "unknown"
        return runCatching {
            val dvm = c.getSystemService(DomainVerificationManager::class.java) ?: return "unknown"
            val user = dvm.getDomainVerificationUserState(c.packageName) ?: return "unknown"
            val host = user.hostToStateMap[UrlPolicy.PLAYER_HOST]
            if (user.isLinkHandlingAllowed && host != null && host != DomainVerificationUserState.DOMAIN_STATE_NONE) "heartline" else "elsewhere"
        }.getOrDefault("unknown")
    }

    /** Android's "Open by default" screen for Heartline, where open.spotify.com is added. */
    fun openSettings(activity: Activity) {
        val pkg = Uri.parse("package:${activity.packageName}")
        val intent = if (Build.VERSION.SDK_INT >= 31) Intent(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS, pkg)
        else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)
        runCatching { activity.startActivity(intent) }
            .onFailure { activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)) }
    }
}
