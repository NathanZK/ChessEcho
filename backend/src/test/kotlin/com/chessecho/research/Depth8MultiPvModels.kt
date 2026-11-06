package com.chessecho.research

import com.fasterxml.jackson.annotation.JsonInclude
import java.security.MessageDigest

/**
 * Depth-8 MultiPV Research models and serialization DTOs according to
 * SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH8-MULTIPV (§10).
 */

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8CachedPvLine(
    val rank: Int,
    val scoreCp: Int,
    val moves: List<String>,
    val nominalDepth: Int = 8,
    val nominalMoves: List<String> = emptyList(),
    val extensionMoves: List<String> = emptyList(),
    val terminationReason: String = "QUIET_STOP",
    val nominalNodes: Long? = null,
    val extensionNodes: Long? = null,
    val totalNodes: Long? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8CachedEngineRecord(
    val canonicalFen: String,
    val normalizedFen: String,
    val depth: Int = 8,
    val multiPv: Int,
    val bestMove: String,
    val scoreCp: Int,
    val principalVariations: List<Depth8CachedPvLine>,
    val dynamicTokens: Map<String, Double>,
    val tokensByRank: Map<String, Map<String, Double>> = emptyMap(),
    val elapsedMs: Long = 0L,
    val timedOut: Boolean = false,
)

object Depth8CacheKeyGenerator {
    const val DEFAULT_STOCKFISH_SHA256 = "dc2f18c34ae962dff591b66147d220ec06e61d756b93d8a4f5e04fd8e55c251f"
    const val TOKEN_VERSION = "bizjak_v1"
    const val EXT_TIMEOUT_MS = 10000

    /**
     * Constructs the exact canonical 15-parameter preimage string:
     * engine=Stockfish 19:binHash=<binSha256>:depth=8:multipv=<k>:threads=1:hash=64:ponder=false:
     * syzygy=none:analyseMode=true:hashPolicy=clearHash:ext=bounded_pv:extLimits=d8_n5000_p10:
     * extTimeoutMs=10000:tokenVersion=bizjak_v1:fen=<normalizedFen>
     */
    fun computePreimage(
        multiPv: Int,
        normalizedFen: String,
        binarySha256: String = DEFAULT_STOCKFISH_SHA256,
        depth: Int = 8,
        threads: Int = 1,
        hash: Int = 64,
        ponder: Boolean = false,
        syzygy: String = "none",
        analyseMode: Boolean = true,
        hashPolicy: String = "clearHash",
        ext: String = "bounded_pv",
        extLimits: String = "d8_n5000_p10",
        extTimeoutMs: Int = EXT_TIMEOUT_MS,
        tokenVersion: String = TOKEN_VERSION,
    ): String =
        "engine=Stockfish 19:binHash=$binarySha256:depth=$depth:multipv=$multiPv:" +
            "threads=$threads:hash=$hash:ponder=$ponder:syzygy=$syzygy:analyseMode=$analyseMode:" +
            "hashPolicy=$hashPolicy:ext=$ext:extLimits=$extLimits:extTimeoutMs=$extTimeoutMs:" +
            "tokenVersion=$tokenVersion:fen=$normalizedFen"

    fun computeCacheKey(
        multiPv: Int,
        normalizedFen: String,
        binarySha256: String = DEFAULT_STOCKFISH_SHA256,
        depth: Int = 8,
        extLimits: String = "d${depth}_n5000_p10",
        threads: Int = 1,
        hash: Int = 64,
        ponder: Boolean = false,
        syzygy: String = "none",
        analyseMode: Boolean = true,
        hashPolicy: String = "clearHash",
        ext: String = "bounded_pv",
        extTimeoutMs: Int = EXT_TIMEOUT_MS,
        tokenVersion: String = TOKEN_VERSION,
    ): String {
        val preimage =
            computePreimage(
                multiPv = multiPv,
                normalizedFen = normalizedFen,
                binarySha256 = binarySha256,
                depth = depth,
                threads = threads,
                hash = hash,
                ponder = ponder,
                syzygy = syzygy,
                analyseMode = analyseMode,
                hashPolicy = hashPolicy,
                ext = ext,
                extLimits = extLimits,
                extTimeoutMs = extTimeoutMs,
                tokenVersion = tokenVersion,
            )
        val md = MessageDigest.getInstance("SHA-256")
        return md.digest(preimage.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    fun normalizeFen(fen: String): String {
        val fields = fen.trim().split(Regex("\\s+"))
        val canonicalPart =
            if (fields.size >= 4) {
                "${fields[0]} ${fields[1]} ${fields[2]} ${fields[3]}"
            } else {
                fen.trim()
            }
        return "$canonicalPart 0 1"
    }

    fun toCanonicalFen(fen: String): String {
        val fields = fen.trim().split(Regex("\\s+"))
        return if (fields.size >= 4) {
            "${fields[0]} ${fields[1]} ${fields[2]} ${fields[3]}"
        } else {
            fen.trim()
        }
    }

    fun isSupportedByEngine(canonicalFen: String): Boolean {
        val piecePlacement = canonicalFen.trim().split(Regex("\\s+"))[0]
        val ranks = piecePlacement.split("/")
        if (ranks.size != 8) return false
        val rank8 = ranks[0]
        val rank1 = ranks[7]
        return !rank8.contains('p', ignoreCase = true) && !rank1.contains('p', ignoreCase = true)
    }
}

// -------------------------------------------------------------
// Artifact 1: Timing Pilot Results Models (§10)
// -------------------------------------------------------------

@JsonInclude(JsonInclude.Include.NON_NULL)
data class PilotMetricStats(
    val mean: Double,
    val median: Double,
    val p90: Double,
    val min: Double? = null,
    val max: Double? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class PilotMetadata(
    val generatedAt: String,
    val sampleCount: Int,
    val workerCount: Int,
    val stockfishVersion: String = "Stockfish 19",
    val stockfishBinarySha256: String,
    val status: String, // PENDING | PASSED | GATE_BREACHED
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class PilotFeasibilitySummary(
    val combinedCorpusMeanLatencyMs: Double,
    val combinedCorpusProjectedWallClockMinutes: Double,
    val combinedCorpusCeilingMinutes: Double = 60.0,
    val gateBreached: Boolean,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class PilotConfigMetrics(
    val nominalDepth: Int = 8,
    val multiPv: Int,
    val totalLatencyMs: PilotMetricStats,
    val nominalLatencyMs: PilotMetricStats,
    val extensionLatencyMs: PilotMetricStats,
    val nominalNodes: PilotMetricStats,
    val extensionNodes: PilotMetricStats,
    val totalNodes: PilotMetricStats,
    val terminationReasonCounts: Map<String, Int>,
    val strataLatencyMs: Map<String, PilotMetricStats>,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8TimingPilotResults(
    val metadata: PilotMetadata,
    val feasibilitySummary: PilotFeasibilitySummary,
    val configurations: Map<String, PilotConfigMetrics>,
)

// -------------------------------------------------------------
// Artifact 3: Retrieval Benchmark Results Models (§10)
// -------------------------------------------------------------

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8BudgetMetrics(
    val recallAt10: Double,
    val recallAt20: Double,
    val precisionAt10: Double,
    val precisionAtN: Double,
    val mrrAtNTop1: Double,
    val mrrAtNFirstRef: Double,
    val exhaustionRate: Double,
    val relevantRecoveredCount: Int,
    val uniqueCandidatesRetrieved: Int,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8ConditionResults(
    val bm25: Map<String, Depth8BudgetMetrics>,
    val tfidf: Map<String, Depth8BudgetMetrics>,
    val incompleteLinesAblation: Map<String, Any>? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8RetrievalResults(
    val metadata: Map<String, Any>,
    val conditions: Map<String, Depth8ConditionResults>,
)

// -------------------------------------------------------------
// Failure Quarantine & Completion Receipt Models (§7.4)
// -------------------------------------------------------------

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8EngineFailureRecord(
    val canonicalFen: String,
    val failed: Boolean = true,
    val timedOut: Boolean = false,
    val scoreCp: Int? = null,
    val retryCount: Int,
    val errorReason: String,
    val elapsedMs: Long,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class FailureQuarantineMetadata(
    val experimentId: String,
    val generatedAt: String,
    val failedCount: Int,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8FailureQuarantineArtifact(
    val metadata: FailureQuarantineMetadata,
    val failures: List<Depth8EngineFailureRecord>,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth8CacheCompletionReceipt(
    val targetFile: String,
    val sha256: String,
    val recordCount: Int,
    val generatedAt: String,
    val status: String = "COMPLETE",
)

// -------------------------------------------------------------
// Depth 10 MultiPV 3 Timing Pilot Models (§7.4.1)
// -------------------------------------------------------------

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10PilotFeasibilitySummary(
    val measuredWallClockSeconds: Double,
    val projectedBatchMinutes: Double,
    val meanLatencyMs: Double,
    val p90LatencyMs: Double,
    val gateStatus: String, // PASS | CONDITIONAL | FAIL
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10WorkerDiagnostics(
    val tasksCompletedPerWorker: Map<String, Int>,
    val busyTimeMsPerWorker: Map<String, Double>,
    val idleTimeMsPerWorker: Map<String, Double>,
    val meanLatencyMsPerWorker: Map<String, Double>,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10LatencyDistribution(
    val minMs: Double,
    val medianMs: Double,
    val meanMs: Double,
    val p90Ms: Double,
    val maxMs: Double,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10TimingPilotArtifact(
    val metadata: PilotMetadata,
    val feasibilitySummary: Depth10PilotFeasibilitySummary,
    val workerDiagnostics: Depth10WorkerDiagnostics,
    val latencyDistribution: Depth10LatencyDistribution,
)

// -------------------------------------------------------------
// Depth 10 Factorial Filtering Results Models (§7.4.2)
// -------------------------------------------------------------

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10FactorialMetadata(
    val experimentId: String = "EXP-ISSUE-723-DEPTH10-FACTORIAL",
    val timestamp: String,
    val corpusSize: Int = 10000,
    val queryCount: Int = 250,
    val budgets: List<Int> = listOf(50, 80, 100, 200, 500, 1000),
    val conditions: List<String> =
        listOf(
            "D8_UNFILTERED",
            "D8_TH_0_3",
            "D8_TH_0_5",
            "D8_TH_0_7",
            "D8_TH_1_0",
            "D10_UNFILTERED",
            "D10_TH_0_3",
            "D10_TH_0_5",
            "D10_TH_0_7",
            "D10_TH_1_0",
            "D8_RANK1_ONLY",
            "D10_RANK1_ONLY",
        ),
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10BudgetMetrics(
    val recallAt10: Double,
    val recallAt25: Double,
    val recallAt40: Double,
    val top10Yield: Double,
    val top25Yield: Double,
    val top40Yield: Double,
    val top10YieldAtN: Double,
    val mrrTop1: Double,
    val mrrFirstRef: Double,
    val exhaustionRate: Double,
    val uniqueCandidates: Int,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10IndexStats(
    val avgdl: Double,
    val totalPostings: Long,
    val postingReductionPercent: Double,
    val jvmHeapFootprintMb: Double,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10NeighbourhoodMetrics(
    val agreementD16: Double,
    val jaccardD16: Double,
    val jaccardD8: Double,
    val intersectD8D10: Int,
    val rankDisplacementD8D10: Double,
    val reciprocalMnnStrict: Double,
    val reciprocalMnnRelaxed: Double,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10ConditionResults(
    val bm25: Map<String, Depth10BudgetMetrics>,
    val indexStats: Depth10IndexStats,
    val neighbourhoodMetrics: Map<String, Depth10NeighbourhoodMetrics>,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10ConfirmatoryComparison(
    val comparison: String = "D10_UNFILTERED vs D8_UNFILTERED",
    val meanDeltaRecall10_N200: Double,
    val permutationTwoSidedPValue: Double,
    val ci95Lower: Double,
    val ci95Upper: Double,
    val statisticallySignificant: Boolean,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10ConfirmatoryInference(
    val primaryComparison: Depth10ConfirmatoryComparison,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class Depth10FactorialFilteringResults(
    val metadata: Depth10FactorialMetadata,
    val conditions: Map<String, Depth10ConditionResults>,
    val confirmatoryInference: Depth10ConfirmatoryInference,
)
