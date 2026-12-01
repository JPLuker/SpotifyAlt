package com.jpluker.spotifyalt

import java.net.URI

/** Which pages load in the app, which go to the browser, which go nowhere. Pure, unit tested. */
object UrlPolicy {
    enum class Decision { LOAD, EXTERNAL, BLOCK }

    const val PLAYER_HOST = "open.spotify.com"

    // The player, Spotify's sign-in pages, and the sign-in providers Spotify offers.
    private val inAppHosts = setOf(
        PLAYER_HOST,
        "accounts.spotify.com",
        "challenge.spotify.com",
        "accounts.google.com",
        "www.facebook.com",
        "m.facebook.com",
        "appleid.apple.com",
    )

    fun decide(raw: String?): Decision {
        if (raw == null) return Decision.BLOCK
        if (raw == "about:blank") return Decision.LOAD
        val uri = parse(raw) ?: return Decision.BLOCK
        val scheme = uri.scheme?.lowercase()
        if (uri.rawUserInfo != null) return Decision.BLOCK
        return when {
            scheme == "https" && uri.host?.lowercase() in inAppHosts -> Decision.LOAD
            scheme == "https" || scheme == "http" -> Decision.EXTERNAL
            // spotify:, intent:, market:, file:, javascript:, data: and the rest.
            else -> Decision.BLOCK
        }
    }

    fun isPlayer(raw: String?): Boolean {
        val uri = parse(raw ?: return false) ?: return false
        return uri.scheme == "https" && uri.host == PLAYER_HOST && uri.rawUserInfo == null
    }

    /** A link from another app, as a player URL, or null. */
    fun playerUrlFrom(raw: String?): String? = if (isPlayer(raw)) raw else null

    // ---- Links from other apps (Joseph: "Can we make it so Spotify playlist links open in heartline?")

    sealed class LinkTarget {
        /** Opens in the player as it is. */
        data class Direct(val url: String) : LinkTarget()
        /** A short or tracking link (spotify.link, an email's click tracker): follow its redirects. */
        data class Resolve(val url: String) : LinkTarget()
    }

    private val spotifyTypes = setOf("track", "album", "artist", "playlist", "show", "episode", "user", "audiobook", "chapter")
    private val idPart = Regex("^[A-Za-z0-9._-]{1,64}$")

    /** spotify:playlist:ID (or spotify://playlist/ID) as the player's page, or null. */
    fun fromSpotifyUri(raw: String?): String? {
        val s = raw?.trim() ?: return null
        val parts = when {
            s.startsWith("spotify://", ignoreCase = true) -> s.substring(10).substringBefore('?').split('/')
            s.startsWith("spotify:", ignoreCase = true) -> s.substring(8).substringBefore('?').split(':')
            else -> return null
        }.filter { it.isNotEmpty() }
        if (parts.size < 2 || parts.size % 2 != 0) return null
        val pairs = parts.chunked(2)
        if (pairs.any { (type, id) -> type.lowercase() !in spotifyTypes || !idPart.matches(id) || id.startsWith(".") }) return null
        return "https://$PLAYER_HOST/" + pairs.joinToString("/") { (type, id) -> "${type.lowercase()}/$id" }
    }

    /** The first web address in shared text ("Check this out https://open.spotify.com/…"). */
    fun firstUrl(text: String?): String? =
        Regex("""https?://[^\s<>"']+""").find(text ?: return null)?.value?.trimEnd('.', ',', ')', '!', '?')

    /** What to do with a link handed to the app (opened, shared), or null when it can't be ours. */
    fun linkTarget(raw: String?): LinkTarget? {
        val s = raw?.trim() ?: return null
        fromSpotifyUri(s)?.let { return LinkTarget.Direct(it) }
        if (isPlayer(s)) return LinkTarget.Direct(s)
        val uri = parse(s) ?: return null
        if (uri.rawUserInfo != null || uri.host.isNullOrEmpty()) return null
        return if (uri.scheme == "https" || uri.scheme == "http") LinkTarget.Resolve(s) else null
    }

    /** A player address inside a page (a short link's "open in Spotify" page), or null. */
    fun spotifyUrlIn(body: String?): String? =
        Regex("""https://open\.spotify\.com/(?:track|album|artist|playlist|show|episode|user|audiobook)/[A-Za-z0-9_-]{1,64}""")
            .find(body ?: return null)?.value

    private fun parse(raw: String): URI? = runCatching { URI(raw) }.getOrNull()
}
