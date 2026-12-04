package com.chessprobe.benchmark.retrieval

import kotlin.math.ceil

/**
 * Per-query retrieval metrics (#729 plus MAP). `candidates` are in index order; `reference` is the Depth-16 ranking,
 * of which only the first [REFERENCE_SIZE] positions form R. Denominators are fixed at [REFERENCE_SIZE] even when R
 * is shorter, so a query with few positive Depth-16 matches cannot reach 1.0.
 */
object RetrievalMetrics {
    const val REFERENCE_SIZE = 10

    /** |first N candidates ∩ R| / 10. */
    fun <T> targetRecallAt10(
        candidates: List<T>,
        reference: List<T>,
    ): Double {
        val r = reference.take(REFERENCE_SIZE).toSet()
        return candidates.count { it in r }.toDouble() / REFERENCE_SIZE
    }

    /** 1 / rank of [best] among [candidates], 0 when absent or there is no best. */
    fun <T> reciprocalRank(
        candidates: List<T>,
        best: T?,
    ): Double {
        val index = if (best == null) -1 else candidates.indexOf(best)
        return if (index < 0) 0.0 else 1.0 / (index + 1)
    }

    /** (1/10) Σ_{i≤N} P@i · rel(i). */
    fun <T> averagePrecision(
        candidates: List<T>,
        reference: List<T>,
    ): Double {
        val r = reference.take(REFERENCE_SIZE).toSet()
        var hits = 0
        var sum = 0.0
        candidates.forEachIndexed { i, id ->
            if (id in r) {
                hits++
                sum += hits.toDouble() / (i + 1)
            }
        }
        return sum / REFERENCE_SIZE
    }

    /** 1.0 when one of the first [k] of [ranked] is in [positives], else 0.0. */
    fun <T> hitAt(
        ranked: List<T>,
        positives: Set<T>,
        k: Int,
    ): Double = if (ranked.take(k).any { it in positives }) 1.0 else 0.0

    /** 1 / rank of the first element of [ranked] in [positives], 0 when none is. */
    fun <T> reciprocalRankOfFirst(
        ranked: List<T>,
        positives: Set<T>,
    ): Double {
        val index = ranked.indexOfFirst { it in positives }
        return if (index < 0) 0.0 else 1.0 / (index + 1)
    }

    /** Nearest-rank 95th percentile. */
    fun p95(values: List<Double>): Double {
        require(values.isNotEmpty()) { "p95 of no values" }
        val sorted = values.sorted()
        return sorted[ceil(0.95 * sorted.size).toInt() - 1]
    }
}
