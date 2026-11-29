package com.jpluker.spotifyalt

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/**
 * Reads SpotifyAlt's GitHub Releases. Pure parsing, unit tested; the network lives in Updater.
 *
 * Each Android release carries `update.json`:
 *   {"versionName":"0.4.1","versionCode":16,"apk":"SpotifyAlt-0.4.1-Android-arm64-UNTESTED.apk","sha256":"…"}
 */
object UpdateFeed {
    const val RELEASES_URL = "https://api.github.com/repos/JPLuker/SpotifyAlt/releases?per_page=30"
    private const val TAG_PREFIX = "android-v"
    private const val MANIFEST = "update.json"

    /** Hosts the updater may talk to, including GitHub's download redirects. */
    val ALLOWED_HOSTS = setOf(
        "api.github.com",
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    )

    data class Candidate(
        val tag: String,
        val prerelease: Boolean,
        val manifestUrl: String,
        val assets: Map<String, String>, // file name -> download URL
        val notesUrl: String,
    )

    data class Update(
        val versionName: String,
        val versionCode: Long,
        val apkName: String,
        val apkUrl: String,
        val sha256: String,
        val notesUrl: String,
        val test: Boolean,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("versionName", versionName).put("versionCode", versionCode).put("apkName", apkName)
            .put("apkUrl", apkUrl).put("sha256", sha256).put("notesUrl", notesUrl).put("test", test)

        companion object {
            fun fromJson(j: JSONObject): Update? = runCatching {
                Update(
                    j.getString("versionName"), j.getLong("versionCode"), j.getString("apkName"),
                    j.getString("apkUrl"), j.getString("sha256"), j.getString("notesUrl"), j.getBoolean("test"),
                ).takeIf { isAllowedUrl(it.apkUrl) && SHA256.matches(it.sha256) }
            }.getOrNull()
        }
    }

    private val SHA256 = Regex("^[0-9a-f]{64}$")
    private val VERSION_NAME = Regex("^[0-9]+\\.[0-9]+\\.[0-9]+(-[A-Za-z0-9.]+)?$")

    fun isAllowedUrl(raw: String?): Boolean {
        val u = runCatching { URI(raw) }.getOrNull() ?: return false
        return u.scheme == "https" && u.rawUserInfo == null && u.host in ALLOWED_HOSTS
    }

    /** Android releases, newest first, that the chosen channel may use. */
    fun candidates(releasesJson: String, includeTest: Boolean): List<Candidate> {
        val arr = runCatching { JSONArray(releasesJson) }.getOrNull() ?: return emptyList()
        val out = mutableListOf<Candidate>()
        for (i in 0 until arr.length()) {
            val r = arr.optJSONObject(i) ?: continue
            val tag = r.optString("tag_name")
            if (!tag.startsWith(TAG_PREFIX) || r.optBoolean("draft")) continue
            val pre = r.optBoolean("prerelease")
            if (pre && !includeTest) continue
            val assets = mutableMapOf<String, String>()
            val list = r.optJSONArray("assets") ?: continue
            for (k in 0 until list.length()) {
                val a = list.optJSONObject(k) ?: continue
                val name = a.optString("name")
                val url = a.optString("browser_download_url")
                if (name.isNotEmpty() && isAllowedUrl(url)) assets[name] = url
            }
            val manifest = assets[MANIFEST] ?: continue
            val notes = r.optString("html_url").takeIf(::isAllowedUrl) ?: continue
            out += Candidate(tag, pre, manifest, assets, notes)
        }
        // GitHub lists releases by tag name, so 0.4.10 came after 0.4.2 and the check (which
        // reads the first few) never saw it. Newest version first, by number.
        return out.sortedWith { a, b -> compareVersions(versionOf(b.tag), versionOf(a.tag)) }
    }

    /** The numbers in a tag's version: android-v0.4.10-untested-android -> [0, 4, 10]. */
    fun versionOf(tag: String): List<Int> =
        Regex("^${TAG_PREFIX}([0-9]+(?:\\.[0-9]+)*)").find(tag)?.groupValues?.get(1)
            ?.split('.')?.map { it.toIntOrNull() ?: 0 } ?: emptyList()

    fun compareVersions(a: List<Int>, b: List<Int>): Int {
        for (i in 0 until maxOf(a.size, b.size)) {
            val d = a.getOrElse(i) { 0 }.compareTo(b.getOrElse(i) { 0 })
            if (d != 0) return d
        }
        return 0
    }

    /** The update a release offers, if its manifest is well formed and names one of its assets. */
    fun parseManifest(manifestJson: String, candidate: Candidate): Update? {
        val j = runCatching { JSONObject(manifestJson) }.getOrNull() ?: return null
        val name = j.optString("versionName")
        val code = j.optLong("versionCode", -1)
        val apk = j.optString("apk")
        val sha = j.optString("sha256").lowercase()
        if (!VERSION_NAME.matches(name) || code <= 0 || !apk.endsWith(".apk") || !SHA256.matches(sha)) return null
        // The manifest must be this release's: 0.4.1 is not 0.4.10's.
        if (candidate.tag != "android-v$name" && !candidate.tag.startsWith("android-v$name-")) return null
        val url = candidate.assets[apk] ?: return null
        return Update(name, code, apk, url, sha, candidate.notesUrl, candidate.prerelease)
    }

    /** The best update newer than what's installed, or null. */
    fun newest(updates: List<Update>, installedVersionCode: Long): Update? =
        updates.filter { it.versionCode > installedVersionCode }.maxByOrNull { it.versionCode }
}
