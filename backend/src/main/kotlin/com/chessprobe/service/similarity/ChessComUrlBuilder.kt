package com.chessprobe.service.similarity

import org.springframework.stereotype.Component
import java.net.URI

/**
 * Builds Chess.com game links that open the viewer at a specific ply for similarity results.
 */
@Component
class ChessComUrlBuilder {
    /**
     * Returns a Chess.com URL for [platformGameId] with `?move=<ply>` appended, or `null` when no safe
     * link can be built.
     *
     * [platformGameId] may be an absolute URL (accepted only for http/https on `chess.com` or
     * `www.chess.com` under `/game/live/`, `/game/daily/` or `/game/computer/`; any existing query is
     * dropped) or a bare numeric game id, which links to `/game/daily/` when [timeControl] is `DAILY`
     * (case-insensitive) and to `/game/live/` otherwise. A negative [plyNumber] is clamped to 0.
     * Never throws: a blank, malformed or non-Chess.com id yields `null`.
     */
    fun buildExactPlyUrl(
        platformGameId: String?,
        plyNumber: Int,
        timeControl: String? = null,
    ): String? {
        if (platformGameId.isNullOrBlank()) return null
        val safePly = maxOf(0, plyNumber)

        return try {
            val uri = URI(platformGameId.trim())
            if (uri.isAbsolute) {
                formatAbsoluteUrl(uri, safePly)
            } else {
                formatRelativeId(platformGameId.trim(), timeControl, safePly)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun formatAbsoluteUrl(
        uri: URI,
        safePly: Int,
    ): String? {
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return null

        val host = uri.host?.lowercase() ?: return null
        if (host != "chess.com" && host != "www.chess.com") return null

        val path = uri.path ?: return null
        val isValidPath =
            path.startsWith("/game/live/") ||
                path.startsWith("/game/daily/") ||
                path.startsWith("/game/computer/")
        if (!isValidPath) return null

        return "$scheme://$host$path?move=$safePly"
    }

    private fun formatRelativeId(
        rawId: String,
        timeControl: String?,
        safePly: Int,
    ): String? {
        if (!NUMERIC_ID_REGEX.matches(rawId)) return null
        val type = if (timeControl?.uppercase() == "DAILY") "daily" else "live"
        return "https://www.chess.com/game/$type/$rawId?move=$safePly"
    }

    /** Shape a bare game id must have (digits only) to become a Chess.com game URL; other ids yield no URL. */
    companion object {
        private val NUMERIC_ID_REGEX = Regex("^[0-9]+$")
    }
}
