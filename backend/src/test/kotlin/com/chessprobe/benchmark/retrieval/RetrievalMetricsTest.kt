package com.chessprobe.benchmark.retrieval

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RetrievalMetricsTest {
    // Reference R = {a, b, c}; the system returns [a, x, b, y, z].
    private val reference = listOf("a", "b", "c")
    private val candidates = listOf("a", "x", "b", "y", "z")

    @Test
    fun `target recall divides hits by ten, not by the size of R`() {
        assertEquals(0.2, RetrievalMetrics.targetRecallAt10(candidates, reference), 1e-12)
    }

    @Test
    fun `reciprocal rank is one over the 1-based rank of the best reference position, zero when absent`() {
        assertEquals(1.0 / 3.0, RetrievalMetrics.reciprocalRank(candidates, "b"), 1e-12)
        assertEquals(0.0, RetrievalMetrics.reciprocalRank(candidates, "c"), 1e-12)
        assertEquals(0.0, RetrievalMetrics.reciprocalRank(candidates, null), 1e-12)
    }

    @Test
    fun `average precision sums precision at each relevant rank over ten`() {
        // Relevant at ranks 1 and 3: P@1 = 1, P@3 = 2/3, so AP = (1 + 2/3) / 10.
        assertEquals((1.0 + 2.0 / 3.0) / 10.0, RetrievalMetrics.averagePrecision(candidates, reference), 1e-12)
    }

    @Test
    fun `metrics only see the reference's first ten positions`() {
        val longReference = (1..12).map { "r$it" }
        assertEquals(0.0, RetrievalMetrics.targetRecallAt10(listOf("r11", "r12"), longReference), 1e-12)
    }

    @Test
    fun `p95 uses the nearest rank`() {
        assertEquals(19.0, RetrievalMetrics.p95((20 downTo 1).map { it.toDouble() }), 1e-12)
        assertEquals(7.0, RetrievalMetrics.p95(listOf(7.0)), 1e-12)
    }

    @Test
    fun `motif ranks report hit at k and reciprocal rank of the first correct candidate`() {
        val ranked = listOf("p1", "p2", "p3", "p4", "p5", "p6")
        val positives = setOf("p4", "p6")
        assertEquals(0.0, RetrievalMetrics.hitAt(ranked, positives, 1), 1e-12)
        assertEquals(1.0, RetrievalMetrics.hitAt(ranked, positives, 5), 1e-12)
        assertEquals(0.25, RetrievalMetrics.reciprocalRankOfFirst(ranked, positives), 1e-12)
    }
}
