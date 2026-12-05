package com.chessprobe.benchmark.retrieval

import com.fasterxml.jackson.module.kotlin.readValue
import java.io.File
import java.util.zip.GZIPInputStream

/**
 * A #607 candidate puzzle: its id, motif label (`null` for a negative drawn from other themes) and `rootFen` (the
 * position after the puzzle's setup move).
 */
data class MotifCandidate(
    val puzzleId: String,
    val motif: String?,
    val fen: String,
)

/** A #607 query puzzle and its frozen pool of 200 candidates; [targetPositives] are the correct candidates' ids. */
data class MotifQuery(
    val queryId: String,
    val motif: String,
    val puzzleId: String,
    val fen: String,
    val targetPositives: List<String>,
    val candidates: List<MotifCandidate>,
)

/** The frozen Lichess motif pools of #607 (CC0), checked against their manifest on load. */
data class MotifPools(
    val queries: List<MotifQuery>,
) {
    companion object {
        const val FILE = "motif-pools.json.gz"

        fun load(dir: File): MotifPools {
            BenchmarkDataset.verify(dir)
            return GZIPInputStream(File(dir, FILE).inputStream()).use { BenchmarkDataset.mapper.readValue(it) }
        }
    }
}
