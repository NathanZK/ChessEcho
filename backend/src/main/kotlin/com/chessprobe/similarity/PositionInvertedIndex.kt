package com.chessprobe.similarity

import com.chessprobe.similarity.clustering.isPawnToken
import java.util.UUID
import kotlin.math.ln

/**
 * In-memory inverted index over structural [PositionDocument]s that shortlists candidates by summed IDF of
 * shared tokens (term weights are ignored); full BM25 scoring happens later in [PositionSimilarityScorer].
 *
 * Not thread-safe for writes: build it with [index] before sharing; concurrent queries afterwards are safe.
 */
class PositionInvertedIndex : PositionSimilarityCandidateGenerator {
    private val documents = mutableMapOf<UUID, PositionDocument>()
    private val postings = mutableMapOf<String, MutableList<UUID>>()

    /**
     * Adds [docs] to the index. A position indexed twice replaces its document but keeps duplicate
     * postings, inflating its scores, so index each position once.
     */
    fun index(docs: Collection<PositionDocument>) {
        docs.forEach { doc ->
            documents[doc.positionId] = doc
            doc.terms.keys.forEach { term ->
                postings.computeIfAbsent(term) { mutableListOf() }.add(doc.positionId)
            }
        }
    }

    /**
     * Shortlists candidates for [activeTurn]; same as [generateCandidates] with [alpha].
     */
    fun queryCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = PositionSimilarityCandidateGenerator.DEFAULT_MAX_CANDIDATES,
        alpha: Double? = null,
    ): List<PositionDocument> = generateCandidates(queryTerms, activeTurn, maxCandidates, alpha = alpha)

    /**
     * Shortlists candidates assuming White to move; kept for legacy callers. Prefer the overload that
     * takes the side to move.
     */
    fun queryCandidates(
        queryTerms: Set<String>,
        maxCandidates: Int = PositionSimilarityCandidateGenerator.DEFAULT_MAX_CANDIDATES,
    ): List<PositionDocument> = generateCandidates(queryTerms, maxCandidates)

    override fun generateCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int,
    ): List<PositionDocument> = generateCandidates(queryTerms, activeTurn, maxCandidates, alpha = null)

    /**
     * Returns up to [maxCandidates] indexed documents sharing at least one token with [queryTerms] and
     * whose side to move equals [activeTurn] (case-insensitive `w`/`b`), best first (ties by canonical FEN).
     *
     * Each shared token adds its BM25-style IDF over the whole index. With [alpha] `null` all tokens weigh
     * 1; otherwise pawn-structure tokens share a total weight of [alpha] and piece tokens share
     * `1 - alpha`, split evenly within each group. Returns an empty list for empty [queryTerms] or an
     * empty index.
     *
     * @throws IllegalArgumentException when [alpha] is not finite or outside [0.0, 1.0].
     */
    fun generateCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = PositionSimilarityCandidateGenerator.DEFAULT_MAX_CANDIDATES,
        alpha: Double? = null,
    ): List<PositionDocument> {
        if (alpha != null) {
            require(alpha.isFinite() && alpha in 0.0..1.0) { "alpha must be finite and in [0.0, 1.0]" }
        }

        val totalDocs = documents.size
        if (queryTerms.isEmpty() || totalDocs == 0) return emptyList()

        val candidateScores = accumulatePostingScores(queryTerms, totalDocs, alpha)
        if (candidateScores.isEmpty()) return emptyList()

        val normalizedActiveTurn = activeTurn.lowercase()
        return candidateScores.entries
            .asSequence()
            .mapNotNull { (id, score) -> documents[id]?.let { it to score } }
            .filter { (doc, _) -> doc.sideToMove == normalizedActiveTurn }
            .sortedWith(
                compareByDescending<Pair<PositionDocument, Double>> { it.second }
                    .thenBy { it.first.canonicalFen },
            ).take(maxCandidates)
            .map { it.first }
            .toList()
    }

    private fun accumulatePostingScores(
        queryTerms: Set<String>,
        totalDocs: Int,
        alpha: Double?,
    ): Map<UUID, Double> {
        val pawnMultiplier = computePawnMultiplier(queryTerms, alpha)
        val pieceMultiplier = computePieceMultiplier(queryTerms, alpha)
        val candidateScores = mutableMapOf<UUID, Double>()

        queryTerms.forEach { term ->
            val factor = resolveTermFactor(term, alpha, pawnMultiplier, pieceMultiplier)
            if (factor > 0.0) {
                accumulateTermPostings(term, factor, totalDocs, candidateScores)
            }
        }
        return candidateScores
    }

    private fun computePawnMultiplier(
        queryTerms: Set<String>,
        alpha: Double?,
    ): Double {
        if (alpha == null) return 1.0
        val count = queryTerms.count { isPawnToken(it) }
        return if (count > 0 && alpha > 0.0) alpha / count.toDouble() else 0.0
    }

    private fun computePieceMultiplier(
        queryTerms: Set<String>,
        alpha: Double?,
    ): Double {
        if (alpha == null) return 1.0
        val pawnCount = queryTerms.count { isPawnToken(it) }
        val pieceCount = queryTerms.size - pawnCount
        return if (pieceCount > 0 && alpha < 1.0) (1.0 - alpha) / pieceCount.toDouble() else 0.0
    }

    private fun resolveTermFactor(
        term: String,
        alpha: Double?,
        pawnMultiplier: Double,
        pieceMultiplier: Double,
    ): Double =
        when {
            alpha == null -> 1.0
            isPawnToken(term) -> pawnMultiplier
            else -> pieceMultiplier
        }

    private fun accumulateTermPostings(
        term: String,
        factor: Double,
        totalDocs: Int,
        scores: MutableMap<UUID, Double>,
    ) {
        val postingList = postings[term] ?: return
        val df = postingList.size
        val idf = ln(1.0 + ((totalDocs - df + 0.5) / (df + 0.5)))
        val weightedIdf = factor * idf
        postingList.forEach { id ->
            scores.merge(id, weightedIdf, Double::plus)
        }
    }
}
