package com.chessprobe.service

import com.chessprobe.domain.Game
import org.springframework.stereotype.Component

/** Game result from the account's side, as produced by [GameOutcomeNormalizer.normalize]. */
enum class PracticalOutcome {
    /** The account's side won. */
    WIN,

    /** The game was drawn. */
    DRAW,

    /** The account's side lost (including resignation, timeout, abandonment). */
    LOSS,
}

/** Why a game's outcome could not be trusted as practical evidence; the game yields no outcome. */
enum class PracticalEvidenceExclusionReason {
    /** The supplied side was not exactly `WHITE` or `BLACK`. */
    INVALID_AUTHORITATIVE_COLOR,

    /** The PGN header section could not be parsed. */
    MALFORMED_PGN_HEADER,

    /** The PGN header section exceeded the reader's size or tag limits. */
    PGN_HEADER_LIMIT_EXCEEDED,

    /** Neither the stored Chess.com result code nor the PGN `Result` tag maps to win, draw or loss. */
    UNNORMALIZABLE_RESULT,
}

/** Why a well-formed game is out of scope for practical evidence; the game yields no outcome. */
enum class PracticalEvidenceIneligibilityReason {
    /** The PGN `Variant` tag names something other than Standard chess. */
    UNSUPPORTED_VARIANT,
}

/** Whether the player usernames recorded on the game agree with the side the caller asserted for the account. */
enum class SideCorroboration {
    /** The account username matches exactly one side, and it is the asserted side. */
    CORROBORATED,

    /** The account username matches neither side, so the asserted side cannot be checked. */
    UNAVAILABLE,

    /** The username matches the other side, or both sides. */
    CONFLICT,
}

/**
 * Result of [GameOutcomeNormalizer.normalize]: exactly one of [outcome], [exclusionReason] or
 * [ineligibilityReason] is set.
 *
 * @property outcome the account's result; null when the game was excluded or ineligible.
 * @property exclusionReason set when the game's data is unusable.
 * @property ineligibilityReason set when the game is valid but out of scope.
 * @property sideCorroboration username check of the asserted side; `UNAVAILABLE` when normalization
 * stopped before it was evaluated (invalid color or unreadable header).
 */
data class NormalizedGameOutcome(
    val outcome: PracticalOutcome? = null,
    val exclusionReason: PracticalEvidenceExclusionReason? = null,
    val ineligibilityReason: PracticalEvidenceIneligibilityReason? = null,
    val sideCorroboration: SideCorroboration = SideCorroboration.UNAVAILABLE,
)

/** Normalizes a stored game's result to the account's perspective from the Chess.com result code and PGN headers. */
@Component
class GameOutcomeNormalizer(
    private val pgnHeaderTagReader: PgnHeaderTagReader,
) {
    /**
     * Returns [game]'s outcome for the account playing [authoritativeColor] (exactly `WHITE` or
     * `BLACK`, case-sensitive).
     *
     * The stored result code (interpreted from White's side) takes precedence over the PGN `Result`
     * tag. [accountUsername] is only used, case-insensitively, for [NormalizedGameOutcome.sideCorroboration];
     * a mismatch does not change the outcome. Never throws for bad data; see [NormalizedGameOutcome].
     */
    fun normalize(
        game: Game,
        authoritativeColor: String,
        accountUsername: String,
    ): NormalizedGameOutcome {
        if (authoritativeColor != WHITE && authoritativeColor != BLACK) {
            return NormalizedGameOutcome(
                exclusionReason = PracticalEvidenceExclusionReason.INVALID_AUTHORITATIVE_COLOR,
            )
        }

        val tags = pgnHeaderTagReader.read(game.pgn)
        if (tags.status == PgnHeaderStatus.MALFORMED) {
            return NormalizedGameOutcome(
                exclusionReason = PracticalEvidenceExclusionReason.MALFORMED_PGN_HEADER,
            )
        }
        if (tags.status == PgnHeaderStatus.LIMIT_EXCEEDED) {
            return NormalizedGameOutcome(
                exclusionReason = PracticalEvidenceExclusionReason.PGN_HEADER_LIMIT_EXCEEDED,
            )
        }

        val corroboration =
            sideCorroboration(
                authoritativeColor = authoritativeColor,
                accountUsername = accountUsername,
                persistedWhite = game.whiteUsername,
                persistedBlack = game.blackUsername,
                pgnWhite = tags.white,
                pgnBlack = tags.black,
            )

        if (tags.variant != null && !tags.variant.equals(STANDARD_VARIANT, ignoreCase = true)) {
            return NormalizedGameOutcome(
                ineligibilityReason = PracticalEvidenceIneligibilityReason.UNSUPPORTED_VARIANT,
                sideCorroboration = corroboration,
            )
        }

        val whiteOutcome =
            sourceOutcome(game.result)
                ?: pgnOutcome(tags.result)
                ?: return NormalizedGameOutcome(
                    exclusionReason = PracticalEvidenceExclusionReason.UNNORMALIZABLE_RESULT,
                    sideCorroboration = corroboration,
                )

        return NormalizedGameOutcome(
            outcome =
                if (authoritativeColor == WHITE) {
                    whiteOutcome
                } else {
                    whiteOutcome.inverted()
                },
            sideCorroboration = corroboration,
        )
    }

    /**
     * Returns a display result for the account playing [authoritativeColor] (case-insensitive):
     * `"Won by checkmate"` / `"Lost by checkmate"` for mates, otherwise `"win"`, `"loss"`, or the draw
     * code (`"draw"` when the code is not a known draw reason).
     *
     * Falls back to the raw stored `game.result` when the color is invalid or the outcome cannot be
     * normalized; null only when that stored result is null.
     */
    fun resolvePerspectiveResult(
        game: Game,
        authoritativeColor: String,
        accountUsername: String,
    ): String? {
        val color = authoritativeColor.uppercase()
        if (color != WHITE && color != BLACK) return game.result

        val normalized = normalize(game, color, accountUsername)
        val outcome = normalized.outcome

        val rawSource = game.result?.trim()?.lowercase()
        val isWhiteCheckmated = rawSource == "checkmated"
        val isPgnCheckmate = hasPgnCheckmate(game.pgn)
        val isCheckmate = isWhiteCheckmated || isPgnCheckmate

        if (isCheckmate) {
            return when (outcome) {
                PracticalOutcome.WIN -> "Won by checkmate"
                PracticalOutcome.LOSS -> "Lost by checkmate"
                PracticalOutcome.DRAW, null -> game.result
            }
        }

        if (outcome == null) return game.result

        return when (outcome) {
            PracticalOutcome.WIN -> "win"
            PracticalOutcome.LOSS -> "loss"
            PracticalOutcome.DRAW -> if (rawSource in DRAW_TOKENS) rawSource else "draw"
        }
    }

    private fun hasPgnCheckmate(pgn: String?): Boolean {
        if (pgn.isNullOrBlank()) return false
        if (pgn.contains("won by checkmate", ignoreCase = true)) return true
        return PGN_CHECKMATE_REGEX.containsMatchIn(pgn)
    }

    private fun sourceOutcome(result: String?): PracticalOutcome? =
        when (result?.trim()?.lowercase()) {
            "win" -> PracticalOutcome.WIN
            "checkmated", "resigned", "timeout", "abandoned", "lose" -> PracticalOutcome.LOSS
            "agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient" ->
                PracticalOutcome.DRAW

            else -> null
        }

    private fun pgnOutcome(result: String?): PracticalOutcome? =
        when (result) {
            "1-0" -> PracticalOutcome.WIN
            "0-1" -> PracticalOutcome.LOSS
            "1/2-1/2" -> PracticalOutcome.DRAW
            else -> null
        }

    private fun sideCorroboration(
        authoritativeColor: String,
        accountUsername: String,
        persistedWhite: String?,
        persistedBlack: String?,
        pgnWhite: String?,
        pgnBlack: String?,
    ): SideCorroboration {
        val matchesWhite =
            persistedWhite.matchesUsername(accountUsername) ||
                pgnWhite.matchesUsername(accountUsername)
        val matchesBlack =
            persistedBlack.matchesUsername(accountUsername) ||
                pgnBlack.matchesUsername(accountUsername)

        return when {
            !matchesWhite && !matchesBlack -> SideCorroboration.UNAVAILABLE
            matchesWhite.xor(matchesBlack) &&
                (
                    (matchesWhite && authoritativeColor == WHITE) ||
                        (matchesBlack && authoritativeColor == BLACK)
                ) -> SideCorroboration.CORROBORATED

            else -> SideCorroboration.CONFLICT
        }
    }

    private fun String?.matchesUsername(accountUsername: String): Boolean = this?.equals(accountUsername, ignoreCase = true) == true

    private fun PracticalOutcome.inverted(): PracticalOutcome =
        when (this) {
            PracticalOutcome.WIN -> PracticalOutcome.LOSS
            PracticalOutcome.LOSS -> PracticalOutcome.WIN
            PracticalOutcome.DRAW -> PracticalOutcome.DRAW
        }

    /**
     * PGN vocabulary for outcome classification: color names, the only supported variant (others are ineligible),
     * draw-reason tokens kept verbatim, and the checkmate-suffix pattern.
     */
    companion object {
        private const val WHITE = "WHITE"
        private const val BLACK = "BLACK"
        private const val STANDARD_VARIANT = "Standard"
        private val DRAW_TOKENS =
            setOf("agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient")
        private val PGN_CHECKMATE_REGEX = Regex("""#(?:\s+(?:1-0|0-1|1/2-1/2|\*))?\s*$""")
    }
}
