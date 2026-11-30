package com.jpluker.spotifyalt

import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * DeepDive's own Spotify sign-in: the user's own Client ID, PKCE (no secret), and the
 * heartline://deepdive link back. Kept apart from the web player's sign-in on purpose (Joseph:
 * "I would rather need the client keys to make sure it's not within the same thing"), so
 * DeepDive's requests draw on the user's own Spotify app and never on the web player's.
 *
 * Pure and unit tested; DeepDive.kt does the storage and the network.
 */
object DeepDiveAuth {
    const val REDIRECT_URI = "heartline://deepdive"
    const val AUTHORIZE_URL = "https://accounts.spotify.com/authorize"
    const val TOKEN_URL = "https://accounts.spotify.com/api/token"

    /** The same scopes DeepDive asks for, so one Spotify app serves both. */
    const val SCOPE = "user-library-read user-library-modify playlist-read-private " +
        "playlist-modify-private playlist-modify-public user-top-read " +
        "user-read-recently-played ugc-image-upload"

    private val HEX32 = Regex("^[0-9a-fA-F]{32}$")
    private val random = SecureRandom()

    /** A Spotify Client ID (32 hex characters), trimmed, or null. */
    fun cleanClientId(raw: String?): String? = raw?.trim()?.takeIf { HEX32.matches(it) }?.lowercase()

    /** A Last.fm API key (32 hex characters), trimmed, or null. */
    fun cleanLastfmKey(raw: String?): String? = raw?.trim()?.takeIf { HEX32.matches(it) }?.lowercase()

    /** URL-safe random text for the PKCE verifier and the state. */
    fun randomToken(bytes: Int): String {
        val b = ByteArray(bytes)
        random.nextBytes(b)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(b)
    }

    /** S256 challenge for a verifier (RFC 7636). */
    fun challenge(verifier: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    fun authorizeUrl(clientId: String, challenge: String, state: String): String {
        fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
        return AUTHORIZE_URL + "?response_type=code" +
            "&client_id=" + enc(clientId) +
            "&scope=" + enc(SCOPE) +
            "&code_challenge_method=S256" +
            "&code_challenge=" + enc(challenge) +
            "&redirect_uri=" + enc(REDIRECT_URI) +
            "&state=" + enc(state)
    }

    sealed class Callback {
        data class Code(val code: String) : Callback()
        data class Refused(val error: String) : Callback()
        object NotOurs : Callback()
        object BadState : Callback()
    }

    /** The heartline://deepdive link Spotify sends back, checked against the state we sent. */
    fun parseCallback(raw: String?, expectedState: String?): Callback {
        val uri = runCatching { URI(raw ?: return Callback.NotOurs) }.getOrNull() ?: return Callback.NotOurs
        if (uri.scheme != "heartline" || uri.host != "deepdive") return Callback.NotOurs
        val params = (uri.rawQuery ?: "").split('&').filter { it.isNotEmpty() }.associate {
            val i = it.indexOf('=')
            val k = if (i < 0) it else it.substring(0, i)
            val v = if (i < 0) "" else it.substring(i + 1)
            URLDecoder.decode(k, "UTF-8") to URLDecoder.decode(v, "UTF-8")
        }
        val state = params["state"]
        if (expectedState.isNullOrEmpty() || state != expectedState) return Callback.BadState
        params["error"]?.let { return Callback.Refused(it.take(80)) }
        val code = params["code"]?.takeIf { it.isNotBlank() && it.length < 2000 } ?: return Callback.Refused("no code")
        return Callback.Code(code)
    }

    fun codeExchangeBody(clientId: String, code: String, verifier: String): String {
        fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
        return "grant_type=authorization_code&code=" + enc(code) +
            "&redirect_uri=" + enc(REDIRECT_URI) +
            "&client_id=" + enc(clientId) +
            "&code_verifier=" + enc(verifier)
    }

    fun refreshBody(clientId: String, refreshToken: String): String {
        fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
        return "grant_type=refresh_token&refresh_token=" + enc(refreshToken) + "&client_id=" + enc(clientId)
    }

    data class Tokens(val access: String, val refresh: String?, val expiresAtMs: Long, val scope: String)

    /** Spotify's token answer. A refresh may leave out refresh_token: keep the old one then. */
    fun parseTokens(body: String, nowMs: Long): Tokens? {
        val json = runCatching { JSONObject(body) }.getOrNull() ?: return null
        val access = json.optString("access_token").takeIf { it.isNotBlank() && it.length < 4000 } ?: return null
        val refresh = json.optString("refresh_token").takeIf { it.isNotBlank() && it.length < 4000 }
        val expires = json.optLong("expires_in", 3600L).coerceIn(60L, 86_400L)
        return Tokens(access, refresh, nowMs + expires * 1000L, json.optString("scope").take(500))
    }
}
