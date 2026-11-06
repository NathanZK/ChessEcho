package com.chessecho.research

import com.chessecho.similarity.DynamicTacticalScorer
import com.chessecho.similarity.PositionDocument
import com.chessecho.similarity.RelationalPawnTokenExtractor
import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import nl.cwts.networkanalysis.LeidenAlgorithm
import nl.cwts.networkanalysis.Network
import nl.cwts.util.LargeDoubleArray
import nl.cwts.util.LargeIntArray
import java.io.File
import java.io.FileOutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.Instant
import java.util.Random
import java.util.UUID
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.sqrt

enum class EdgeOrigin {
    MUTUAL_TOP_K,
    TOP_1_RESCUE,
}

data class ResearchGraphEdge(
    val u: Int,
    val v: Int,
    val weight: Double,
    val origin: EdgeOrigin,
)

data class GraphValidationMetadata(
    val specId: String = "SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-GRAPH-VALIDATION",
    val revision: String = "1.3",
    val corpusSize: Int = 10000,
    val whiteCount: Int = 5025,
    val blackCount: Int = 4975,
    val candidateBudgetN: Int = 200,
    val executionTimestamp: String,
    val jvmVersion: String,
)

data class RandomBaselinesMetadata(
    val unfiltered: Double,
    val th07: Double,
    val th05: Double,
    val sampleSize: Int = 10000,
    val seed: Long = 42L,
)

data class DimensionATopology(
    val nodeCount: Int = 10000,
    val edgeCount: Int,
    val edgeCountWhite: Int,
    val edgeCountBlack: Int,
    val isolateCount: Int,
    val isolateRate: Double,
    val degreeMedian: Double,
    val degreeP90: Double,
    val degreeP99: Double,
    val degreeMax: Int,
    val unthresholdedDegreeMedian: Double,
    val unthresholdedDegreeP90: Double,
    val unthresholdedDegreeP99: Double,
    val unthresholdedDegreeMax: Int,
    val unthresholdedIsolateRate: Double,
    val numComponents: Int,
    val gccWhite: Double,
    val gccBlack: Double,
    val gccMax: Double,
    val edgeWeightMean: Double,
    val edgeWeightMedian: Double,
    val edgeWeightP10: Double,
    val edgeWeightP90: Double,
    val constructionTimeMs: Long,
    val peakHeapDeltaMb: Double,
)

data class DimensionBNeighbourhood(
    val reciprocalMnnRateGlobal: Double,
    val strictEdgesCount: Int,
    val rescueEdgesCount: Int,
    val strictRatio: Double,
    val rescueRatio: Double,
    val refNeighbourAgreementQ250: Double,
    val jaccardOverlapVsUnfiltered: Double,
    val jaccardOverlapVsTh07: Double,
    val jaccardOverlapVsTh05: Double,
)

data class DimensionCClustering(
    val communityCount: Int,
    val communityCountWhite: Int,
    val communityCountBlack: Int,
    val sizeMedian: Double,
    val sizeMean: Double,
    val sizeP10: Double,
    val sizeP90: Double,
    val singletonCount: Int,
    val singletonRate: Double,
    val smallCommunityCount: Int,
    val smallCommunityRate: Double,
    val reichardtBornholdtModularity: Double,
    val newmanGirvanModularity: Double,
    val nmiSeed42Vs43Common: Double,
    val nmiSeed42Vs44Common: Double,
    val nmiMinCommon: Double,
    val viSeed42Vs43Common: Double,
    val viSeed42Vs44Common: Double,
    val nmiSeed42Vs43Full: Double,
    val nmiSeed42Vs44Full: Double,
    val nmiMinFull: Double,
    val viSeed42Vs43Full: Double,
    val viSeed42Vs44Full: Double,
    val isolateOverlapJaccardMin: Double,
    val crossConfigNmiCommonVsUnfiltered: Double,
    val crossConfigViCommonVsUnfiltered: Double,
    val crossConfigNmiFullVsUnfiltered: Double,
    val crossConfigViFullVsUnfiltered: Double,
    val crossConfigIsolateJaccardVsUnfiltered: Double,
    val crossConfigConnectedToIsolatedVsUnfiltered: Int,
    val crossConfigIsolatedToConnectedVsUnfiltered: Int,
)

data class DimensionDSemantics(
    val intraClusterDynamicSimMean: Double,
    val interClusterCentroidSimilarityMean: Double,
    val interClusterCentroidDistanceMean: Double,
    val intraOverRandomRatio: Double,
)

data class ConfigurationResult(
    val configurationId: String,
    val representation: String,
    val thresholdPawns: Double?,
    val k: Int,
    val floorThreshold: Double = 0.40,
    val top1Threshold: Double = 0.65,
    val dimensionA_topology: DimensionATopology,
    val dimensionB_neighbourhood: DimensionBNeighbourhood,
    val dimensionC_clustering: DimensionCClustering,
    val dimensionD_semantics: DimensionDSemantics,
    val isViable: Boolean,
    val isStable: Boolean,
    val violatedGates: List<String>,
)

data class ResolutionSweepEntry(
    val configurationId: String,
    val rbResolution: Double,
    val seed: Long = 42L,
    val communityCount: Int,
    val singletonRate: Double,
    val reichardtBornholdtModularity: Double,
)

data class Depth10GraphValidationResults(
    val metadata: GraphValidationMetadata,
    val randomBaselines: RandomBaselinesMetadata,
    val configurations: List<ConfigurationResult>,
    val resolutionSweep: List<ResolutionSweepEntry>,
)

data class CompletionReceipt(
    val targetFile: String = "depth10_graph_validation_results.json",
    val sha256: String,
    val recordCount: Int = 9,
    val matrix: String = "3x3",
    val generatedAt: String,
    val status: String,
)

data class SampledCommunityMotif(
    val communityId: Int,
    val size: Int,
    val category: String, // "LARGEST", "MEDIAN", "SMALL"
    val coreFens: List<String>,
    val boundaryFens: List<String>,
)

data class DimensionATopologyUnthresh(
    val median: Double,
    val p90: Double,
    val p99: Double,
    val maxDegree: Int,
    val isolateRate: Double,
)

data class IntermediateGraph(
    val configId: String,
    val repName: String,
    val k: Int,
    val edges: List<ResearchGraphEdge>,
    val edgesWhite: List<ResearchGraphEdge>,
    val edgesBlack: List<ResearchGraphEdge>,
    val neighbours: Array<IntArray>,
    val topKMap: Array<Set<Int>>,
    val top1Map: IntArray,
    val unthresholdedDegreeStats: DimensionATopologyUnthresh,
    val constructionTimeMs: Long,
    val peakHeapMb: Double,
)

data class LeidenSeedPartition(
    val assignments: Array<Int?>, // 10,000 array, null for isolate
    val qualityW: Double,
    val qualityB: Double,
    val communitiesW: Int,
    val communitiesB: Int,
)

class Depth10GraphValidationExperiment(
    val corpusFile: File = File("src/test/resources/research/corpus_a.json"),
    val d16CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d16_mpv1.json"),
    val d10CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json"),
    val receiptFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete"),
    val resultsOutputFile: File = File("src/test/resources/research/depth10_graph_validation_results.json"),
    val resultsReceiptFile: File = File("src/test/resources/research/depth10_graph_validation_results.json.complete"),
) {
    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    companion object {
        const val EXPECTED_CORPUS_A_SHA256 = "56e3fe2135ae4cd14c57b469499b67c3beb956044d9de341a9477b5aebc6ef60"
        const val EXPECTED_D16_CACHE_SHA256 = "142aa3e56629843241484f4e8167c4f9f70af146d0630c07df9930e439c5ae36"
        const val EXPECTED_D10_CACHE_SHA256 = "371f3c127657b81ae8b61dc986593070744238eeba5612affeb2eb7d7122a0d3"

        fun computeSha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(8192)
                var read: Int
                while (input.read(buffer).also { read = it } != -1) {
                    digest.update(buffer, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        fun computePercentile(sorted: List<Double>, p: Double): Double {
            if (sorted.isEmpty()) return 0.0
            if (sorted.size == 1) return sorted[0]
            val rank = (p / 100.0) * (sorted.size - 1)
            val low = floor(rank).toInt()
            val high = ceil(rank).toInt()
            val weight = rank - low
            return sorted[low] * (1.0 - weight) + sorted[high] * weight
        }

        fun computeIntPercentile(sorted: List<Int>, p: Double): Double {
            if (sorted.isEmpty()) return 0.0
            if (sorted.size == 1) return sorted[0].toDouble()
            val rank = (p / 100.0) * (sorted.size - 1)
            val low = floor(rank).toInt()
            val high = ceil(rank).toInt()
            val weight = rank - low
            return sorted[low].toDouble() * (1.0 - weight) + sorted[high].toDouble() * weight
        }
    }

    fun verifyInputIntegrity() {
        require(corpusFile.exists() && corpusFile.length() > 0) { "corpus_a.json is missing or empty" }
        require(d16CacheFile.exists() && d16CacheFile.length() > 0) { "engine_evaluation_cache_d16_mpv1.json is missing or empty" }
        require(d10CacheFile.exists() && d10CacheFile.length() > 0) { "engine_evaluation_cache_d10_mpv3.json is missing or empty" }
        require(receiptFile.exists() && receiptFile.length() > 0) { "engine_evaluation_cache_d10_mpv3.json.complete is missing or empty" }

        val corpusSha = computeSha256(corpusFile)
        check(corpusSha == EXPECTED_CORPUS_A_SHA256) {
            "Corpus A SHA-256 mismatch. Expected $EXPECTED_CORPUS_A_SHA256 but got $corpusSha"
        }

        val d16Sha = computeSha256(d16CacheFile)
        check(d16Sha == EXPECTED_D16_CACHE_SHA256) {
            "D16 ground truth cache SHA-256 mismatch. Expected $EXPECTED_D16_CACHE_SHA256 but got $d16Sha"
        }

        val d10Sha = computeSha256(d10CacheFile)
        check(d10Sha == EXPECTED_D10_CACHE_SHA256) {
            "D10 MPV3 cache SHA-256 mismatch. Expected $EXPECTED_D10_CACHE_SHA256 but got $d10Sha"
        }

        // Receipt verification
        val receiptMap: Map<String, Any> = mapper.readValue(receiptFile)
        val receiptStatus = receiptMap["status"]?.toString()
        val receiptSha = receiptMap["sha256"]?.toString()
        val receiptCount = (receiptMap["recordCount"] as? Number)?.toInt()

        check(receiptStatus == "COMPLETE") { "D10 receipt status is not COMPLETE: $receiptStatus" }
        check(receiptSha == EXPECTED_D10_CACHE_SHA256) { "D10 receipt SHA mismatch: $receiptSha" }
        check(receiptCount == 10000) { "D10 receipt record count is not 10000: $receiptCount" }
    }

    fun purgeStaleOutputs() {
        resultsOutputFile.delete()
        resultsReceiptFile.delete()
        File(resultsOutputFile.path + ".tmp").delete()
        File(resultsReceiptFile.path + ".tmp").delete()
    }

    private data class CorpusPosition(
        val index: Int,
        val positionId: UUID,
        val canonicalFen: String,
        val sideToMove: String, // "w" or "b"
    )

    private data class CandidateScored(
        val index: Int,
        val canonicalFen: String,
        val positionId: UUID,
        val score: Double,
    )

    private class RepresentationData(
        val repName: String,
        val thresholdPawns: Double?,
        val tokenMaps: Array<Map<String, Double>>,
        val docLengths: DoubleArray,
        val avgDocLen: Double,
        val docFreqs: Map<String, Int>,
        val idfMap: Map<String, Double>,
        val unitVectors: Array<Map<String, Double>>,
        val vectorNorms: DoubleArray,
        val top200Candidates: Array<IntArray>,
        val top200Sims: Array<DoubleArray>,
    )

    fun runExperiment(): Depth10GraphValidationResults {
        verifyInputIntegrity()
        purgeStaleOutputs()

        val startTime = System.currentTimeMillis()
        val runtime = Runtime.getRuntime()
        runtime.gc()
        val initialHeap = runtime.totalMemory() - runtime.freeMemory()

        // 1. Load Corpus A
        val corpusBuilder = CorpusBuilder()
        val rawPositions = corpusBuilder.loadCorpusFromJson(corpusFile)
        check(rawPositions.size == 10000) { "Corpus A size is ${rawPositions.size}, expected 10,000" }

        val positions = rawPositions.mapIndexed { idx, pos ->
            val id = DeterministicIdGenerator.generateDeterministicId(pos.canonicalFen, pos.samplePly)
            val turn = pos.canonicalFen.split(" ").getOrNull(1)?.lowercase() ?: "w"
            CorpusPosition(
                index = idx,
                positionId = id,
                canonicalFen = pos.canonicalFen,
                sideToMove = turn,
            )
        }
        this.positions = positions

        val whiteIndices = positions.filter { it.sideToMove == "w" }.map { it.index }.toIntArray()
        val blackIndices = positions.filter { it.sideToMove == "b" }.map { it.index }.toIntArray()
        check(whiteIndices.size == 5025) { "Expected 5,025 White positions, got ${whiteIndices.size}" }
        check(blackIndices.size == 4975) { "Expected 4,975 Black positions, got ${blackIndices.size}" }

        // 2. Load D10 Cache
        val d8TypeRef = object : TypeReference<Map<String, Depth8CachedEngineRecord>>() {}
        val rawD10: Map<String, Depth8CachedEngineRecord> = mapper.readValue(d10CacheFile, d8TypeRef)
        val d10RecordsByFen = rawD10.values.associateBy { it.canonicalFen }
        check(d10RecordsByFen.size == 10000) { "D10 cache has ${d10RecordsByFen.size} distinct FENs, expected 10,000" }

        // 3. Build representations: UNFILTERED, TH_0_7, TH_0_5
        val repConfigs = listOf(
            Triple("UNFILTERED", null as Double?, "UNFILTERED"),
            Triple("TH_0_7", 0.7, "TH_0_7"),
            Triple("TH_0_5", 0.5, "TH_0_5"),
        )

        val repDataMap = mutableMapOf<String, RepresentationData>()

        for ((repName, threshold, _) in repConfigs) {
            val tokenMaps = Array<Map<String, Double>>(10000) { emptyMap() }
            val docLengths = DoubleArray(10000)
            val docFreqs = mutableMapOf<String, Int>()

            for (pos in positions) {
                val record = d10RecordsByFen.getValue(pos.canonicalFen)
                val retainedRanks = Depth10FactorialFilteringBenchmark.getRetainedRanks(record, threshold)
                val aggregated = Depth10FactorialFilteringBenchmark.aggregateModelA(record, retainedRanks)
                tokenMaps[pos.index] = aggregated
                val len = aggregated.values.sum()
                docLengths[pos.index] = len
                aggregated.filterValues { it > 0.0 }.keys.forEach { term ->
                    docFreqs.merge(term, 1, Int::plus)
                }
            }

            val totalDocs = 10000
            val avgDocLen = docLengths.sum() / totalDocs

            // Robertson–Spärck Jones IDF with +0.5 smoothing
            val idfMap = docFreqs.mapValues { (_, df) ->
                max(0.0, ln(1.0 + (totalDocs - df + 0.5) / (df + 0.5)))
            }

            // $L_2$-normalized sparse TF-IDF vectors
            val unitVectors = Array<Map<String, Double>>(10000) { emptyMap() }
            val vectorNorms = DoubleArray(10000)

            for (pos in positions) {
                val tMap = tokenMaps[pos.index]
                var sumSq = 0.0
                val weighted = mutableMapOf<String, Double>()
                for ((term, tf) in tMap) {
                    val idf = idfMap[term] ?: 0.0
                    if (idf > 0.0 && tf > 0.0) {
                        val w = tf * idf
                        weighted[term] = w
                        sumSq += w * w
                    }
                }
                val norm = sqrt(sumSq)
                vectorNorms[pos.index] = norm
                if (norm > 0.0) {
                    unitVectors[pos.index] = weighted.mapValues { it.value / norm }
                } else {
                    unitVectors[pos.index] = emptyMap()
                }
            }

            // Inverted index postings by active turn
            val whitePostings = mutableMapOf<String, MutableList<Int>>()
            val blackPostings = mutableMapOf<String, MutableList<Int>>()

            for (idx in whiteIndices) {
                for (term in tokenMaps[idx].keys) {
                    whitePostings.getOrPut(term) { mutableListOf() }.add(idx)
                }
            }
            for (idx in blackIndices) {
                for (term in tokenMaps[idx].keys) {
                    blackPostings.getOrPut(term) { mutableListOf() }.add(idx)
                }
            }

            // Stage 1 & Stage 2: Candidate retrieval and Cosine Reranking
            val top200Candidates = Array(10000) { IntArray(0) }
            val top200Sims = Array(10000) { DoubleArray(0) }

            for (u in positions) {
                val uIdx = u.index
                val uTokens = tokenMaps[uIdx]
                val qTerms = uTokens.filterValues { it > 0.0 }.keys
                val postings = if (u.sideToMove == "w") whitePostings else blackPostings

                if (qTerms.isEmpty()) {
                    continue
                }

                // Gather candidates sharing at least one term
                val candidateSet = mutableSetOf<Int>()
                for (t in qTerms) {
                    val post = postings[t] ?: continue
                    candidateSet.addAll(post)
                }
                candidateSet.remove(uIdx)

                val scoredList = ArrayList<CandidateScored>(candidateSet.size)
                for (candIdx in candidateSet) {
                    val candPos = positions[candIdx]
                    if (candPos.canonicalFen == u.canonicalFen) continue

                    val bm25 = DynamicTacticalScorer.bm25Score(
                        queryTerms = qTerms,
                        documentTerms = tokenMaps[candIdx],
                        documentFrequencies = docFreqs,
                        documentCount = totalDocs,
                        documentLength = docLengths[candIdx],
                        averageDocumentLength = avgDocLen,
                    )

                    if (bm25 > 0.0) {
                        scoredList.add(CandidateScored(candIdx, candPos.canonicalFen, candPos.positionId, bm25))
                    }
                }

                // Sort BM25 candidates: score desc, canonicalFen asc, positionId asc
                scoredList.sortWith(
                    compareByDescending<CandidateScored> { it.score }
                        .thenBy { it.canonicalFen }
                        .thenBy { it.positionId }
                )

                val retrieved = scoredList.take(200)

                // Stage 2: Dynamic Cosine Reranking
                val uVec = unitVectors[uIdx]
                val reranked = retrieved.map { cand ->
                    val vVec = unitVectors[cand.index]
                    var dot = 0.0
                    val (small, large) = if (uVec.size <= vVec.size) uVec to vVec else vVec to uVec
                    for ((k, v) in small) {
                        val other = large[k]
                        if (other != null) {
                            dot += v * other
                        }
                    }
                    val sim = dot.coerceIn(0.0, 1.0)
                    CandidateScored(cand.index, cand.canonicalFen, cand.positionId, sim)
                }.sortedWith(
                    compareByDescending<CandidateScored> { it.score }
                        .thenBy { it.canonicalFen }
                        .thenBy { it.positionId }
                )

                top200Candidates[uIdx] = reranked.map { it.index }.toIntArray()
                top200Sims[uIdx] = reranked.map { it.score }.toDoubleArray()
            }

            repDataMap[repName] = RepresentationData(
                repName = repName,
                thresholdPawns = threshold,
                tokenMaps = tokenMaps,
                docLengths = docLengths,
                avgDocLen = avgDocLen,
                docFreqs = docFreqs,
                idfMap = idfMap,
                unitVectors = unitVectors,
                vectorNorms = vectorNorms,
                top200Candidates = top200Candidates,
                top200Sims = top200Sims,
            )
        }

        // 4. Representation-specific Random Baselines (10,000 turn-matched pairs, seed 42L)
        fun computeRandomBaseline(unitVectors: Array<Map<String, Double>>): Double {
            val random = Random(42L)
            var sumSim = 0.0
            val numPairs = 10000
            for (i in 0 until numPairs) {
                val isWhite = random.nextBoolean()
                val pool = if (isWhite) whiteIndices else blackIndices
                val idx1 = pool[random.nextInt(pool.size)]
                var idx2 = pool[random.nextInt(pool.size)]
                while (idx2 == idx1) {
                    idx2 = pool[random.nextInt(pool.size)]
                }
                val uVec = unitVectors[idx1]
                val vVec = unitVectors[idx2]
                var dot = 0.0
                val (small, large) = if (uVec.size <= vVec.size) uVec to vVec else vVec to uVec
                for ((k, v) in small) {
                    val other = large[k]
                    if (other != null) {
                        dot += v * other
                    }
                }
                sumSim += dot.coerceIn(0.0, 1.0)
            }
            return sumSim / numPairs
        }
        this.repDataMap = repDataMap

        val randomBaselines = RandomBaselinesMetadata(
            unfiltered = computeRandomBaseline(repDataMap.getValue("UNFILTERED").unitVectors),
            th07 = computeRandomBaseline(repDataMap.getValue("TH_0_7").unitVectors),
            th05 = computeRandomBaseline(repDataMap.getValue("TH_0_5").unitVectors),
            sampleSize = 10000,
            seed = 42L,
        )

        // 5. Precompute D16 ground truth top-K for Q250
        val probeQueryIndices = positions.shuffled(Random(42L)).take(250).map { it.index }
        val rawD16: Map<String, CachedEngineRecord> = mapper.readValue(d16CacheFile)
        val d16RecordsByFen = rawD16.values.associateBy { it.canonicalFen }

        // Extractor for PositionDocuments needed by DynamicReferenceRankingEvaluator
        val extractor = RelationalPawnTokenExtractor()
        val corpusDocs = positions.map { pos ->
            extractor.extractDocument(pos.positionId, pos.canonicalFen, includeReachability = true)
        }
        val refEvaluator = DynamicReferenceRankingEvaluator(corpusDocs, d16RecordsByFen)
        val d16TopKByQueryIdx = probeQueryIndices.associateWith { qIdx ->
            val ref = refEvaluator.computeReferenceForQuery(corpusDocs[qIdx])
            val rankedUuids = ref.bm25Ranked.map { it.first }
            mapOf(
                10 to rankedUuids.take(10).toSet(),
                25 to rankedUuids.take(25).toSet(),
                40 to rankedUuids.take(40).toSet(),
            )
        }

        val graphMap = mutableMapOf<String, IntermediateGraph>()

        // 6. Build the 9 graph configurations
        val kValues = listOf(10, 25, 40)
        for ((repName, threshold, _) in repConfigs) {
            val repData = repDataMap.getValue(repName)
            val cands = repData.top200Candidates
            val sims = repData.top200Sims

            // Precompute TopK and Top1 for each node
            for (k in kValues) {
                val gStartTime = System.currentTimeMillis()
                val configId = when (repName) {
                    "UNFILTERED" -> "G_D10_UNF_K$k"
                    "TH_0_7" -> "G_D10_TH07_K$k"
                    "TH_0_5" -> "G_D10_TH05_K$k"
                    else -> error("Unknown repName $repName")
                }

                val topKMap = Array(10000) { uIdx ->
                    val candArr = cands[uIdx]
                    val count = minOf(k, candArr.size)
                    IntArray(count) { candArr[it] }.toSet()
                }

                val top1Map = IntArray(10000) { uIdx ->
                    val candArr = cands[uIdx]
                    if (candArr.isNotEmpty()) candArr[0] else -1
                }

                // 6.1 Unthresholded Degree Diagnostics (theta_floor = 0.00, Top-1 rescue strictly disabled)
                val unthreshDegrees = IntArray(10000)
                for (uIdx in 0 until 10000) {
                    val uTopK = topKMap[uIdx]
                    for (vIdx in uTopK) {
                        if (uIdx < vIdx && topKMap[vIdx].contains(uIdx)) {
                            unthreshDegrees[uIdx]++
                            unthreshDegrees[vIdx]++
                        }
                    }
                }
                val sortedUnthreshDeg = unthreshDegrees.sorted()
                val unthreshIsolates = unthreshDegrees.count { it == 0 }
                val unthreshStats = DimensionATopologyUnthresh(
                    median = computeIntPercentile(sortedUnthreshDeg, 50.0),
                    p90 = computeIntPercentile(sortedUnthreshDeg, 90.0),
                    p99 = computeIntPercentile(sortedUnthreshDeg, 99.0),
                    maxDegree = sortedUnthreshDeg.last(),
                    isolateRate = unthreshIsolates.toDouble() / 10000.0,
                )

                // 6.2 Thresholded Graph Construction (theta_floor = 0.40, theta_top1 = 0.65)
                val edgeSet = mutableMapOf<Pair<Int, Int>, ResearchGraphEdge>()

                // Condition A: Mutual Top-K
                for (uIdx in 0 until 10000) {
                    val candArr = cands[uIdx]
                    val simArr = sims[uIdx]
                    val count = minOf(k, candArr.size)
                    for (i in 0 until count) {
                        val vIdx = candArr[i]
                        val sim = simArr[i]
                        if (uIdx < vIdx && sim >= 0.40 && topKMap[vIdx].contains(uIdx)) {
                            edgeSet[Pair(uIdx, vIdx)] = ResearchGraphEdge(uIdx, vIdx, sim, EdgeOrigin.MUTUAL_TOP_K)
                        }
                    }
                }

                // Condition B: Top-1 Rescue
                for (uIdx in 0 until 10000) {
                    val vIdx = top1Map[uIdx]
                    if (vIdx >= 0) {
                        val sim = sims[uIdx][0]
                        if (sim >= 0.65) {
                            val pair = if (uIdx < vIdx) Pair(uIdx, vIdx) else Pair(vIdx, uIdx)
                            if (!edgeSet.containsKey(pair)) {
                                edgeSet[pair] = ResearchGraphEdge(pair.first, pair.second, sim, EdgeOrigin.TOP_1_RESCUE)
                            }
                        }
                    }
                }

                val allEdges = edgeSet.values.toList()
                val edgesW = allEdges.filter { positions[it.u].sideToMove == "w" }
                val edgesB = allEdges.filter { positions[it.u].sideToMove == "b" }

                // Adjacency neighbours
                val adjList = Array(10000) { mutableListOf<Int>() }
                for (e in allEdges) {
                    adjList[e.u].add(e.v)
                    adjList[e.v].add(e.u)
                }
                val neighbours = Array(10000) { idx -> adjList[idx].toIntArray() }

                val gElapsed = System.currentTimeMillis() - gStartTime
                val currentHeap = runtime.totalMemory() - runtime.freeMemory()
                val heapDeltaMb = max(0.0, (currentHeap - initialHeap).toDouble() / (1024.0 * 1024.0))

                graphMap[configId] = IntermediateGraph(
                    configId = configId,
                    repName = repName,
                    k = k,
                    edges = allEdges,
                    edgesWhite = edgesW,
                    edgesBlack = edgesB,
                    neighbours = neighbours,
                    topKMap = topKMap,
                    top1Map = top1Map,
                    unthresholdedDegreeStats = unthreshStats,
                    constructionTimeMs = gElapsed,
                    peakHeapMb = heapDeltaMb,
                )
            }
        }
        this.graphMap = graphMap

        // 7. Leiden Community Detection & Resolution Sweep
        fun runLeidenOnGraph(
            graph: IntermediateGraph,
            rbResolution: Double,
            seed: Long,
        ): LeidenSeedPartition {
            val assignments = arrayOfNulls<Int>(10000)

            // White subgraph
            val mW = graph.edgesWhite.sumOf { it.weight }
            var qualityW = 0.0
            var commCountW = 0
            if (mW > 0.0 && graph.edgesWhite.isNotEmpty()) {
                val whiteMap = whiteIndices.mapIndexed { localIdx, globalIdx -> globalIdx to localIdx }.toMap()
                val nE = graph.edgesWhite.size
                val src = IntArray(nE)
                val tgt = IntArray(nE)
                val wts = DoubleArray(nE)
                for (i in 0 until nE) {
                    val e = graph.edgesWhite[i]
                    src[i] = whiteMap.getValue(e.u)
                    tgt[i] = whiteMap.getValue(e.v)
                    wts[i] = e.weight
                }
                val network = Network(
                    whiteIndices.size,
                    true,
                    arrayOf(LargeIntArray(src), LargeIntArray(tgt)),
                    LargeDoubleArray(wts),
                    false,
                    true,
                )
                val cpmResW = rbResolution / (2.0 * mW)
                val alg = LeidenAlgorithm(cpmResW, 10, 0.01, Random(seed))
                val cl = alg.findClustering(network)
                qualityW = alg.calcQuality(network, cl)
                val clusters = cl.clusters
                commCountW = cl.nClusters
                for (localIdx in whiteIndices.indices) {
                    val globalIdx = whiteIndices[localIdx]
                    if (network.getNNeighbors(localIdx) == 0) {
                        assignments[globalIdx] = null
                    } else {
                        assignments[globalIdx] = clusters[localIdx]
                    }
                }
                val whiteClusterSet = mutableSetOf<Int>()
                for (globalIdx in whiteIndices) {
                    val c = assignments[globalIdx]
                    if (c != null) whiteClusterSet.add(c)
                }
                commCountW = whiteClusterSet.size
            } else {
                for (globalIdx in whiteIndices) {
                    assignments[globalIdx] = null
                }
            }

            var whiteMax = -1
            for (globalIdx in whiteIndices) {
                val c = assignments[globalIdx]
                if (c != null && c > whiteMax) whiteMax = c
            }
            val blackOffset = whiteMax + 1

            // Black subgraph
            val mB = graph.edgesBlack.sumOf { it.weight }
            var qualityB = 0.0
            var commCountB = 0
            if (mB > 0.0 && graph.edgesBlack.isNotEmpty()) {
                val blackMap = blackIndices.mapIndexed { localIdx, globalIdx -> globalIdx to localIdx }.toMap()
                val nE = graph.edgesBlack.size
                val src = IntArray(nE)
                val tgt = IntArray(nE)
                val wts = DoubleArray(nE)
                for (i in 0 until nE) {
                    val e = graph.edgesBlack[i]
                    src[i] = blackMap.getValue(e.u)
                    tgt[i] = blackMap.getValue(e.v)
                    wts[i] = e.weight
                }
                val network = Network(
                    blackIndices.size,
                    true,
                    arrayOf(LargeIntArray(src), LargeIntArray(tgt)),
                    LargeDoubleArray(wts),
                    false,
                    true,
                )
                val cpmResB = rbResolution / (2.0 * mB)
                val alg = LeidenAlgorithm(cpmResB, 10, 0.01, Random(seed))
                val cl = alg.findClustering(network)
                qualityB = alg.calcQuality(network, cl)
                val clusters = cl.clusters
                for (localIdx in blackIndices.indices) {
                    val globalIdx = blackIndices[localIdx]
                    if (network.getNNeighbors(localIdx) == 0) {
                        assignments[globalIdx] = null
                    } else {
                        // Offset by blackOffset to avoid cluster ID collisions with White
                        assignments[globalIdx] = clusters[localIdx] + blackOffset
                    }
                }
                val blackClusterSet = mutableSetOf<Int>()
                for (globalIdx in blackIndices) {
                    val c = assignments[globalIdx]
                    if (c != null) blackClusterSet.add(c)
                }
                commCountB = blackClusterSet.size
            } else {
                for (globalIdx in blackIndices) {
                    assignments[globalIdx] = null
                }
            }

            return LeidenSeedPartition(
                assignments = assignments,
                qualityW = qualityW,
                qualityB = qualityB,
                communitiesW = commCountW,
                communitiesB = commCountB,
            )
        }

        // Multi-seed runs across all 9 configurations
        val seeds = listOf(42L, 43L, 44L)
        val seedPartitions = mutableMapOf<Pair<String, Long>, LeidenSeedPartition>()

        for ((configId, g) in graphMap) {
            for (s in seeds) {
                seedPartitions[Pair(configId, s)] = runLeidenOnGraph(g, rbResolution = 1.25, seed = s)
            }
        }
        this.seedPartitions = seedPartitions

        // Resolution sweep on K=25 configurations with seed 42L
        val sweepEntries = mutableListOf<ResolutionSweepEntry>()
        val sweepConfigs = listOf("G_D10_UNF_K25", "G_D10_TH07_K25", "G_D10_TH05_K25")
        val sweepGammas = listOf(1.00, 1.25, 1.50)

        for (cfgId in sweepConfigs) {
            val g = graphMap.getValue(cfgId)
            val mW = g.edgesWhite.sumOf { it.weight }
            val mB = g.edgesBlack.sumOf { it.weight }
            val mTotal = mW + mB

            for (gamma in sweepGammas) {
                val part = if (gamma == 1.25) {
                    seedPartitions.getValue(Pair(cfgId, 42L))
                } else {
                    runLeidenOnGraph(g, rbResolution = gamma, seed = 42L)
                }

                // Community stats
                val nonNullAssignments = part.assignments.filterNotNull()
                val clusterCounts = nonNullAssignments.groupingBy { it }.eachCount()
                val nComm = clusterCounts.size
                val singletons = clusterCounts.values.count { it == 1 }
                val singletonRate = if (nComm > 0) singletons.toDouble() / nComm else 0.0

                // Modularity Q_RB
                val qRb = computeModularity(g.edges, part.assignments, gamma, mTotal)

                sweepEntries.add(
                    ResolutionSweepEntry(
                        configurationId = cfgId,
                        rbResolution = gamma,
                        seed = 42L,
                        communityCount = nComm,
                        singletonRate = singletonRate,
                        reichardtBornholdtModularity = qRb,
                    )
                )
            }
        }

        // 8. Compute Dimension Metrics for all 9 configurations
        val configurationResults = mutableListOf<ConfigurationResult>()

        for ((configId, g) in graphMap) {
            val repData = repDataMap.getValue(g.repName)
            val part42 = seedPartitions.getValue(Pair(configId, 42L))
            val part43 = seedPartitions.getValue(Pair(configId, 43L))
            val part44 = seedPartitions.getValue(Pair(configId, 44L))

            // Dimension A: Topology
            val degrees = IntArray(10000) { g.neighbours[it].size }
            val sortedDegrees = degrees.sorted()
            val isolateCount = degrees.count { it == 0 }
            val isolateRate = isolateCount.toDouble() / 10000.0

            val edgeWeights = g.edges.map { it.weight }.sorted()
            val edgeWeightMean = if (edgeWeights.isNotEmpty()) edgeWeights.average() else 0.0
            val edgeWeightMedian = computePercentile(edgeWeights, 50.0)
            val edgeWeightP10 = computePercentile(edgeWeights, 10.0)
            val edgeWeightP90 = computePercentile(edgeWeights, 90.0)

            // Connected components per turn subgraph
            val (numCompW, gccW) = computeTurnComponents(g.neighbours, whiteIndices)
            val (numCompB, gccB) = computeTurnComponents(g.neighbours, blackIndices)
            val numComponents = numCompW + numCompB
            val gccMax = maxOf(gccW, gccB)

            val dimA = DimensionATopology(
                nodeCount = 10000,
                edgeCount = g.edges.size,
                edgeCountWhite = g.edgesWhite.size,
                edgeCountBlack = g.edgesBlack.size,
                isolateCount = isolateCount,
                isolateRate = isolateRate,
                degreeMedian = computeIntPercentile(sortedDegrees, 50.0),
                degreeP90 = computeIntPercentile(sortedDegrees, 90.0),
                degreeP99 = computeIntPercentile(sortedDegrees, 99.0),
                degreeMax = sortedDegrees.last(),
                unthresholdedDegreeMedian = g.unthresholdedDegreeStats.median,
                unthresholdedDegreeP90 = g.unthresholdedDegreeStats.p90,
                unthresholdedDegreeP99 = g.unthresholdedDegreeStats.p99,
                unthresholdedDegreeMax = g.unthresholdedDegreeStats.maxDegree,
                unthresholdedIsolateRate = g.unthresholdedDegreeStats.isolateRate,
                numComponents = numComponents,
                gccWhite = gccW,
                gccBlack = gccB,
                gccMax = gccMax,
                edgeWeightMean = edgeWeightMean,
                edgeWeightMedian = edgeWeightMedian,
                edgeWeightP10 = edgeWeightP10,
                edgeWeightP90 = edgeWeightP90,
                constructionTimeMs = g.constructionTimeMs,
                peakHeapDeltaMb = g.peakHeapMb,
            )

            // Dimension B: Neighbourhood
            val strictCount = g.edges.count { it.origin == EdgeOrigin.MUTUAL_TOP_K }
            val rescueCount = g.edges.count { it.origin == EdgeOrigin.TOP_1_RESCUE }
            val totalE = g.edges.size
            val strictRatio = if (totalE > 0) strictCount.toDouble() / totalE else 0.0
            val rescueRatio = if (totalE > 0) rescueCount.toDouble() / totalE else 0.0

            val denom = (0 until 10000).sumOf { minOf(g.k, repData.top200Candidates[it].size) }
            val recipRate = if (denom > 0) (2.0 * strictCount) / denom.toDouble() else 0.0

            // Q250 Reference agreement
            var agreementSum = 0.0
            for (qIdx in probeQueryIndices) {
                val gNeighbourUuids = g.neighbours[qIdx].map { positions[it].positionId }.toSet()
                val refTopK = d16TopKByQueryIdx.getValue(qIdx).getValue(g.k)
                val yield = (gNeighbourUuids.intersect(refTopK).size.toDouble()) / g.k.toDouble()
                agreementSum += yield
            }
            val refAgreementQ250 = agreementSum / probeQueryIndices.size.toDouble()

            // Cross-configuration neighbourhood Jaccard overlap
            val unfGraph = graphMap.getValue("G_D10_UNF_K${g.k}")
            val th07Graph = graphMap.getValue("G_D10_TH07_K${g.k}")
            val th05Graph = graphMap.getValue("G_D10_TH05_K${g.k}")

            val jaccardVsUnf = computeNeighbourhoodJaccard(g.neighbours, unfGraph.neighbours)
            val jaccardVsTh07 = computeNeighbourhoodJaccard(g.neighbours, th07Graph.neighbours)
            val jaccardVsTh05 = computeNeighbourhoodJaccard(g.neighbours, th05Graph.neighbours)

            val dimB = DimensionBNeighbourhood(
                reciprocalMnnRateGlobal = recipRate,
                strictEdgesCount = strictCount,
                rescueEdgesCount = rescueCount,
                strictRatio = strictRatio,
                rescueRatio = rescueRatio,
                refNeighbourAgreementQ250 = refAgreementQ250,
                jaccardOverlapVsUnfiltered = jaccardVsUnf,
                jaccardOverlapVsTh07 = jaccardVsTh07,
                jaccardOverlapVsTh05 = jaccardVsTh05,
            )

            // Dimension C: Clustering
            val clusterCounts = part42.assignments.filterNotNull().groupingBy { it }.eachCount()
            val clusterSizes = clusterCounts.values.sorted()
            val nComm = clusterSizes.size
            val sizeMedian = computeIntPercentile(clusterSizes, 50.0)
            val sizeMean = if (clusterSizes.isNotEmpty()) clusterSizes.average() else 0.0
            val sizeP10 = computeIntPercentile(clusterSizes, 10.0)
            val sizeP90 = computeIntPercentile(clusterSizes, 90.0)
            val singletons = clusterSizes.count { it == 1 }
            val singletonRate = if (nComm > 0) singletons.toDouble() / nComm else 0.0
            val smalls = clusterSizes.count { it in 2..5 }
            val smallRate = if (nComm > 0) smalls.toDouble() / nComm else 0.0

            val mTotal = g.edges.sumOf { it.weight }
            val qRb = computeModularity(g.edges, part42.assignments, 1.25, mTotal)
            val qNg = computeModularity(g.edges, part42.assignments, 1.00, mTotal)

            // Seed stability
            val (nmi42v43Common, vi42v43Common) = computeNmiAndVi(part42.assignments, part43.assignments, mode = PartitionComparisonMode.COMMON_NODES)
            val (nmi42v44Common, vi42v44Common) = computeNmiAndVi(part42.assignments, part44.assignments, mode = PartitionComparisonMode.COMMON_NODES)
            val nmiMinCommon = minOf(nmi42v43Common, nmi42v44Common)

            val (nmi42v43Full, vi42v43Full) = computeNmiAndVi(part42.assignments, part43.assignments, mode = PartitionComparisonMode.FULL_CORPUS_SINGLETONS)
            val (nmi42v44Full, vi42v44Full) = computeNmiAndVi(part42.assignments, part44.assignments, mode = PartitionComparisonMode.FULL_CORPUS_SINGLETONS)
            val nmiMinFull = minOf(nmi42v43Full, nmi42v44Full)

            val isoJaccard43 = computeIsolateJaccard(part42.assignments, part43.assignments)
            val isoJaccard44 = computeIsolateJaccard(part42.assignments, part44.assignments)
            val isolateOverlapJaccardMin = minOf(isoJaccard43, isoJaccard44)

            // Cross-configuration partition comparison against Unfiltered
            val unfPart42 = seedPartitions.getValue(Pair("G_D10_UNF_K${g.k}", 42L))
            val (crossNmiCommon, crossViCommon) = computeNmiAndVi(unfPart42.assignments, part42.assignments, mode = PartitionComparisonMode.COMMON_NODES)
            val (crossNmiFull, crossViFull) = computeNmiAndVi(unfPart42.assignments, part42.assignments, mode = PartitionComparisonMode.FULL_CORPUS_SINGLETONS)
            val crossIsoJaccard = computeIsolateJaccard(unfPart42.assignments, part42.assignments)
            val (connToIso, isoToConn) = computeIsolateTransitions(unfPart42.assignments, part42.assignments)

            val dimC = DimensionCClustering(
                communityCount = nComm,
                communityCountWhite = part42.communitiesW,
                communityCountBlack = part42.communitiesB,
                sizeMedian = sizeMedian,
                sizeMean = sizeMean,
                sizeP10 = sizeP10,
                sizeP90 = sizeP90,
                singletonCount = singletons,
                singletonRate = singletonRate,
                smallCommunityCount = smalls,
                smallCommunityRate = smallRate,
                reichardtBornholdtModularity = qRb,
                newmanGirvanModularity = qNg,
                nmiSeed42Vs43Common = nmi42v43Common,
                nmiSeed42Vs44Common = nmi42v44Common,
                nmiMinCommon = nmiMinCommon,
                viSeed42Vs43Common = vi42v43Common,
                viSeed42Vs44Common = vi42v44Common,
                nmiSeed42Vs43Full = nmi42v43Full,
                nmiSeed42Vs44Full = nmi42v44Full,
                nmiMinFull = nmiMinFull,
                viSeed42Vs43Full = vi42v43Full,
                viSeed42Vs44Full = vi42v44Full,
                isolateOverlapJaccardMin = isolateOverlapJaccardMin,
                crossConfigNmiCommonVsUnfiltered = crossNmiCommon,
                crossConfigViCommonVsUnfiltered = crossViCommon,
                crossConfigNmiFullVsUnfiltered = crossNmiFull,
                crossConfigViFullVsUnfiltered = crossViFull,
                crossConfigIsolateJaccardVsUnfiltered = crossIsoJaccard,
                crossConfigConnectedToIsolatedVsUnfiltered = connToIso,
                crossConfigIsolatedToConnectedVsUnfiltered = isoToConn,
            )

            // Dimension D: Semantics
            // Pooled, pair-weighted mean across multi-member communities (|C_k| >= 2)
            var totalIntraPairs = 0L
            var totalIntraSimSum = 0.0

            val communityMemberIndices = mutableMapOf<Int, MutableList<Int>>()
            part42.assignments.forEachIndexed { nodeIdx, clusterId ->
                if (clusterId != null) {
                    communityMemberIndices.getOrPut(clusterId) { mutableListOf() }.add(nodeIdx)
                }
            }

            for ((_, members) in communityMemberIndices) {
                val m = members.size
                if (m < 2) continue
                totalIntraPairs += m.toLong() * (m - 1) / 2L

                // Vector sum: ||S_k||^2 = \sum_u ||v_u||^2 + 2 \sum_{u<v} (v_u \cdot v_v)
                // With ||v_u|| = 1.0, \sum_{u<v} sim(u, v) = (||S_k||^2 - m) / 2
                val sumVec = mutableMapOf<String, Double>()
                for (uIdx in members) {
                    val uVec = repData.unitVectors[uIdx]
                    for ((term, w) in uVec) {
                        sumVec.merge(term, w, Double::plus)
                    }
                }
                val normSq = sumVec.values.sumOf { it * it }
                val pairSimSum = max(0.0, (normSq - m.toDouble()) / 2.0)
                totalIntraSimSum += pairSimSum
            }

            val intraMean = if (totalIntraPairs > 0) totalIntraSimSum / totalIntraPairs.toDouble() else 0.0
            val repRandomBaseline = when (g.repName) {
                "UNFILTERED" -> randomBaselines.unfiltered
                "TH_0_7" -> randomBaselines.th07
                "TH_0_5" -> randomBaselines.th05
                else -> randomBaselines.unfiltered
            }
            val intraOverRandomRatio = if (repRandomBaseline > 0.0) intraMean / repRandomBaseline else 0.0

            // Centroids of top 5 largest communities
            val top5Communities = communityMemberIndices.entries
                .sortedByDescending { it.value.size }
                .take(5)

            val centroids = top5Communities.map { entry ->
                val members = entry.value
                val sumVec = mutableMapOf<String, Double>()
                for (uIdx in members) {
                    for ((t, w) in repData.unitVectors[uIdx]) {
                        sumVec.merge(t, w, Double::plus)
                    }
                }
                val norm = sqrt(sumVec.values.sumOf { it * it })
                if (norm > 0.0) sumVec.mapValues { it.value / norm } else emptyMap()
            }

            var interCentroidSimSum = 0.0
            var interPairsCount = 0
            for (i in 0 until centroids.size) {
                for (j in (i + 1) until centroids.size) {
                    val c1 = centroids[i]
                    val c2 = centroids[j]
                    var dot = 0.0
                    for ((t, w) in c1) {
                        val other = c2[t]
                        if (other != null) dot += w * other
                    }
                    interCentroidSimSum += dot.coerceIn(0.0, 1.0)
                    interPairsCount++
                }
            }
            val interCentroidSimMean = if (interPairsCount > 0) interCentroidSimSum / interPairsCount.toDouble() else 0.0
            val interCentroidDistanceMean = 1.0 - interCentroidSimMean

            val dimD = DimensionDSemantics(
                intraClusterDynamicSimMean = intraMean,
                interClusterCentroidSimilarityMean = interCentroidSimMean,
                interClusterCentroidDistanceMean = interCentroidDistanceMean,
                intraOverRandomRatio = intraOverRandomRatio,
            )

            // Diagnostic Gate Evaluation
            val violatedGates = mutableListOf<String>()
            if (dimA.isolateRate > 0.15) violatedGates.add("ISOLATE_RATE_EXCEEDED")
            if (dimA.gccMax > 0.85) violatedGates.add("GCC_EXCEEDED")
            if (dimB.strictRatio < 0.75) violatedGates.add("STRICT_RATIO_BELOW_FLOOR")
            if (dimA.degreeMax > 5 * g.k) violatedGates.add("HUB_DEGREE_EXCEEDED")

            val isViable = violatedGates.isEmpty()

            val stabilityViolations = mutableListOf<String>()
            if (dimC.nmiMinCommon < 0.90) stabilityViolations.add("NMI_STABILITY_BELOW_FLOOR")
            if (dimC.singletonRate > 0.20) stabilityViolations.add("SINGLETON_RATE_EXCEEDED")
            if (dimC.communityCount !in 50..500) stabilityViolations.add("GLOBAL_COMMUNITY_COUNT_OUT_OF_BOUNDS")
            if (dimC.communityCountWhite !in 25..250) stabilityViolations.add("WHITE_COMMUNITY_COUNT_OUT_OF_BOUNDS")
            if (dimC.communityCountBlack !in 25..250) stabilityViolations.add("BLACK_COMMUNITY_COUNT_OUT_OF_BOUNDS")

            val isStable = stabilityViolations.isEmpty()
            val allViolations = violatedGates + stabilityViolations

            configurationResults.add(
                ConfigurationResult(
                    configurationId = configId,
                    representation = g.repName,
                    thresholdPawns = g.repName.let {
                        when (it) {
                            "TH_0_7" -> 0.7
                            "TH_0_5" -> 0.5
                            else -> null
                        }
                    },
                    k = g.k,
                    dimensionA_topology = dimA,
                    dimensionB_neighbourhood = dimB,
                    dimensionC_clustering = dimC,
                    dimensionD_semantics = dimD,
                    isViable = isViable,
                    isStable = isStable,
                    violatedGates = allViolations,
                )
            )
        }

        val results = Depth10GraphValidationResults(
            metadata = GraphValidationMetadata(
                executionTimestamp = Instant.now().toString(),
                jvmVersion = System.getProperty("java.version") ?: "unknown",
            ),
            randomBaselines = randomBaselines,
            configurations = configurationResults,
            resolutionSweep = sweepEntries,
        )

        // 9. Fail-Closed Atomic Publication & Receipt Emission
        val hasGateFailure = configurationResults.any { !it.isViable || !it.isStable }
        val receiptStatus = if (hasGateFailure) "COMPLETE_GATE_FAILURE" else "COMPLETE"

        publishResultsAtomically(results, receiptStatus)

        return results
    }

    private fun publishResultsAtomically(results: Depth10GraphValidationResults, receiptStatus: String) {
        val tmpResultsFile = File(resultsOutputFile.path + ".tmp")
        val tmpReceiptFile = File(resultsReceiptFile.path + ".tmp")

        try {
            // Write results to .tmp and sync
            FileOutputStream(tmpResultsFile).use { fos ->
                val bytes = mapper.writeValueAsBytes(results)
                fos.write(bytes)
                fos.flush()
                try {
                    fos.fd.sync()
                } catch (_: Exception) {
                    // Ignored if sync not supported on filesystem
                }
            }

            // Atomic move of results JSON
            try {
                Files.move(
                    tmpResultsFile.toPath(),
                    resultsOutputFile.toPath(),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING,
                )
            } catch (e: AtomicMoveNotSupportedException) {
                tmpResultsFile.delete()
                error("Filesystem does not support atomic move. Failing closed with no receipt.")
            }

            val sha256 = computeSha256(resultsOutputFile)

            val receipt = CompletionReceipt(
                targetFile = "depth10_graph_validation_results.json",
                sha256 = sha256,
                recordCount = results.configurations.size,
                matrix = "3x3",
                generatedAt = Instant.now().toString(),
                status = receiptStatus,
            )

            // Write receipt to .tmp and sync
            FileOutputStream(tmpReceiptFile).use { fos ->
                val bytes = mapper.writeValueAsBytes(receipt)
                fos.write(bytes)
                fos.flush()
                try {
                    fos.fd.sync()
                } catch (_: Exception) {
                    // Ignored if sync not supported on filesystem
                }
            }

            // Atomic move of receipt JSON
            try {
                Files.move(
                    tmpReceiptFile.toPath(),
                    resultsReceiptFile.toPath(),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING,
                )
            } catch (e: AtomicMoveNotSupportedException) {
                tmpReceiptFile.delete()
                error("Filesystem does not support atomic move for receipt. Failing closed.")
            }
        } catch (e: Exception) {
            // Fail closed: clean up staging and abort without valid receipt
            tmpResultsFile.delete()
            tmpReceiptFile.delete()
            throw e
        }
    }

    private fun computeTurnComponents(
        neighbours: Array<IntArray>,
        indices: IntArray,
    ): Pair<Int, Double> {
        val indexSet = indices.toSet()
        val visited = mutableSetOf<Int>()
        var multiNodeCompCount = 0
        var maxCompSize = 0

        for (u in indices) {
            if (u in visited) continue
            // BFS
            var compSize = 0
            val queue = ArrayDeque<Int>()
            queue.add(u)
            visited.add(u)

            while (queue.isNotEmpty()) {
                val curr = queue.removeFirst()
                compSize++
                for (nbr in neighbours[curr]) {
                    if (nbr in indexSet && nbr !in visited) {
                        visited.add(nbr)
                        queue.add(nbr)
                    }
                }
            }

            if (compSize >= 2) multiNodeCompCount++
            if (compSize > maxCompSize) maxCompSize = compSize
        }

        val gcc = if (indices.isNotEmpty()) maxCompSize.toDouble() / indices.size.toDouble() else 0.0
        return Pair(multiNodeCompCount, gcc)
    }

    private fun computeNeighbourhoodJaccard(
        neighboursA: Array<IntArray>,
        neighboursB: Array<IntArray>,
    ): Double {
        var sumJaccard = 0.0
        for (i in 0 until 10000) {
            val a = neighboursA[i].toSet()
            val b = neighboursB[i].toSet()
            val union = a.union(b).size
            if (union == 0) {
                sumJaccard += 1.0
            } else {
                val inter = a.intersect(b).size
                sumJaccard += inter.toDouble() / union.toDouble()
            }
        }
        return sumJaccard / 10000.0
    }

    private enum class PartitionComparisonMode {
        COMMON_NODES,
        FULL_CORPUS_SINGLETONS,
    }

    private fun computeNmiAndVi(
        clusteringA: Array<Int?>,
        clusteringB: Array<Int?>,
        mode: PartitionComparisonMode,
    ): Pair<Double, Double> {
        val labelsA = mutableListOf<Int>()
        val labelsB = mutableListOf<Int>()

        if (mode == PartitionComparisonMode.COMMON_NODES) {
            for (i in 0 until 10000) {
                val cA = clusteringA[i]
                val cB = clusteringB[i]
                if (cA != null && cB != null) {
                    labelsA.add(cA)
                    labelsB.add(cB)
                }
            }
        } else {
            // Full corpus with unique singletons for isolates
            var isoCounter = -1
            for (i in 0 until 10000) {
                labelsA.add(clusteringA[i] ?: isoCounter--)
                labelsB.add(clusteringB[i] ?: isoCounter--)
            }
        }

        val n = labelsA.size
        if (n <= 1) return Pair(1.0, 0.0)

        val mapA = labelsA.distinct().mapIndexed { idx, v -> v to idx }.toMap()
        val mapB = labelsB.distinct().mapIndexed { idx, v -> v to idx }.toMap()

        val r = mapA.size
        val c = mapB.size

        val contingency = Array(r) { IntArray(c) }
        val aSums = IntArray(r)
        val bSums = IntArray(c)

        for (k in 0 until n) {
            val i = mapA.getValue(labelsA[k])
            val j = mapB.getValue(labelsB[k])
            contingency[i][j]++
            aSums[i]++
            bSums[j]++
        }

        var ha = 0.0
        for (ai in aSums) {
            if (ai > 0) {
                val p = ai.toDouble() / n
                ha -= p * ln(p)
            }
        }

        var hb = 0.0
        for (bj in bSums) {
            if (bj > 0) {
                val p = bj.toDouble() / n
                hb -= p * ln(p)
            }
        }

        var mi = 0.0
        for (i in 0 until r) {
            for (j in 0 until c) {
                val nij = contingency[i][j]
                if (nij > 0) {
                    val p = nij.toDouble() / n
                    val expectedP = (aSums[i].toDouble() * bSums[j]) / (n.toDouble() * n)
                    mi += p * ln(p / expectedP)
                }
            }
        }

        val nmi = if (ha + hb <= 1e-12) 1.0 else ((2.0 * mi) / (ha + hb)).coerceIn(0.0, 1.0)
        val vi = (ha + hb - 2.0 * mi).coerceAtLeast(0.0)

        return Pair(nmi, vi)
    }

    private fun computeIsolateJaccard(
        clusteringA: Array<Int?>,
        clusteringB: Array<Int?>,
    ): Double {
        val isoA = mutableSetOf<Int>()
        val isoB = mutableSetOf<Int>()
        for (i in 0 until 10000) {
            if (clusteringA[i] == null) isoA.add(i)
            if (clusteringB[i] == null) isoB.add(i)
        }
        val union = isoA.union(isoB).size
        if (union == 0) return 1.0
        return isoA.intersect(isoB).size.toDouble() / union.toDouble()
    }

    private fun computeIsolateTransitions(
        clusteringA: Array<Int?>,
        clusteringB: Array<Int?>,
    ): Pair<Int, Int> {
        var connToIso = 0
        var isoToConn = 0
        for (i in 0 until 10000) {
            val a = clusteringA[i]
            val b = clusteringB[i]
            if (a != null && b == null) connToIso++
            if (a == null && b != null) isoToConn++
        }
        return Pair(connToIso, isoToConn)
    }

    private fun computeModularity(
        edges: List<ResearchGraphEdge>,
        assignments: Array<Int?>,
        gamma: Double,
        mTotal: Double,
    ): Double {
        if (mTotal <= 0.0 || edges.isEmpty()) return 0.0

        val twoM = 2.0 * mTotal
        val nodeDegrees = DoubleArray(10000)
        for (e in edges) {
            nodeDegrees[e.u] += e.weight
            nodeDegrees[e.v] += e.weight
        }

        val clusterEdges = mutableMapOf<Int, Double>()
        val clusterNodeDegSum = mutableMapOf<Int, Double>()

        for (e in edges) {
            val cU = assignments[e.u]
            val cV = assignments[e.v]
            if (cU != null && cU == cV) {
                clusterEdges.merge(cU, e.weight, Double::plus)
            }
        }

        for (i in 0 until 10000) {
            val c = assignments[i]
            if (c != null) {
                clusterNodeDegSum.merge(c, nodeDegrees[i], Double::plus)
            }
        }

        var modularity = 0.0
        for ((c, kC) in clusterNodeDegSum) {
            val eC = clusterEdges[c] ?: 0.0
            val term1 = eC / mTotal
            val term2 = gamma * (kC / twoM) * (kC / twoM)
            modularity += (term1 - term2)
        }

        return modularity
    }

    fun sampleCommunityMotifs(
        configId: String = "G_D10_UNF_K25",
        results: Depth10GraphValidationResults,
    ): List<SampledCommunityMotif> {
        val repName = when {
            configId.contains("TH07") -> "TH_0_7"
            configId.contains("TH05") -> "TH_0_5"
            else -> "UNFILTERED"
        }
        val repData = repDataMap.getValue(repName)
        val part42 = seedPartitions.getValue(Pair(configId, 42L))

        val communityMembers = mutableMapOf<Int, MutableList<Int>>()
        part42.assignments.forEachIndexed { nodeIdx, clusterId ->
            if (clusterId != null) {
                communityMembers.getOrPut(clusterId) { mutableListOf() }.add(nodeIdx)
            }
        }

        val sortedByCount = communityMembers.entries.sortedByDescending { it.value.size }

        // Top 5 largest
        val largest = sortedByCount.take(5).map { Triple(it.key, it.value, "LARGEST") }

        // 5 median-sized (20..50)
        val medianCandidates = sortedByCount.filter { it.value.size in 20..50 }
        val medianSample = if (medianCandidates.size >= 5) {
            val step = medianCandidates.size / 5
            (0 until 5).map { Triple(medianCandidates[it * step].key, medianCandidates[it * step].value, "MEDIAN") }
        } else {
            medianCandidates.map { Triple(it.key, it.value, "MEDIAN") }
        }

        // 5 small boundary (5..10)
        val smallCandidates = sortedByCount.filter { it.value.size in 5..10 }
        val smallSample = if (smallCandidates.size >= 5) {
            val step = smallCandidates.size / 5
            (0 until 5).map { Triple(smallCandidates[it * step].key, smallCandidates[it * step].value, "SMALL") }
        } else {
            smallCandidates.map { Triple(it.key, it.value, "SMALL") }
        }

        val allToSample = largest + medianSample + smallSample

        return allToSample.map { (commId, members, category) ->
            // Centroid vector
            val sumVec = mutableMapOf<String, Double>()
            for (uIdx in members) {
                for ((t, w) in repData.unitVectors[uIdx]) {
                    sumVec.merge(t, w, Double::plus)
                }
            }
            val norm = sqrt(sumVec.values.sumOf { it * it })
            val centroid = if (norm > 0.0) sumVec.mapValues { it.value / norm } else emptyMap()

            // Sort members by similarity to centroid
            val membersScored = members.map { uIdx ->
                val uVec = repData.unitVectors[uIdx]
                var dot = 0.0
                for ((t, w) in uVec) {
                    val c = centroid[t]
                    if (c != null) dot += w * c
                }
                uIdx to dot
            }.sortedByDescending { it.second }

            val coreFens = membersScored.take(minOf(3, membersScored.size)).map { positions[it.first].canonicalFen }
            val boundaryFens = membersScored.takeLast(minOf(3, membersScored.size)).reversed().map { positions[it.first].canonicalFen }

            SampledCommunityMotif(
                communityId = commId,
                size = members.size,
                category = category,
                coreFens = coreFens,
                boundaryFens = boundaryFens,
            )
        }
    }

    // Cached references
    private lateinit var positions: List<CorpusPosition>
    private lateinit var repDataMap: Map<String, RepresentationData>
    private lateinit var graphMap: Map<String, IntermediateGraph>
    private lateinit var seedPartitions: Map<Pair<String, Long>, LeidenSeedPartition>
}
