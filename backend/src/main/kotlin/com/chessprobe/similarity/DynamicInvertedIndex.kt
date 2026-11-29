package com.chessprobe.similarity

import java.util.UUID
import kotlin.math.ln

/**
 * A dynamic-index hit for one query.
 *
 * @property positionId id of the matched position.
 * @property canonicalFen the matched position's 4-field canonical FEN.
 * @property score BM25 relevance against the query tokens: positive, unbounded, comparable only within
 *   one query.
 */
data class ScoredCandidate(
    val positionId: UUID,
    val canonicalFen: String,
    val score: Double,
)

/**
 * Cost of one [DynamicInvertedIndex] retrieval, for diagnostics.
 *
 * @property postingsVisited posting-list entries read across all query terms, before side-to-move
 *   filtering.
 * @property candidateCount candidates with a positive score, before the `maxCandidates` cut.
 * @property traversalLatencyMs wall-clock time of the retrieval, in milliseconds.
 */
data class TraversalMetrics(
    val postingsVisited: Long,
    val candidateCount: Int,
    val traversalLatencyMs: Double,
)

/**
 * Inverted index over dynamic (tactical-continuation) [PositionDocument]s that retrieves candidates by
 * BM25 score (k1 = 1.2, b = 0.75) with statistics over the whole indexed corpus.
 *
 * Indexing is not thread-safe: build it fully (via the constructor or [index]) before sharing. After that,
 * concurrent retrievals are safe. Only terms with a positive weight are posted.
 */
class DynamicInvertedIndex(
    docs: Collection<PositionDocument> = emptyList(),
) {
    private val documents = mutableMapOf<UUID, PositionDocument>()
    private val postings = mutableMapOf<String, MutableList<UUID>>()
    private val docLengths = mutableMapOf<UUID, Double>()
    private val docFrequencies = mutableMapOf<String, Int>()
    private var totalDocs: Int = 0
    private var avgDocLen: Double = 0.0

    /** Number of distinct positions indexed. */
    val size: Int
        get() = documents.size

    /**
     * Metrics of the most recent retrieval on any thread, or `null` before the first one; last writer wins
     * under concurrency.
     */
    @Volatile
    var lastTraversalMetrics: TraversalMetrics? = null
        private set

    init {
        if (docs.isNotEmpty()) {
            index(docs)
        }
    }

    /**
     * Adds [docs] and recomputes corpus statistics. Re-indexing a position already present replaces its
     * document but double-counts its postings, so index each position once.
     */
    fun index(docs: Collection<PositionDocument>) {
        docs.forEach { doc ->
            documents[doc.positionId] = doc
            val docLen = doc.terms.values.sum()
            docLengths[doc.positionId] = docLen
            doc.terms.filterValues { it > 0.0 }.keys.forEach { term ->
                postings.computeIfAbsent(term) { mutableListOf() }.add(doc.positionId)
                docFrequencies.merge(term, 1, Int::plus)
            }
        }
        totalDocs = documents.size
        avgDocLen = if (totalDocs > 0) docLengths.values.sum() / totalDocs else 0.0
    }

    /**
     * Returns the top [maxCandidates] positions whose side to move matches [activeTurn] and that share at
     * least one positive-weight token with [queryTerms], best score first (ties by canonical FEN, then id).
     *
     * [activeTurn] accepts `w`/`b` or `white`/`black` (case-insensitive); any other value yields an empty
     * list. Updates [lastTraversalMetrics].
     *
     * @throws IllegalArgumentException when [maxCandidates] is not positive.
     */
    fun retrieveCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = 100,
    ): List<ScoredCandidate> = retrieveCandidatesWithMetrics(queryTerms, activeTurn, maxCandidates).first

    /**
     * Same as [retrieveCandidates], also returning the [TraversalMetrics] of this call.
     */
    fun retrieveCandidatesWithMetrics(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = 100,
    ): Pair<List<ScoredCandidate>, TraversalMetrics> {
        require(maxCandidates > 0) { "maxCandidates must be positive, but was: $maxCandidates" }

        val startNs = System.nanoTime()
        val validTurn = normalizeActiveTurn(activeTurn)

        if (queryTerms.isEmpty() || totalDocs == 0 || validTurn == null) {
            val emptyMetrics = buildMetrics(startNs, postingsVisited = 0L, candidateCount = 0)
            lastTraversalMetrics = emptyMetrics
            return Pair(emptyList(), emptyMetrics)
        }

        val (candidateIds, postingsVisited) = collectCandidates(queryTerms, validTurn)
        val scoredCandidates = scoreAndSortCandidates(candidateIds, queryTerms)
        val result = scoredCandidates.take(maxCandidates)

        val metrics = buildMetrics(startNs, postingsVisited, scoredCandidates.size)
        lastTraversalMetrics = metrics
        return Pair(result, metrics)
    }

    private fun normalizeActiveTurn(activeTurn: String): String? =
        when (activeTurn.trim().lowercase()) {
            "w", "white" -> "w"
            "b", "black" -> "b"
            else -> null
        }

    private fun collectCandidates(
        queryTerms: Set<String>,
        validTurn: String,
    ): Pair<Set<UUID>, Long> {
        var visited = 0L
        val candidateIds = mutableSetOf<UUID>()
        for (term in queryTerms) {
            val postingList = postings[term] ?: continue
            visited += postingList.size
            for (id in postingList) {
                val doc = documents[id] ?: continue
                if (doc.sideToMove == validTurn) {
                    candidateIds.add(id)
                }
            }
        }
        return Pair(candidateIds, visited)
    }

    private fun scoreAndSortCandidates(
        candidateIds: Set<UUID>,
        queryTerms: Set<String>,
    ): List<ScoredCandidate> {
        if (candidateIds.isEmpty() || avgDocLen == 0.0 || totalDocs == 0) return emptyList()

        val candidates = ArrayList<ScoredCandidate>(candidateIds.size)
        val sortedQueryTerms = queryTerms.sorted()
        val idfArray = computeIdfArray(sortedQueryTerms)

        for (id in candidateIds) {
            val doc = documents[id] ?: continue
            val score = scoreDocument(doc, sortedQueryTerms, idfArray)
            if (score > 0.0) {
                candidates.add(ScoredCandidate(id, doc.canonicalFen, score))
            }
        }

        candidates.sortWith(CANDIDATE_COMPARATOR)
        return candidates
    }

    private fun computeIdfArray(sortedQueryTerms: List<String>): DoubleArray {
        val idfArray = DoubleArray(sortedQueryTerms.size)
        for (i in sortedQueryTerms.indices) {
            val df = docFrequencies[sortedQueryTerms[i]] ?: 0
            idfArray[i] = ln(1.0 + (totalDocs - df + 0.5) / (df + 0.5))
        }
        return idfArray
    }

    private fun scoreDocument(
        doc: PositionDocument,
        sortedQueryTerms: List<String>,
        idfArray: DoubleArray,
    ): Double {
        val docLen = docLengths[doc.positionId] ?: doc.terms.values.sum()
        val normalization = K1 * (1.0 - B + B * docLen / avgDocLen)
        var score = 0.0
        for (i in sortedQueryTerms.indices) {
            val tf = doc.terms[sortedQueryTerms[i]] ?: continue
            if (tf <= 0.0) continue
            score += idfArray[i] * (tf * (K1 + 1.0)) / (tf + normalization)
        }
        return score
    }

    private fun buildMetrics(
        startNs: Long,
        postingsVisited: Long,
        candidateCount: Int,
    ): TraversalMetrics =
        TraversalMetrics(
            postingsVisited = postingsVisited,
            candidateCount = candidateCount,
            traversalLatencyMs = (System.nanoTime() - startNs) / 1_000_000.0,
        )

    /**
     * Rough heap size of the index in bytes, from fixed per-document and per-posting estimates rather than
     * measurement; used for cache diagnostics.
     */
    fun estimatedHeapFootprintBytes(): Long {
        val docCount = documents.size.toLong()
        val totalPostings = postings.values.sumOf { it.size.toLong() }
        return docCount * 630L + totalPostings * 32L + 1024L
    }

    /**
     * BM25 parameters (standard `k1 = 1.2`, `b = 0.75`) and the deterministic ranking order: score descending, then
     * canonical FEN, then position id.
     */
    companion object {
        private const val K1 = 1.2
        private const val B = 0.75

        private val CANDIDATE_COMPARATOR =
            Comparator<ScoredCandidate> { a, b ->
                val scoreCmp = b.score.compareTo(a.score)
                if (scoreCmp != 0) return@Comparator scoreCmp
                val fenCmp = a.canonicalFen.compareTo(b.canonicalFen)
                if (fenCmp != 0) return@Comparator fenCmp
                a.positionId.compareTo(b.positionId)
            }
    }
}
