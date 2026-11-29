package com.chessprobe.similarity

import java.util.UUID

/**
 * Why a [PositionDocument] has the terms it has; dynamic clustering uses it to decide which positions are
 * eligible and to label isolated ones.
 */
enum class PositionAnalysisOutcome {
    /** Terms were extracted and at least one token was produced. */
    EVALUATED_WITH_TOKENS,

    /** Extraction ran (or the continuation resolved) but produced no tokens; terms are empty. */
    EVALUATED_ZERO_TOKENS,

    /**
     * Continuation analysis completed but tactical resolution hit its limit, failed operationally, or has no
     * resolution status; terms are empty.
     */
    INCOMPLETE_RESOLUTION,

    /** No continuation artifact exists for the current engine configuration; terms are empty. */
    UNANALYZED,

    /** Continuation analysis has not finished yet; terms are empty. */
    PENDING,

    /** Continuation analysis failed; terms are empty. */
    FAILED,
}

/**
 * A position as a bag of weighted tokens, the unit indexed and scored by the similarity indexes.
 *
 * @property positionId id of the stored position, or a random id for an ad-hoc query document.
 * @property fen the FEN the terms were extracted from.
 * @property canonicalFen FEN reduced to its first four fields (see [canonicalizeFen]); used for
 *   de-duplication and deterministic tie-breaks.
 * @property terms token to weight (a non-negative occurrence count for the built-in extractors); empty
 *   when no tokens were produced or analysis is missing (see [analysisOutcome]).
 * @property documentLength BM25 document length; defaults to the sum of [terms] weights.
 * @property sideToMove lowercase active color from [canonicalFen], normally `w` or `b`.
 * @property analysisOutcome why [terms] are present or empty; defaults from whether [terms] is empty.
 */
data class PositionDocument(
    val positionId: UUID,
    val fen: String,
    val canonicalFen: String,
    val terms: Map<String, Double>,
    val documentLength: Double = terms.values.sum(),
    val sideToMove: String = parseSideToMove(canonicalFen),
    val analysisOutcome: PositionAnalysisOutcome =
        if (terms.isNotEmpty()) {
            PositionAnalysisOutcome.EVALUATED_WITH_TOKENS
        } else {
            PositionAnalysisOutcome.EVALUATED_ZERO_TOKENS
        },
) {
    /** FEN helpers used to key and canonicalize documents; neither validates the FEN. */
    companion object {
        /**
         * Returns the lowercased second FEN field of [fen], or `w` when the field is missing. Does not validate
         * the value.
         */
        fun parseSideToMove(fen: String): String =
            fen
                .trim()
                .split("\\s+".toRegex())
                .getOrElse(1) { "w" }
                .lowercase()

        /**
         * Returns the first four FEN fields (placement, side to move, castling, en passant) joined by single
         * spaces, dropping the move counters; a FEN with fewer than four fields is returned trimmed.
         */
        fun canonicalizeFen(fen: String): String {
            val fields = fen.trim().split("\\s+".toRegex())
            return if (fields.size >= 4) {
                "${fields[0]} ${fields[1]} ${fields[2]} ${fields[3]}"
            } else {
                fen.trim()
            }
        }
    }
}
