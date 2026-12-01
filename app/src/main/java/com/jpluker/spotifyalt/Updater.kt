package com.jpluker.spotifyalt

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread

/**
 * In-app updates (DATA-AND-UPDATES.md 3.2): at most one check a day, never installs without
 * the user's tap and Android's own confirmation, verifies hash, package, version and signer
 * before installing, fetches only from GitHub's release hosts.
 */
object Updater {
    private const val TAG = "SpotifyAlt"
    private const val PREFS = "updates"
    private const val DAY_MS = 24L * 60 * 60 * 1000
    private const val MAX_APK_BYTES = 400L * 1024 * 1024
    private const val CHANNEL = "spotifyalt_updates"
    private const val NOTIFY_ID = 1702
    const val ACTION_INSTALL = "com.jpluker.spotifyalt.INSTALL_UPDATE"

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var busy = false
    @Volatile private var status = "Not checked yet"
    @Volatile private var available: UpdateFeed.Update? = null

    /** Called on the main thread whenever the state the settings panel shows changes. */
    var onState: ((JSONObject) -> Unit)? = null

    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun autoCheck(c: Context) = prefs(c).getBoolean("auto", true)
    // No tested Android release exists yet, so test builds are on by default (CLAUDE.md Deviations).
    fun testBuilds(c: Context) = prefs(c).getBoolean("test", true)

    fun state(c: Context): JSONObject {
        val a = available ?: prefs(c).getString("available", null)?.let { s ->
            runCatching { UpdateFeed.Update.fromJson(JSONObject(s)) }.getOrNull()
        }?.takeIf { it.versionCode > BuildConfig.VERSION_CODE }
        return JSONObject()
            .put("installed", BuildConfig.VERSION_NAME)
            .put("auto", autoCheck(c))
            .put("test", testBuilds(c))
            .put("busy", busy)
            .put("status", status)
            .put("available", a?.versionName ?: JSONObject.NULL)
            .put("links", Links.state(c)) // the settings panel's "Spotify links" line
    }

    /** Sends the state again (back from Android's link settings). */
    fun refresh(c: Context) = publish(c)

    private fun publish(c: Context) {
        val s = state(c)
        main.post { onState?.invoke(s) }
    }

    /** Requests from the settings panel: state, check, install, set auto/test. */
    fun handle(c: Context, req: JSONObject, activity: android.app.Activity?) {
        when (req.optString("action")) {
            "check" -> check(c.applicationContext, manual = true)
            "install" -> if (activity != null) install(activity) else Log.w(TAG, "Install needs the app open")
            "link-settings" -> if (activity != null) Links.openSettings(activity)
            "set" -> {
                val key = req.optString("key")
                if (key == "auto" || key == "test") {
                    prefs(c).edit().putBoolean(key, req.optBoolean("value")).apply()
                }
                publish(c)
            }
            else -> publish(c)
        }
    }

    /** Daily check from the activity; returns at once, runs in the background. */
    fun checkIfDue(c: Context) {
        val last = prefs(c).getLong("lastCheck", 0)
        if (!autoCheck(c) || System.currentTimeMillis() - last < DAY_MS) return
        check(c.applicationContext, manual = false)
    }

    fun check(c: Context, manual: Boolean) {
        if (busy) return
        busy = true
        status = "Checking…"
        publish(c)
        thread(name = "spotifyalt-update-check") {
            val started = System.currentTimeMillis()
            try {
                val releases = String(get(UpdateFeed.RELEASES_URL, 2L * 1024 * 1024), Charsets.UTF_8)
                val candidates = UpdateFeed.candidates(releases, testBuilds(c)).take(5) // newest five by version
                val updates = candidates.mapNotNull { cand ->
                    runCatching { UpdateFeed.parseManifest(String(get(cand.manifestUrl, 64 * 1024), Charsets.UTF_8), cand) }
                        .onFailure { Log.w(TAG, "Skipped ${cand.tag}: ${it.message}") }
                        .getOrNull()
                }
                val best = UpdateFeed.newest(updates, BuildConfig.VERSION_CODE.toLong())
                prefs(c).edit()
                    .putLong("lastCheck", started)
                    .putString("available", best?.toJson()?.toString())
                    .apply()
                available = best
                status = if (best != null) "${best.versionName} is ready" else "Up to date"
                if (best != null && !manual) notifyAvailable(c, best)
            } catch (err: Exception) {
                // "Couldn't look" is not "nothing new" (CODING.md 3.4).
                status = "Couldn't check: ${err.message?.take(80)}"
                Log.w(TAG, "Update check failed", err)
            } finally {
                busy = false
                publish(c)
            }
        }
    }

    private fun install(activity: android.app.Activity) {
        val c = activity.applicationContext
        val update = available ?: prefs(c).getString("available", null)?.let { UpdateFeed.Update.fromJson(JSONObject(it)) }
        if (update == null || update.versionCode <= BuildConfig.VERSION_CODE) {
            status = "Up to date"
            publish(c)
            return
        }
        if (!c.packageManager.canRequestPackageInstalls()) {
            status = "Allow Heartline to install updates, then tap Update again"
            publish(c)
            activity.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${c.packageName}"))
            )
            return
        }
        if (busy) return
        busy = true
        status = "Downloading ${update.versionName}…"
        publish(c)
        thread(name = "spotifyalt-update-install") {
            try {
                val apk = download(c, update)
                verifyApk(c, apk, update)
                status = "Installing ${update.versionName}…"
                publish(c)
                commit(c, apk)
            } catch (err: Exception) {
                status = "Update failed: ${err.message?.take(120)}"
                Log.w(TAG, "Update failed", err)
                busy = false
                publish(c)
            }
        }
    }

    /** Download to a .part file, check the SHA-256, then rename (DATA-AND-UPDATES 3.2). */
    private fun download(c: Context, update: UpdateFeed.Update): File {
        val dir = File(c.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { f -> if (f.name != update.apkName) f.delete() }
        val final = File(dir, update.apkName)
        if (final.exists() && sha256(final) == update.sha256) return final
        val part = File(dir, "${update.apkName}.part")
        part.delete()
        val conn = open(update.apkUrl)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            var total = 0L
            conn.inputStream.use { input ->
                part.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_APK_BYTES) throw IOException("download too large")
                        digest.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
            }
            val got = digest.digest().joinToString("") { "%02x".format(it) }
            if (got != update.sha256) {
                part.delete()
                throw IOException("the download didn't match its checksum, so it was deleted")
            }
        } finally {
            conn.disconnect()
        }
        if (!part.renameTo(final)) throw IOException("couldn't save the download")
        return final
    }

    /** Right before installing: hash, package id, a higher version, and the same signer. */
    private fun verifyApk(c: Context, apk: File, update: UpdateFeed.Update) {
        if (sha256(apk) != update.sha256) throw IOException("checksum changed on disk")
        val pm = c.packageManager
        val info = pm.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNING_CERTIFICATES)
            ?: throw IOException("not a readable APK")
        if (info.packageName != c.packageName) throw IOException("wrong app (${info.packageName})")
        if (info.longVersionCode <= BuildConfig.VERSION_CODE) throw IOException("not newer than this version")
        val mine = pm.getPackageInfo(c.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        val theirs = info.signingInfo?.apkContentsSigners?.map { sha256(it.toByteArray()) }?.toSet().orEmpty()
        val ours = mine.signingInfo?.apkContentsSigners?.map { sha256(it.toByteArray()) }?.toSet().orEmpty()
        if (theirs.isEmpty() || theirs != ours) throw IOException("signed with a different key")
    }

    private fun commit(c: Context, apk: File) {
        val installer = c.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(c.packageName)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("base.apk", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val pending = PendingIntent.getBroadcast(c, id, Intent(c, InstallResultReceiver::class.java), flags)
            session.commit(pending.intentSender)
        }
    }

    /** Package installer results: ask the user to confirm, or report what went wrong. */
    class InstallResultReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val code = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            when (code) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    @Suppress("DEPRECATION")
                    val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                    confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)?.let(context::startActivity)
                }
                PackageInstaller.STATUS_SUCCESS -> Unit // the app restarts as the new version
                else -> {
                    val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "code $code"
                    status = if (code == PackageInstaller.STATUS_FAILURE_ABORTED) "Update cancelled" else "Update failed: $msg"
                    Log.w(TAG, "Install result $code: $msg")
                    busy = false
                    publish(context)
                }
            }
        }
    }

    private fun notifyAvailable(c: Context, update: UpdateFeed.Update) {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Heartline updates", NotificationManager.IMPORTANCE_LOW))
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val install = PendingIntent.getActivity(
            c, 10, Intent(c, MainActivity::class.java).setAction(ACTION_INSTALL)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP), flags,
        )
        val notes = PendingIntent.getActivity(c, 11, Intent(Intent.ACTION_VIEW, Uri.parse(update.notesUrl)), flags)
        val n = NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("Heartline ${update.versionName} is ready")
            .setContentText(if (update.test) "Test build. Music stops while it installs." else "Music stops while it installs.")
            .setContentIntent(notes)
            .setAutoCancel(true)
            .addAction(0, "Update", install)
            .build()
        nm.notify(NOTIFY_ID, n)
    }

    // ------------------------------------------------------------------ network

    private fun get(url: String, maxBytes: Long): ByteArray {
        val conn = open(url)
        try {
            conn.inputStream.use { input ->
                val bytes = input.readBytes()
                if (bytes.size > maxBytes) throw IOException("response too large")
                return bytes
            }
        } finally {
            conn.disconnect()
        }
    }

    /** GET with redirects followed by hand, only to allowed HTTPS hosts. No credentials, ever. */
    private fun open(start: String): HttpsURLConnection {
        var url = start
        repeat(5) {
            if (!UpdateFeed.isAllowedUrl(url)) throw IOException("blocked host: ${URL(url).host}")
            val conn = URL(url).openConnection() as HttpsURLConnection
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 15000
            conn.readTimeout = 30000
            conn.setRequestProperty("Accept", if (url.startsWith("https://api.github.com/")) "application/vnd.github+json" else "application/octet-stream")
            conn.setRequestProperty("User-Agent", "SpotifyAlt/${BuildConfig.VERSION_NAME}")
            val code = conn.responseCode
            if (code in 300..399) {
                val next = conn.getHeaderField("Location") ?: throw IOException("redirect without a location")
                conn.disconnect()
                url = URL(URL(url), next).toString()
                return@repeat
            }
            if (code != HttpURLConnection.HTTP_OK) {
                conn.disconnect()
                throw IOException("HTTP $code")
            }
            return conn
        }
        throw IOException("too many redirects")
    }

    private fun sha256(f: File): String {
        val d = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                d.update(buf, 0, n)
            }
        }
        return d.digest().joinToString("") { "%02x".format(it) }
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
