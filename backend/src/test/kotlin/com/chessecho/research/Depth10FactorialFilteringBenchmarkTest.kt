package com.chessecho.research

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class Depth10FactorialFilteringBenchmarkTest {

    private val corpusFile = File("src/test/resources/research/corpus_a.json")
    private val d16CacheFile = File("src/test/resources/research/engine_evaluation_cache_d16_mpv1.json")
    private val d8Mpv3CacheFile = File("src/test/resources/research/engine_evaluation_cache_d8_mpv3.json")
    private val d10Mpv3CacheFile = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json")
    private val receiptFile = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete")

    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    @Test
    fun `test execute factorial filtering benchmark across all 12 conditions and 6 budgets`() {
        assertTrue(corpusFile.exists(), "corpus_a.json must exist")
        assertTrue(d16CacheFile.exists(), "D16 cache must exist")
        assertTrue(d8Mpv3CacheFile.exists(), "D8 cache must exist")
        assertTrue(d10Mpv3CacheFile.exists(), "D10 cache must exist")
        assertTrue(receiptFile.exists(), "D10 completion receipt must exist")

        val benchmark = Depth10FactorialFilteringBenchmark(
            corpusFile = corpusFile,
            d16CacheFile = d16CacheFile,
            d8CacheFile = d8Mpv3CacheFile,
            d10CacheFile = d10Mpv3CacheFile,
            receiptFile = receiptFile,
        )

        // Execute all 12 conditions
        val results = benchmark.runBenchmark()

        assertNotNull(results)
        assertEquals(12, results.conditions.size, "Benchmark must contain all 12 conditions")
        assertEquals(250, results.metadata.queryCount)
        assertEquals(10000, results.metadata.corpusSize)

        val expectedConditions = listOf(
            "D8_UNFILTERED", "D8_TH_0_3", "D8_TH_0_5", "D8_TH_0_7", "D8_TH_1_0",
            "D10_UNFILTERED", "D10_TH_0_3", "D10_TH_0_5", "D10_TH_0_7", "D10_TH_1_0",
            "D8_RANK1_ONLY", "D10_RANK1_ONLY"
        )
        val expectedBudgets = listOf("N=50", "N=80", "N=100", "N=200", "N=500", "N=1000")

        for (condName in expectedConditions) {
            val cond = results.conditions[condName]
            assertNotNull(cond, "Missing results for condition $condName")
            assertEquals(6, cond!!.bm25.size, "Condition $condName must have 6 budgets")
            for (bKey in expectedBudgets) {
                val bMetrics = cond.bm25[bKey]
                assertNotNull(bMetrics, "Missing budget $bKey for condition $condName")
                assertTrue(bMetrics!!.recallAt10 in 0.0..100.0)
                assertTrue(bMetrics.recallAt25 in 0.0..100.0)
                assertTrue(bMetrics.recallAt40 in 0.0..100.0)
                assertTrue(bMetrics.top10Yield in 0.0..100.0)
                assertTrue(bMetrics.top25Yield in 0.0..100.0)
                assertTrue(bMetrics.top40Yield in 0.0..100.0)
                assertTrue(bMetrics.top10YieldAtN in 0.0..100.0)
                assertTrue(bMetrics.mrrTop1 in 0.0..1.0)
                assertTrue(bMetrics.mrrFirstRef in 0.0..1.0)
                assertTrue(bMetrics.exhaustionRate in 0.0..100.0)
                assertTrue(bMetrics.uniqueCandidates > 0)
            }

            // Verify index stats
            assertTrue(cond.indexStats.avgdl > 0.0)
            assertTrue(cond.indexStats.totalPostings > 0)

            // Verify neighbourhood metrics for K in {10, 25, 40}
            for (k in listOf("K=10", "K=25", "K=40")) {
                val nm = cond.neighbourhoodMetrics[k]
                assertNotNull(nm, "Missing neighbourhood metrics for $k in $condName")
                assertTrue(nm!!.agreementD16 in 0.0..1.0)
                assertTrue(nm.jaccardD16 in 0.0..1.0)
                assertTrue(nm.jaccardD8 in 0.0..1.0)
                assertTrue(nm.reciprocalMnnStrict in 0.0..1.0)
                assertTrue(nm.reciprocalMnnRelaxed in 0.0..1.0)
            }
        }

        // Verify posting reduction invariant: filtered conditions reduce postings relative to unfiltered
        val d10UnfilteredPostings = results.conditions["D10_UNFILTERED"]!!.indexStats.totalPostings
        val d10Th03Postings = results.conditions["D10_TH_0_3"]!!.indexStats.totalPostings
        assertTrue(
            d10Th03Postings < d10UnfilteredPostings,
            "D10 TH 0.3 postings ($d10Th03Postings) must be less than D10 Unfiltered ($d10UnfilteredPostings)"
        )

        val d8UnfilteredPostings = results.conditions["D8_UNFILTERED"]!!.indexStats.totalPostings
        val d8Th03Postings = results.conditions["D8_TH_0_3"]!!.indexStats.totalPostings
        assertTrue(
            d8Th03Postings < d8UnfilteredPostings,
            "D8 TH 0.3 postings ($d8Th03Postings) must be less than D8 Unfiltered ($d8UnfilteredPostings)"
        )

        // Verify primary comparison directional effect
        val d10RecallN200 = results.conditions["D10_UNFILTERED"]!!.bm25["N=200"]!!.recallAt10
        val d8RecallN200 = results.conditions["D8_UNFILTERED"]!!.bm25["N=200"]!!.recallAt10
        println("=== Factorial Filtering Benchmark Primary Comparison ===")
        println("D10 Unfiltered Recall@10 @ N=200: $d10RecallN200%")
        println("D8 Unfiltered Recall@10 @ N=200:  $d8RecallN200%")
        println("Empirical Gain: ${String.format("%.2f", d10RecallN200 - d8RecallN200)} pp")
    }
}
