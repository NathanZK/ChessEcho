package com.chessprobe.similarity.clustering

import java.util.UUID

/** Sparse, cosine-comparable clustering vector for one position (structural or dynamic terms). */
data class PositionClusterVector(
    /** Position this vector represents. */
    val positionId: UUID,
    /** Canonical FEN; used as a deterministic tie-breaker when ranking neighbours. */
    val canonicalFen: String,
    /** Unweighted term frequencies as supplied by the caller. */
    val rawTerms: Map<String, Double>,
    /** Block-normalised TF-IDF weights; only positive weights are present. */
    val weightedTerms: Map<String, Double>,
    /** L2 norm of the TF-IDF pawn-structure terms before block normalisation; 0.0 for dynamic vectors. */
    val pawnSubvectorNorm: Double,
    /** L2 norm of the TF-IDF piece terms before block normalisation; dynamic vectors report 1.0 (or 0.0 if empty). */
    val pieceSubvectorNorm: Double,
    /** L2 norm of [weightedTerms]; 0.0 means the vector is empty and similar to nothing. */
    val totalNorm: Double,
)

/**
 * True when [term] belongs to the pawn-structure block of a [PositionClusterVector]: tokens starting with `P(`,
 * `p(`, `'F`, `w[`, `b[`, or the characters `I`, `F`, `l`, `S`. Every other term, including the empty string, is a
 * piece term.
 */
fun isPawnToken(term: String): Boolean {
    if (term.isEmpty()) return false
    return when (term[0]) {
        'P', 'p' -> term.startsWith("P(") || term.startsWith("p(")
        'I', 'F', 'l', 'S' -> true
        '\'' -> term.startsWith("'F")
        'w', 'b' -> term.startsWith("w[") || term.startsWith("b[")
        else -> false
    }
}
