package com.chessprobe.benchmark.retrieval

import com.chessprobe.similarity.DynamicInvertedIndex
import com.chessprobe.similarity.PositionDocument
import java.security.MessageDigest
import java.util.UUID

/**
 * One query at one candidate budget. [reference] is R (the first 10 Depth-16 matches) and [topCandidates] the first
 * [TOP_CANDIDATES] of C_N, so a figure can be checked by hand. Latency is wall-clock and not part of the digest.
 */
data class QueryResult(
    val queryId: UUID,
    val budget: Int,
    val targetRecallAt10: Double,
    val reciprocalRank: Double,
    val averagePrecision: Double,
    val referenceSize: Int,
    val postingsVisited: Long,
    val latencyMs: Double,
    val candidatesSha256: String,
    val reference: List<UUID>,
    val topCandidates: List<UUID>,
)

/** How many leading candidates [QueryResult.topCandidates] keeps. */
const val TOP_CANDIDATES = 20

/** Means over the queries at one budget. */
data class BudgetSummary(
    val budget: Int,
    val targetRecallAt10: Double,
    val mrrAt1: Double,
    val mapAtN: Double,
    val uniqueCandidates: Int,
    val meanPostingsVisited: Double,
    val latencyMeanMs: Double,
    val latencyP95Ms: Double,
)

/** Corpus figures for one run. */
data class CorpusReport(
    val corpusSize: Int,
    val queryCount: Int,
    val zeroTokenPositions: Int,
    val zeroTokenQueries: Int,
    val shortReferenceQueries: Int,
    val indexHeapBytes: Long,
    val coldBuildMs: Double,
    val budgets: List<BudgetSummary>,
    val perQuery: List<QueryResult>,
    val reproducibilityDigest: String,
)

/** One #607 query's ranking of its own pool. */
data class MotifQueryResult(
    val queryId: String,
    val motif: String,
    val firstCorrectRank: Int?,
    val returned: Int,
)

/** Hit@k and MRR over the motif pools. */
data class MotifReport(
    val hitAt1: Double,
    val hitAt5: Double,
    val hitAt10: Double,
    val mrr: Double,
    val perQuery: List<MotifQueryResult>,
)

/**
 * The measurement: production [DynamicInvertedIndex] over depth-10 tokens is the system; an exhaustive BM25 ranking
 * over Depth-16 tokens (the same index class, asked for every position) is the reference.
 */
object RetrievalEvaluation {
    val BUDGETS = listOf(50, 80, 100, 200, 500, 1000)
    private const val WARM_UP_PASSES = 3

    fun evaluateCorpus(
        positions: List<CorpusPosition>,
        systemTerms: Map<UUID, Map<String, Double>>,
        referenceTerms: Map<UUID, Map<String, Double>>,
        queryIds: List<UUID>,
        budgets: List<Int> = BUDGETS,
    ): CorpusReport {
        val byId = positions.associateBy { it.id }
        val systemDocs = documents(positions, systemTerms)
        val buildStart = System.nanoTime()
        val index = DynamicInvertedIndex(systemDocs)
        val coldBuildMs = (System.nanoTime() - buildStart) / 1e6
        val referenceIndex = DynamicInvertedIndex(documents(positions, referenceTerms))
        val queries = queryIds.map { byId.getValue(it) }
        val references = queries.associate { it.id to referenceRanking(referenceIndex, referenceTerms, it, positions.size) }

        // Warm-up so the timed queries run on a warm JIT: every query at every budget, several times.
        repeat(WARM_UP_PASSES) {
            budgets.forEach { budget ->
                queries.forEach { index.retrieveCandidates(systemTerms.getValue(it.id).keys, it.side, budget + 1) }
            }
        }

        val unique = budgets.associateWith { mutableSetOf<UUID>() }
        val perQuery =
            budgets.flatMap { budget ->
                queries.map { query ->
                    val (hits, metrics) = index.retrieveCandidatesWithMetrics(systemTerms.getValue(query.id).keys, query.side, budget + 1)
                    val candidates = hits.map { it.positionId }.filter { it != query.id }.take(budget)
                    unique.getValue(budget) += candidates
                    val reference = references.getValue(query.id)
                    QueryResult(
                        queryId = query.id,
                        budget = budget,
                        targetRecallAt10 = RetrievalMetrics.targetRecallAt10(candidates, reference),
                        reciprocalRank = RetrievalMetrics.reciprocalRank(candidates, reference.firstOrNull()),
                        averagePrecision = RetrievalMetrics.averagePrecision(candidates, reference),
                        referenceSize = reference.take(RetrievalMetrics.REFERENCE_SIZE).size,
                        postingsVisited = metrics.postingsVisited,
                        latencyMs = metrics.traversalLatencyMs,
                        candidatesSha256 = sha256(candidates.joinToString(",")),
                        reference = reference.take(RetrievalMetrics.REFERENCE_SIZE),
                        topCandidates = candidates.take(TOP_CANDIDATES),
                    )
                }
            }
        return CorpusReport(
            corpusSize = positions.size,
            queryCount = queries.size,
            zeroTokenPositions = systemDocs.count { it.terms.isEmpty() },
            zeroTokenQueries = queries.count { systemTerms.getValue(it.id).isEmpty() },
            shortReferenceQueries = references.values.count { it.size < RetrievalMetrics.REFERENCE_SIZE },
            indexHeapBytes = index.estimatedHeapFootprintBytes(),
            coldBuildMs = coldBuildMs,
            budgets = budgets.map { summarize(it, perQuery.filter { r -> r.budget == it }, unique.getValue(it).size) },
            perQuery = perQuery,
            reproducibilityDigest =
                sha256(
                    perQuery.joinToString(
                        "\n",
                    ) { "${it.queryId}|${it.budget}|${it.targetRecallAt10}|${it.reciprocalRank}|${it.averagePrecision}" },
                ),
        )
    }

    /** The query's Depth-16 ranking, best first, query excluded, positive scores only; R is its first 10. */
    fun referenceRanking(
        positions: List<CorpusPosition>,
        referenceTerms: Map<UUID, Map<String, Double>>,
        query: CorpusPosition,
    ): List<UUID> = referenceRanking(DynamicInvertedIndex(documents(positions, referenceTerms)), referenceTerms, query, positions.size)

    private fun referenceRanking(
        index: DynamicInvertedIndex,
        referenceTerms: Map<UUID, Map<String, Double>>,
        query: CorpusPosition,
        corpusSize: Int,
    ): List<UUID> =
        index
            .retrieveCandidates(referenceTerms.getValue(query.id).keys, query.side, corpusSize)
            .map { it.positionId }
            .filter { it != query.id }

    /**
     * Each query ranks only its own pool, by production BM25 over depth-10 tokens. As in #607 the whole pool is ranked:
     * every candidate is indexed with the query's side to move, so the index's side filter drops none of them.
     * [termsByFen] is keyed by [motifSearchFen].
     */
    fun evaluateMotifs(
        pools: MotifPools,
        termsByFen: Map<String, Map<String, Double>>,
    ): MotifReport {
        val results =
            pools.queries.map { query ->
                val side = PositionDocument.parseSideToMove(query.fen)
                val docs =
                    query.candidates.map { candidate ->
                        PositionDocument(
                            positionId = UUID.nameUUIDFromBytes(candidate.puzzleId.toByteArray()),
                            fen = candidate.fen,
                            canonicalFen = PositionDocument.canonicalizeFen(candidate.fen),
                            terms = termsByFen.getValue(motifSearchFen(candidate.fen)),
                            sideToMove = side,
                        )
                    }
                val idToPuzzle = query.candidates.associateBy({ UUID.nameUUIDFromBytes(it.puzzleId.toByteArray()) }, { it.puzzleId })
                val ranked =
                    DynamicInvertedIndex(docs)
                        .retrieveCandidates(termsByFen.getValue(motifSearchFen(query.fen)).keys, side, query.candidates.size)
                        .map { idToPuzzle.getValue(it.positionId) }
                val positives = query.targetPositives.toSet()
                val first = ranked.indexOfFirst { it in positives }
                MotifQueryResult(query.queryId, query.motif, if (first < 0) null else first + 1, ranked.size) to (ranked to positives)
            }
        val rankings = results.map { it.second }

        fun mean(metric: (List<String>, Set<String>) -> Double) =
            rankings.map { (ranked, positives) -> metric(ranked, positives) }.average()
        return MotifReport(
            hitAt1 = mean { ranked, positives -> RetrievalMetrics.hitAt(ranked, positives, 1) },
            hitAt5 = mean { ranked, positives -> RetrievalMetrics.hitAt(ranked, positives, 5) },
            hitAt10 = mean { ranked, positives -> RetrievalMetrics.hitAt(ranked, positives, 10) },
            mrr = mean(RetrievalMetrics::reciprocalRankOfFirst),
            perQuery = results.map { it.first },
        )
    }

    /** The FEN a motif position is searched from: canonical, with reset move counters, as #607 and production query rows. */
    fun motifSearchFen(fen: String): String = PositionDocument.canonicalizeFen(fen) + " 0 1"

    private fun documents(
        positions: List<CorpusPosition>,
        terms: Map<UUID, Map<String, Double>>,
    ): List<PositionDocument> = positions.map { PositionDocument(it.id, "${it.fen} 0 1", it.fen, terms.getValue(it.id)) }

    private fun summarize(
        budget: Int,
        results: List<QueryResult>,
        uniqueCandidates: Int,
    ) = BudgetSummary(
        budget = budget,
        targetRecallAt10 = results.map { it.targetRecallAt10 }.average(),
        mrrAt1 = results.map { it.reciprocalRank }.average(),
        mapAtN = results.map { it.averagePrecision }.average(),
        uniqueCandidates = uniqueCandidates,
        meanPostingsVisited = results.map { it.postingsVisited.toDouble() }.average(),
        latencyMeanMs = results.map { it.latencyMs }.average(),
        latencyP95Ms = RetrievalMetrics.p95(results.map { it.latencyMs }),
    )

    fun sha256(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
}
