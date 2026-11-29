package com.chessprobe.similarity

import kotlin.math.ln

/**
 * A structural candidate scored against the query.
 *
 * @property document the candidate document.
 * @property score BM25 relevance to the query terms, with central-pawn tokens weighted 3x: non-negative,
 *   unbounded, comparable only within one [PositionSimilarityScorer.score] call.
 * @property rank 1-based position in that call's result.
 */
data class RankedPositionMatch(
    val document: PositionDocument,
    val score: Double,
    val rank: Int,
)

/**
 * Stateless BM25 (k1 = 1.2, b = 0.75) scorer for structural similarity, with document statistics taken
 * from the candidate pool of each call.
 */
class PositionSimilarityScorer {
    /**
     * Ranks [candidates] against [query], best first (ties by canonical FEN), with 1-based ranks.
     *
     * Candidates with a different side to move or the same canonical FEN as [query] are dropped, and
     * duplicates by canonical FEN are collapsed to the first seen. Returns an empty list when none remain.
     * Pawn tokens on e4, c5, d4 or d5 count three times as much.
     */
    fun score(
        query: PositionDocument,
        candidates: Collection<PositionDocument>,
    ): List<RankedPositionMatch> {
        val eligibleCandidates =
            candidates
                .filter { it.sideToMove.equals(query.sideToMove, ignoreCase = true) && it.canonicalFen != query.canonicalFen }
                .distinctBy { it.canonicalFen }

        val poolSize = eligibleCandidates.size
        if (poolSize == 0) return emptyList()

        val avgDocumentLength = eligibleCandidates.sumOf { it.documentLength } / poolSize.toDouble()
        val documentFrequencies = computeDocumentFrequencies(eligibleCandidates)

        val queryTermKeys = query.terms.keys

        return eligibleCandidates
            .map { candidate ->
                val bm25 = calculateBm25(queryTermKeys, candidate, poolSize, avgDocumentLength, documentFrequencies)
                candidate to bm25
            }.sortedWith(
                compareByDescending<Pair<PositionDocument, Double>> { it.second }
                    .thenBy { it.first.canonicalFen },
            ).mapIndexed { index, (doc, score) ->
                RankedPositionMatch(
                    document = doc,
                    score = score,
                    rank = index + 1,
                )
            }
    }

    private fun isCentralPawnToken(term: String): Boolean {
        if (!term.contains("pawn", ignoreCase = true)) return false
        return term.contains("e4", ignoreCase = true) ||
            term.contains("c5", ignoreCase = true) ||
            term.contains("d4", ignoreCase = true) ||
            term.contains("d5", ignoreCase = true)
    }

    private fun computeDocumentFrequencies(candidates: List<PositionDocument>): Map<String, Int> {
        val frequencies = mutableMapOf<String, Int>()
        candidates.forEach { doc ->
            doc.terms.keys.forEach { term ->
                frequencies.merge(term, 1, Int::plus)
            }
        }
        return frequencies
    }

    private fun calculateBm25(
        queryTerms: Set<String>,
        candidate: PositionDocument,
        poolSize: Int,
        avgdl: Double,
        documentFrequencies: Map<String, Int>,
    ): Double {
        var totalScore = 0.0
        val candidateTerms = candidate.terms
        val docLength = candidate.documentLength

        val denominatorFactor =
            if (avgdl > 0.0) {
                BM25_K1 * (1.0 - BM25_B + (BM25_B * (docLength / avgdl)))
            } else {
                BM25_K1
            }

        for (term in queryTerms) {
            val tf = candidateTerms[term] ?: continue
            val df = documentFrequencies[term] ?: continue
            val idf = ln(1.0 + ((poolSize - df + 0.5) / (df + 0.5)))
            val tfWeight = (tf * (BM25_K1 + 1.0)) / (tf + denominatorFactor)
            val weight = if (isCentralPawnToken(term)) CENTRAL_PAWN_BOOST else 1.0
            totalScore += idf * tfWeight * weight
        }

        return totalScore
    }

    /** BM25 parameters (standard `k1 = 1.2`, `b = 0.75`) and the 3x weight given to central-pawn tokens. */
    companion object {
        private const val CENTRAL_PAWN_BOOST = 3.0
        private const val BM25_K1 = 1.2
        private const val BM25_B = 0.75
    }
}
