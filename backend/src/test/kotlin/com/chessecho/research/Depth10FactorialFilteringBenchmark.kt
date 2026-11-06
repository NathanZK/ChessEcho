package com.chessecho.research

import com.chessecho.similarity.PositionDocument
import com.chessecho.similarity.RelationalPawnTokenExtractor
import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.random.Random

/**
 * Benchmark runner evaluating Depth-10 and Depth-8 MultiPV-3 dynamic similarity across
 * a 2 x 5 factorial grid + 2 Rank-1 controls under Model A Summed Clamped aggregation,
 * according to SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-MULTIPV3 (§2, §3, §4, §7).
 */
class Depth10FactorialFilteringBenchmark(
    val corpusFile: File = File("src/test/resources/research/corpus_a.json"),
    val d16CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d16_mpv1.json"),
    val d8CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d8_mpv3.json"),
    val d10CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json"),
    val receiptFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete"),
) {
    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    val budgets = listOf(50, 80, 100, 200, 500, 1000)

    companion object {
        fun getRetainedRanks(record: Depth8CachedEngineRecord, threshold: Double?): Set<Int> {
            if (threshold == null) {
                // Unfiltered: all available ranks
                return record.principalVariations.map { it.rank }.toSet().ifEmpty { setOf(1) }
            }
            if (threshold < 0.0) {
                // Rank 1 only control
                return setOf(1)
            }
            val pv1 = record.principalVariations.firstOrNull { it.rank == 1 } ?: return setOf(1)
            val score1 = pv1.scoreCp
            val tau = when {
                threshold <= 0.3 -> 0
                threshold <= 0.7 -> 1
                else -> 2
            }
            val retained = mutableSetOf(1)
            for (pv in record.principalVariations.filter { it.rank in 2..3 }) {
                val k = pv.rank
                val scoreK = pv.scoreCp
                val retain = when {
                    // Case A: Rank 1 is winning mate
                    score1 >= 25000 -> {
                        if (scoreK >= 25000) {
                            val m1 = 30000 - score1
                            val mk = 30000 - scoreK
                            mk <= m1 + tau
                        } else {
                            false
                        }
                    }
                    // Case B: Rank 1 is NOT mate, but rank k blunders into mate
                    score1 > -25000 && score1 < 25000 && scoreK <= -25000 -> false
                    // Case C: Rank 1 is getting mated
                    score1 <= -25000 && scoreK <= -25000 -> {
                        val m1 = 30000 + score1
                        val mk = 30000 + scoreK
                        (m1 - mk) <= tau
                    }
                    // Case D: Rank 1 is getting mated, but rank k avoids mate
                    score1 <= -25000 && scoreK > -25000 -> true
                    // Case E: Positional centipawns
                    else -> {
                        val diff = score1 - scoreK
                        diff <= Math.round(threshold * 100.0)
                    }
                }
                if (retain) retained.add(k)
            }
            return retained
        }

        fun aggregateModelA(record: Depth8CachedEngineRecord, retainedRanks: Set<Int>): Map<String, Double> {
            val aggregated = mutableMapOf<String, Double>()
            for (r in retainedRanks) {
                val rankTokens = record.tokensByRank[r.toString()] ?: continue
                for ((token, freq) in rankTokens) {
                    aggregated.merge(token, freq, Double::plus)
                }
            }
            return aggregated.mapValues { (token, sumTf) ->
                if (token.startsWith("?")) 1.0 else sumTf
            }
        }
    }

    fun runBenchmark(): Depth10FactorialFilteringResults {
        // 1. Receipt verification before loading D10 cache (§3.1, §9.2)
        val generator = Depth10MultiPvCorpusGenerator(
            cacheFile = d10CacheFile,
            receiptFile = receiptFile,
        )
        generator.verifyCompletionReceipt()

        // 2. Load Corpus A and extract documents
        val corpusBuilder = CorpusBuilder()
        val rawPositions = corpusBuilder.loadCorpusFromJson(corpusFile)
        val extractor = RelationalPawnTokenExtractor()
        val corpusDocs = rawPositions.map { pos ->
            val id = DeterministicIdGenerator.generateDeterministicId(pos.canonicalFen, pos.samplePly)
            extractor.extractDocument(id, pos.canonicalFen, includeReachability = true)
        }
        val docsById = corpusDocs.associateBy { it.positionId }

        // 3. Deterministic Q250 probe queries matching Issue #722 & #723
        val probeQueries = corpusDocs.shuffled(Random(42L)).take(250)

        // 4. Ground Truth: D16 Ground Truth Cache & References
        val rawD16: Map<String, CachedEngineRecord> = mapper.readValue(d16CacheFile)
        val d16EngineCache = rawD16.values.associateBy { it.canonicalFen }
        val refEvaluator = DynamicReferenceRankingEvaluator(corpusDocs, d16EngineCache)
        val queryReferences = probeQueries.associate { it.positionId to refEvaluator.computeReferenceForQuery(it) }

        // Precompute D16 top K sets for K in {10, 25, 40}
        val d16TopKByQuery = probeQueries.associate { q ->
            val ref = queryReferences.getValue(q.positionId)
            val ranked = ref.bm25Ranked.map { it.first }
            q.positionId to mapOf(
                10 to ranked.take(10).toSet(),
                25 to ranked.take(25).toSet(),
                40 to ranked.take(40).toSet(),
            )
        }

        // 5. Load D8 and D10 caches
        val d8TypeRef = object : TypeReference<Map<String, Depth8CachedEngineRecord>>() {}
        val rawD8: Map<String, Depth8CachedEngineRecord> = mapper.readValue(d8CacheFile, d8TypeRef)
        val d8Cache = rawD8.values.associateBy { it.canonicalFen }

        val rawD10: Map<String, Depth8CachedEngineRecord> = mapper.readValue(d10CacheFile, d8TypeRef)
        val d10Cache = rawD10.values.associateBy { it.canonicalFen }

        // 6. Define 12 experimental conditions: 2 depths x 5 thresholds + 2 rank1 controls
        data class ConditionSpec(val id: String, val depth: Int, val threshold: Double?)
        val conditionsList = listOf(
            ConditionSpec("D8_UNFILTERED", 8, null),
            ConditionSpec("D8_TH_0_3", 8, 0.3),
            ConditionSpec("D8_TH_0_5", 8, 0.5),
            ConditionSpec("D8_TH_0_7", 8, 0.7),
            ConditionSpec("D8_TH_1_0", 8, 1.0),
            ConditionSpec("D10_UNFILTERED", 10, null),
            ConditionSpec("D10_TH_0_3", 10, 0.3),
            ConditionSpec("D10_TH_0_5", 10, 0.5),
            ConditionSpec("D10_TH_0_7", 10, 0.7),
            ConditionSpec("D10_TH_1_0", 10, 1.0),
            ConditionSpec("D8_RANK1_ONLY", 8, -1.0),
            ConditionSpec("D10_RANK1_ONLY", 10, -1.0),
        )

        // Maps to hold candidate rankings and index stats across conditions
        val rankingsByCondition = mutableMapOf<String, Map<UUID, List<ScoredCandidate>>>()
        val indexStatsByCondition = mutableMapOf<String, Depth10IndexStats>()
        val conditionResultsMap = mutableMapOf<String, Depth10ConditionResults>()
        val conditionIndices = mutableMapOf<String, Depth8DynamicInvertedIndex>()
        val conditionDocTokens = mutableMapOf<String, Map<UUID, Map<String, Double>>>()

        // Track baseline postings for reduction %
        var d8BaselinePostings = 0L
        var d10BaselinePostings = 0L

        // Step 6a: Build token representations and indices
        for (spec in conditionsList) {
            val cache = if (spec.depth == 8) d8Cache else d10Cache
            val docTokens = corpusDocs.associate { doc ->
                val rec = cache[doc.canonicalFen] ?: error("Missing ${spec.depth} record for ${doc.canonicalFen}")
                val ranks = getRetainedRanks(rec, spec.threshold)
                doc.positionId to aggregateModelA(rec, ranks)
            }
            val index = Depth8DynamicInvertedIndex(corpusDocs, docTokens)
            conditionIndices[spec.id] = index
            conditionDocTokens[spec.id] = docTokens

            val totalPostings = docTokens.values.sumOf { it.count { (_, v) -> v > 0.0 }.toLong() }
            val avgdl = if (corpusDocs.isNotEmpty()) docTokens.values.sumOf { it.values.sum() } / corpusDocs.size else 0.0
            val footprintMb = (totalPostings * 32.0) / (1024.0 * 1024.0)

            if (spec.id == "D8_UNFILTERED") d8BaselinePostings = totalPostings
            if (spec.id == "D10_UNFILTERED") d10BaselinePostings = totalPostings

            indexStatsByCondition[spec.id] = Depth10IndexStats(
                avgdl = Math.round(avgdl * 100.0) / 100.0,
                totalPostings = totalPostings,
                postingReductionPercent = 0.0, // updated below
                jvmHeapFootprintMb = Math.round(footprintMb * 100.0) / 100.0,
            )

            // Step 6b: Retrieve candidates for Q250 up to budget 1000
            val rankings = probeQueries.associate { q ->
                val qTerms = docTokens.getValue(q.positionId)
                val cands = index.retrieveBm25Candidates(q.canonicalFen, q.sideToMove, qTerms)
                q.positionId to cands
            }
            rankingsByCondition[spec.id] = rankings
        }

        // Update posting reduction percentages
        for (spec in conditionsList) {
            val baseline = if (spec.depth == 8) d8BaselinePostings else d10BaselinePostings
            val current = indexStatsByCondition.getValue(spec.id).totalPostings
            val reduction = if (baseline > 0) ((baseline - current).toDouble() / baseline.toDouble()) * 100.0 else 0.0
            val old = indexStatsByCondition.getValue(spec.id)
            indexStatsByCondition[spec.id] = old.copy(
                postingReductionPercent = Math.round(reduction * 100.0) / 100.0,
            )
        }

        // Step 6c: Compute retrieval metrics across budgets and conditions
        for (spec in conditionsList) {
            val condId = spec.id
            val rankings = rankingsByCondition.getValue(condId)
            val bm25Metrics = mutableMapOf<String, Depth10BudgetMetrics>()

            for (budget in budgets) {
                var sumRecall10 = 0.0
                var sumRecall25 = 0.0
                var sumRecall40 = 0.0
                var sumTop10Yield = 0.0
                var sumTop25Yield = 0.0
                var sumTop40Yield = 0.0
                var sumTop10YieldAtN = 0.0
                var sumMrrTop1 = 0.0
                var sumMrrFirstRef = 0.0
                var exhaustedCount = 0
                val uniqueCandidates = mutableSetOf<UUID>()

                for (q in probeQueries) {
                    val qId = q.positionId
                    val ref = queryReferences.getValue(qId)
                    val cands = rankings.getValue(qId)

                    val top10Ref = d16TopKByQuery.getValue(qId).getValue(10)
                    val top25Ref = d16TopKByQuery.getValue(qId).getValue(25)
                    val top40Ref = d16TopKByQuery.getValue(qId).getValue(40)
                    val c1Target = ref.bm25Ranked.firstOrNull()?.first

                    if (cands.size < budget) {
                        exhaustedCount++
                    }

                    val pool = cands.take(budget)
                    val poolIds = pool.map { it.positionId }
                    uniqueCandidates.addAll(poolIds)

                    val rec10 = poolIds.count { top10Ref.contains(it) }
                    val rec25 = poolIds.count { top25Ref.contains(it) }
                    val rec40 = poolIds.count { top40Ref.contains(it) }

                    sumRecall10 += (rec10.toDouble() / 10.0)
                    sumRecall25 += (rec25.toDouble() / 25.0)
                    sumRecall40 += (rec40.toDouble() / 40.0)

                    // Top-K reference yield (fixed denominator K)
                    val top10Cands = poolIds.take(10)
                    sumTop10Yield += (top10Cands.count { top10Ref.contains(it) }.toDouble() / 10.0)

                    val top25Cands = poolIds.take(25)
                    sumTop25Yield += (top25Cands.count { top25Ref.contains(it) }.toDouble() / 25.0)

                    val top40Cands = poolIds.take(40)
                    sumTop40Yield += (top40Cands.count { top40Ref.contains(it) }.toDouble() / 40.0)

                    // Top-10 yield @ N
                    val yieldAtN = if (poolIds.isNotEmpty()) {
                        rec10.toDouble() / poolIds.size.coerceAtMost(budget).toDouble()
                    } else {
                        0.0
                    }
                    sumTop10YieldAtN += yieldAtN

                    // MRR
                    val c1Rank = if (c1Target != null) poolIds.indexOf(c1Target) else -1
                    if (c1Rank >= 0) {
                        sumMrrTop1 += 1.0 / (c1Rank + 1).toDouble()
                    }

                    val firstRefRank = poolIds.indexOfFirst { top10Ref.contains(it) }
                    if (firstRefRank >= 0) {
                        sumMrrFirstRef += 1.0 / (firstRefRank + 1).toDouble()
                    }
                }

                val nQ = probeQueries.size.toDouble()
                bm25Metrics["N=$budget"] = Depth10BudgetMetrics(
                    recallAt10 = Math.round((sumRecall10 / nQ) * 10000.0) / 100.0,
                    recallAt25 = Math.round((sumRecall25 / nQ) * 10000.0) / 100.0,
                    recallAt40 = Math.round((sumRecall40 / nQ) * 10000.0) / 100.0,
                    top10Yield = Math.round((sumTop10Yield / nQ) * 10000.0) / 100.0,
                    top25Yield = Math.round((sumTop25Yield / nQ) * 10000.0) / 100.0,
                    top40Yield = Math.round((sumTop40Yield / nQ) * 10000.0) / 100.0,
                    top10YieldAtN = Math.round((sumTop10YieldAtN / nQ) * 10000.0) / 100.0,
                    mrrTop1 = Math.round((sumMrrTop1 / nQ) * 10000.0) / 10000.0,
                    mrrFirstRef = Math.round((sumMrrFirstRef / nQ) * 10000.0) / 10000.0,
                    exhaustionRate = Math.round((exhaustedCount.toDouble() / nQ) * 1000.0) / 10.0,
                    uniqueCandidates = uniqueCandidates.size,
                )
            }

            // Step 6d: Neighbourhood analysis at K in {10, 25, 40} (§4)
            val index = conditionIndices.getValue(condId)
            val docTokens = conditionDocTokens.getValue(condId)
            val reverseCache = ConcurrentHashMap<UUID, List<UUID>>()

            val matchingD8Id = if (spec.depth == 10) {
                when (spec.threshold) {
                    null -> "D8_UNFILTERED"
                    0.3 -> "D8_TH_0_3"
                    0.5 -> "D8_TH_0_5"
                    0.7 -> "D8_TH_0_7"
                    1.0 -> "D8_TH_1_0"
                    else -> "D8_RANK1_ONLY"
                }
            } else null
            val d8Rankings = if (matchingD8Id != null) rankingsByCondition.getValue(matchingD8Id) else null

            // Accumulators per K
            class KAccumulator {
                var sumAgreementD16 = 0.0
                var sumJaccardD16 = 0.0
                var sumJaccardD8 = 0.0
                var sumIntersectD8D10 = 0.0
                var sumRankDispD8D10 = 0.0
                var rankDispCount = 0
                var strictReciprocalHits = 0
                var relaxedReciprocalHits = 0
                var totalDirectedEdges = 0
            }

            val kAccs = mapOf(
                10 to KAccumulator(),
                25 to KAccumulator(),
                40 to KAccumulator(),
            )

            for (q in probeQueries) {
                val qId = q.positionId
                val cands = rankings.getValue(qId)
                val d8Cands = d8Rankings?.getValue(qId)

                // Cache reverse lists for all candidates up to 40
                val pool40 = cands.take(40)
                for (cand in pool40) {
                    val candId = cand.positionId
                    val candDoc = docsById.getValue(candId)
                    reverseCache.computeIfAbsent(candId) {
                        val cTerms = docTokens.getValue(candId)
                        val revCands = index.retrieveBm25Candidates(candDoc.canonicalFen, candDoc.sideToMove, cTerms)
                        revCands.take(60).map { it.positionId }
                    }
                }

                for (k in listOf(10, 25, 40)) {
                    val acc = kAccs.getValue(k)
                    val pool = cands.take(k)
                    val poolIds = pool.map { it.positionId }
                    val poolSet = poolIds.toSet()

                    val d16TopK = d16TopKByQuery.getValue(qId).getValue(k)

                    // Reference agreement & Jaccard against D16
                    val intersectD16 = poolIds.count { d16TopK.contains(it) }
                    val unionD16Size = (poolSet + d16TopK).size
                    acc.sumAgreementD16 += (intersectD16.toDouble() / k.toDouble())
                    acc.sumJaccardD16 += if (unionD16Size > 0) intersectD16.toDouble() / unionD16Size.toDouble() else 0.0

                    // Inter-system stability (D8 vs D10)
                    if (d8Cands != null) {
                        val d8Pool = d8Cands.take(k)
                        val d8PoolIds = d8Pool.map { it.positionId }
                        val d8PoolSet = d8PoolIds.toSet()

                        val common = poolSet.intersect(d8PoolSet)
                        val unionSize = (poolSet + d8PoolSet).size
                        acc.sumIntersectD8D10 += common.size.toDouble()
                        acc.sumJaccardD8 += if (unionSize > 0) common.size.toDouble() / unionSize.toDouble() else 0.0

                        if (common.isNotEmpty()) {
                            val dispSum = common.sumOf { candId ->
                                val rD10 = poolIds.indexOf(candId)
                                val rD8 = d8PoolIds.indexOf(candId)
                                Math.abs(rD10 - rD8)
                            }
                            acc.sumRankDispD8D10 += (dispSum.toDouble() / common.size.toDouble())
                            acc.rankDispCount++
                        }
                    } else {
                        // D8 conditions compared against identity
                        acc.sumJaccardD8 += 1.0
                        acc.sumIntersectD8D10 += k.toDouble()
                    }

                    // Sample reciprocal reachability diagnostic (§4.1)
                    val relaxedK = (1.5 * k).toInt()
                    for (cand in pool) {
                        acc.totalDirectedEdges++
                        val candId = cand.positionId
                        val revList = reverseCache.getValue(candId)

                        val inStrict = revList.take(k).contains(qId)
                        val inRelaxed = revList.take(relaxedK).contains(qId)

                        if (inStrict) acc.strictReciprocalHits++
                        if (inRelaxed) acc.relaxedReciprocalHits++
                    }
                }
            }

            val nQ = probeQueries.size.toDouble()
            val kNeighbourhoodMap = mutableMapOf<String, Depth10NeighbourhoodMetrics>()

            for (k in listOf(10, 25, 40)) {
                val acc = kAccs.getValue(k)
                val meanIntersect = acc.sumIntersectD8D10 / nQ
                val meanRankDisp = if (acc.rankDispCount > 0) acc.sumRankDispD8D10 / acc.rankDispCount.toDouble() else 0.0

                kNeighbourhoodMap["K=$k"] = Depth10NeighbourhoodMetrics(
                    agreementD16 = Math.round((acc.sumAgreementD16 / nQ) * 10000.0) / 10000.0,
                    jaccardD16 = Math.round((acc.sumJaccardD16 / nQ) * 10000.0) / 10000.0,
                    jaccardD8 = Math.round((acc.sumJaccardD8 / nQ) * 10000.0) / 10000.0,
                    intersectD8D10 = Math.round(meanIntersect).toInt(),
                    rankDisplacementD8D10 = Math.round(meanRankDisp * 100.0) / 100.0,
                    reciprocalMnnStrict = if (acc.totalDirectedEdges > 0) {
                        Math.round((acc.strictReciprocalHits.toDouble() / acc.totalDirectedEdges.toDouble()) * 10000.0) / 10000.0
                    } else 0.0,
                    reciprocalMnnRelaxed = if (acc.totalDirectedEdges > 0) {
                        Math.round((acc.relaxedReciprocalHits.toDouble() / acc.totalDirectedEdges.toDouble()) * 10000.0) / 10000.0
                    } else 0.0,
                )
            }

            conditionResultsMap[condId] = Depth10ConditionResults(
                bm25 = bm25Metrics,
                indexStats = indexStatsByCondition.getValue(condId),
                neighbourhoodMetrics = kNeighbourhoodMap,
            )
        }

        // Primary confirmatory comparison: D10 Unfiltered vs D8 Unfiltered at N=200 (§5.1, §5.2)
        val d10Rankings = rankingsByCondition.getValue("D10_UNFILTERED")
        val d8Rankings = rankingsByCondition.getValue("D8_UNFILTERED")

        val queryDeltas = probeQueries.associate { q ->
            val top10Ref = d16TopKByQuery.getValue(q.positionId).getValue(10)
            val d10Pool = d10Rankings.getValue(q.positionId).take(200).map { it.positionId }
            val d8Pool = d8Rankings.getValue(q.positionId).take(200).map { it.positionId }
            val recD10 = (d10Pool.count { top10Ref.contains(it) } / 10.0) * 100.0
            val recD8 = (d8Pool.count { top10Ref.contains(it) } / 10.0) * 100.0
            q.positionId to (recD10 - recD8)
        }

        val whiteDeltas = probeQueries.filter { it.sideToMove.lowercase() == "w" }
            .sortedBy { it.canonicalFen }
            .map { queryDeltas.getValue(it.positionId) }
        val blackDeltas = probeQueries.filter { it.sideToMove.lowercase() == "b" }
            .sortedBy { it.canonicalFen }
            .map { queryDeltas.getValue(it.positionId) }

        val obsMean = (whiteDeltas.sum() + blackDeltas.sum()) / 250.0

        // Permutation test: P=10,000, seed 42L, stratified by color
        val pRng = Random(42L)
        var bCount = 0
        val P = 10000
        for (p in 1..P) {
            var sum = 0.0
            for (d in whiteDeltas) {
                sum += if (pRng.nextBoolean()) d else -d
            }
            for (d in blackDeltas) {
                sum += if (pRng.nextBoolean()) d else -d
            }
            if (kotlin.math.abs(sum / 250.0) >= kotlin.math.abs(obsMean) - 1e-9) {
                bCount++
            }
        }
        val pValuePerm = (bCount + 1).toDouble() / (P + 1).toDouble()

        // Stratified paired bootstrap: B=10,000, seed 42L
        val bRng = Random(42L)
        val B = 10000
        val bootMeans = DoubleArray(B)
        for (idx in 0 until B) {
            var sum = 0.0
            repeat(139) {
                sum += whiteDeltas[bRng.nextInt(139)]
            }
            repeat(111) {
                sum += blackDeltas[bRng.nextInt(111)]
            }
            bootMeans[idx] = sum / 250.0
        }
        bootMeans.sort()
        val ciLower = bootMeans[250]
        val ciUpper = bootMeans[9750]
        val isSignificant = pValuePerm < 0.05 && ciLower > 0.0

        val results = Depth10FactorialFilteringResults(
            metadata = Depth10FactorialMetadata(
                timestamp = Instant.now().toString(),
            ),
            conditions = conditionResultsMap,
            confirmatoryInference = Depth10ConfirmatoryInference(
                primaryComparison = Depth10ConfirmatoryComparison(
                    comparison = "D10_UNFILTERED vs D8_UNFILTERED",
                    meanDeltaRecall10_N200 = Math.round(obsMean * 100.0) / 100.0,
                    permutationTwoSidedPValue = Math.round(pValuePerm * 10000.0) / 10000.0,
                    ci95Lower = Math.round(ciLower * 100.0) / 100.0,
                    ci95Upper = Math.round(ciUpper * 100.0) / 100.0,
                    statisticallySignificant = isSignificant,
                ),
            ),
        )

        return results
    }
}
