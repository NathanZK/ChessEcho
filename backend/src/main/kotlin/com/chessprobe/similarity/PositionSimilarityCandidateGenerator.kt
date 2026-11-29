package com.chessprobe.similarity

/**
 * Shortlists indexed [PositionDocument]s that share tokens with a query, before full scoring.
 */
interface PositionSimilarityCandidateGenerator {
    /**
     * Shortlists assuming White to move. Retained strictly for backward compatibility with external/test
     * callers; production code must never invoke this default.
     */
    fun generateCandidates(
        queryTerms: Set<String>,
        maxCandidates: Int = DEFAULT_MAX_CANDIDATES,
    ): List<PositionDocument> = generateCandidates(queryTerms, activeTurn = "w", maxCandidates = maxCandidates)

    /**
     * Returns up to [maxCandidates] documents whose side to move equals [activeTurn] (`w` or `b`) and that
     * share at least one token with [queryTerms], most relevant first; empty when nothing matches.
     */
    fun generateCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = DEFAULT_MAX_CANDIDATES,
    ): List<PositionDocument>

    /** Defaults shared by every candidate generator implementation. */
    companion object {
        /** Default shortlist size when the caller does not pass `maxCandidates`. */
        const val DEFAULT_MAX_CANDIDATES = 200
    }
}
