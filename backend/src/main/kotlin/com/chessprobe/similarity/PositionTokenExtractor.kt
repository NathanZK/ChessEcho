package com.chessprobe.similarity

import java.util.UUID

/**
 * Turns a position into the structural tokens used by static similarity.
 */
interface PositionTokenExtractor {
    /**
     * Returns structural tokens of [fen] mapped to their weights. [includeReachability] adds tokens for the
     * empty squares pieces could move to (used for indexed positions, not for queries). Expects a FEN that
     * has already been validated.
     */
    fun extractTerms(
        fen: String,
        includeReachability: Boolean,
    ): Map<String, Double>

    /**
     * Builds a [PositionDocument] for [positionId] from [extractTerms], with the 4-field canonical FEN.
     */
    fun extractDocument(
        positionId: UUID,
        fen: String,
        includeReachability: Boolean,
    ): PositionDocument
}
