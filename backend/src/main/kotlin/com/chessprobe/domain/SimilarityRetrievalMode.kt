package com.chessprobe.domain

/**
 * How similar positions are retrieved.
 *
 * `STRUCTURAL` ranks by board-feature overlap without the engine. `DYNAMIC` also runs Stockfish on the query
 * position and may return an empty result with a fallback reason (for example when engine capacity is exceeded).
 */
enum class SimilarityRetrievalMode {
    STRUCTURAL,
    DYNAMIC,
}
