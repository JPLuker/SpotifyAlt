package com.jpluker.spotifyalt

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * DeepDive in Heartline, step 1: setup and sign-in with the user's own Spotify app.
 *
 * - The Client ID, the Last.fm key and the refresh token are encrypted in SecretStore and stay
 *   in the app. The page gets only a short-lived access token, on request, kept in its memory.
 * - Sign-in runs in the user's browser (RFC 8252) and comes back through heartline://deepdive.
 * - Status goes to the settings panel as "deepdive-state"; it never carries a key or a token.
 */
object DeepDive {
    private const val TAG = "SpotifyAlt"
    private const val ME_URL = "https://api.spotify.com/v1/me"

    @Volatile var onMessage: ((JSONObject) -> Unit)? = null

    private val main = Handler(Looper.getMainLooper())
    private var store: SecretStore? = null
    private fun store(c: Context) = store ?: SecretStore(c, "deepdive").also { store = it }
    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences("deepdive", Context.MODE_PRIVATE)

    // In memory only.
    @Volatile private var access: String? = null
    @Volatile private var accessExpiresAt = 0L
    @Volatile private var status = ""
    @Volatile private var busy = false

    /** Requests from the settings panel and from Heartline's DeepDive code. */
    fun handle(c: Context, req: JSONObject, activity: Activity?) {
        when (req.optString("action")) {
            "set" -> set(c, req)
            // One button (Joseph: "save and connect shouldn't be separate things"): whatever was
            // typed is saved first, then sign-in starts, unless the Client ID typed is wrong.
            "connect" -> {
                val typed = req.optString("clientId")
                if (typed.isNotBlank() && DeepDiveAuth.cleanClientId(typed) == null) {
                    status = "That isn't a Client ID: it's 32 letters and numbers, on your app's page on Spotify's dashboard."
                    publish(c)
                } else {
                    if (req.has("clientId") || req.has("lastfm")) set(c, req)
                    connect(c, activity)
                }
            }
            "notify" -> notifyDone(c, req.optString("title").take(80), req.optString("text").take(160), req.optString("job").take(40))
            "disconnect" -> disconnect(c)
            "token" -> token(c, req.optString("id").take(40))
            else -> publish(c)
        }
    }

    private fun set(c: Context, req: JSONObject) {
        val s = store(c)
        if (req.has("clientId")) {
            val raw = req.optString("clientId")
            val id = DeepDiveAuth.cleanClientId(raw)
            when {
                raw.isBlank() -> {
                    s.put("clientId", null)
                    forget(c)
                    status = "Client ID removed."
                }
                id == null -> status = "That isn't a Client ID: it's 32 letters and numbers, from your app's page on Spotify's dashboard."
                id != s.get("clientId") -> {
                    s.put("clientId", id)
                    forget(c) // a sign-in belongs to the app it was made with
                    status = "Client ID saved. Connect to sign in."
                }
                else -> status = "Client ID saved."
            }
        }
        if (req.has("lastfm")) {
            val raw = req.optString("lastfm")
            val key = DeepDiveAuth.cleanLastfmKey(raw)
            when {
                raw.isBlank() -> { s.put("lastfm", null); status = "Last.fm key removed." }
                key == null -> status = "That isn't a Last.fm API key: it's 32 letters and numbers."
                else -> { s.put("lastfm", key); status = "Last.fm key saved." }
            }
        }
        publish(c)
    }

    private fun connect(c: Context, activity: Activity?) {
        val clientId = store(c).get("clientId")
        if (clientId == null) {
            status = "Add your Client ID first."
            publish(c)
            return
        }
        if (activity == null) {
            status = "Open Heartline to connect."
            publish(c)
            return
        }
        val verifier = DeepDiveAuth.randomToken(48)
        val state = DeepDiveAuth.randomToken(16)
        // The browser may take a while, and Android may stop the app meanwhile: keep both until
        // the link comes back (encrypted, and removed as soon as it's used).
        store(c).put("pkceVerifier", verifier)
        store(c).put("pkceState", state)
        val url = DeepDiveAuth.authorizeUrl(clientId, DeepDiveAuth.challenge(verifier), state)
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
            status = "Signing in on Spotify's page…"
        } catch (e: Exception) {
            status = "No browser to sign in with."
        }
        publish(c)
    }

    /** heartline://deepdive?code=…&state=… from the browser. True if it was ours. */
    fun onCallback(c: Context, link: String?): Boolean {
        val s = store(c)
        val result = DeepDiveAuth.parseCallback(link, s.get("pkceState"))
        if (result is DeepDiveAuth.Callback.NotOurs) return false
        val verifier = s.get("pkceVerifier")
        s.put("pkceState", null)
        s.put("pkceVerifier", null)
        when (result) {
            is DeepDiveAuth.Callback.BadState -> status = "That sign-in link didn't come from this phone's Connect. Try Connect again."
            is DeepDiveAuth.Callback.Refused -> status = if (result.error == "access_denied") "Sign-in cancelled." else "Spotify said no (${result.error})."
            is DeepDiveAuth.Callback.Code -> {
                val clientId = s.get("clientId")
                if (clientId == null || verifier == null) {
                    status = "Sign-in expired. Try Connect again."
                } else {
                    exchange(c, clientId, result.code, verifier)
                    return true
                }
            }
            else -> {}
        }
        publish(c)
        return true
    }

    private fun exchange(c: Context, clientId: String, code: String, verifier: String) {
        busy = true
        status = "Connecting…"
        publish(c)
        thread(name = "heartline-deepdive-signin") {
            try {
                val (code200, body) = post(DeepDiveAuth.TOKEN_URL, DeepDiveAuth.codeExchangeBody(clientId, code, verifier))
                val tokens = if (code200) DeepDiveAuth.parseTokens(body, System.currentTimeMillis()) else null
                if (tokens?.refresh == null) {
                    status = signInError(body)
                } else {
                    store(c).put("refresh", tokens.refresh)
                    access = tokens.access
                    accessExpiresAt = tokens.expiresAtMs
                    val name = whoAmI(tokens.access)
                    prefs(c).edit().putString("user", name ?: "").apply()
                    status = if (name != null) "Connected as $name." else "Connected."
                }
            } catch (e: Exception) {
                status = "Couldn't reach Spotify (${e.javaClass.simpleName})."
            } finally {
                busy = false
                publish(c)
            }
        }
    }

    private fun disconnect(c: Context) {
        forget(c)
        status = "Disconnected. Your Client ID is kept."
        publish(c)
    }

    private fun forget(c: Context) {
        store(c).put("refresh", null)
        access = null
        accessExpiresAt = 0L
        prefs(c).edit().remove("user").apply()
    }

    /** A fresh access token for the page (memory only there), refreshed when near expiry. */
    private fun token(c: Context, id: String) {
        thread(name = "heartline-deepdive-token") {
            val reply = JSONObject().put("type", "deepdive-token").put("id", id)
            try {
                val now = System.currentTimeMillis()
                var token = access
                if (token == null || now > accessExpiresAt - 60_000L) token = refresh(c)
                if (token != null) {
                    reply.put("token", token).put("expiresAt", accessExpiresAt)
                    reply.put("lastfm", store(c).get("lastfm") ?: "")
                }
                else reply.put("error", if (store(c).get("refresh") == null) "not-connected" else "refresh-failed")
            } catch (e: Exception) {
                reply.put("error", "network")
            }
            main.post { onMessage?.invoke(reply) }
        }
    }

    private fun refresh(c: Context): String? {
        val s = store(c)
        val clientId = s.get("clientId") ?: return null
        val refresh = s.get("refresh") ?: return null
        val (ok, body) = post(DeepDiveAuth.TOKEN_URL, DeepDiveAuth.refreshBody(clientId, refresh))
        if (!ok) {
            // invalid_grant: the sign-in was revoked or the app changed. Ask to connect again.
            if (body.contains("invalid_grant")) {
                forget(c)
                status = "Spotify ended the DeepDive sign-in. Connect again."
                publish(c)
            }
            return null
        }
        val tokens = DeepDiveAuth.parseTokens(body, System.currentTimeMillis()) ?: return null
        tokens.refresh?.let { s.put("refresh", it) }
        access = tokens.access
        accessExpiresAt = tokens.expiresAtMs
        return tokens.access
    }

    private fun whoAmI(token: String): String? = try {
        val conn = (URL(ME_URL).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 15_000
            setRequestProperty("Authorization", "Bearer $token")
        }
        if (conn.responseCode == 200) {
            val me = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            me.optString("display_name").ifBlank { me.optString("id") }.take(80).ifBlank { null }
        } else null
    } catch (e: Exception) {
        null
    }

    private fun post(url: String, form: String): Pair<Boolean, String> {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 15_000
            readTimeout = 15_000
            doOutput = true
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
        }
        conn.outputStream.use { it.write(form.toByteArray(Charsets.UTF_8)) }
        val code = conn.responseCode
        val body = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        return (code in 200..299) to body.take(20_000)
    }

    /** Spotify's error, in words the settings panel can show. Never echoes the body itself. */
    private fun signInError(body: String): String = when {
        body.contains("invalid_client") -> "Spotify doesn't know that Client ID."
        body.contains("redirect_uri") || body.contains("Invalid redirect") ->
            "Add ${DeepDiveAuth.REDIRECT_URI} to your app's Redirect URIs on Spotify's dashboard, then Connect again."
        body.contains("invalid_grant") -> "That sign-in expired. Connect again."
        else -> "Spotify didn't finish the sign-in. Try Connect again."
    }

    const val ACTION_OPEN = "com.jpluker.spotifyalt.DEEPDIVE_OPEN"
    const val EXTRA_JOB = "job"
    private const val CHANNEL = "deepdive"

    /** "J. Cole: 41 songs you don't have", when a job finishes while you're away from the app. */
    private fun notifyDone(c: Context, title: String, text: String, job: String) {
        if (title.isBlank()) return
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        if (android.os.Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(
                android.app.NotificationChannel(CHANNEL, "DeepDive", android.app.NotificationManager.IMPORTANCE_DEFAULT)
                    .apply { description = "When a Dip or Dive is ready" }
            )
        }
        val open = Intent(c, MainActivity::class.java).setAction(ACTION_OPEN)
            .putExtra(EXTRA_JOB, job.filter { it.isLetterOrDigit() || it == '-' || it == '_' })
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pi = android.app.PendingIntent.getActivity(
            c, job.hashCode(), open,
            android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
        )
        val n = androidx.core.app.NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_heartline)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        try {
            androidx.core.app.NotificationManagerCompat.from(c).notify(job.hashCode(), n)
        } catch (e: SecurityException) {
            Log.w(TAG, "DeepDive notification not allowed")
        }
    }

    fun publish(c: Context) {
        val s = store(c)
        val state = JSONObject()
            .put("clientId", s.get("clientId") != null)
            .put("lastfm", s.get("lastfm") != null)
            .put("connected", s.get("refresh") != null)
            .put("user", prefs(c).getString("user", "") ?: "")
            .put("status", status.take(240))
            .put("busy", busy)
            .put("redirect", DeepDiveAuth.REDIRECT_URI)
        main.post { onMessage?.invoke(JSONObject().put("type", "deepdive-state").put("state", state)) }
        if (BuildConfig.DIAGNOSTICS) Log.i(TAG, "DeepDive: ${state.toString().take(300)}")
    }
}
