package com.chessecho.research

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class Depth10StatisticalInferenceTest {

    private val outputFile = File("src/test/resources/research/depth10_factorial_filtering_results.json")
    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    @Test
    fun `test execute statistical inference and emit factorial results artifact`() {
        val evaluator = Depth10StatisticalInferenceEvaluator(
            outputFile = outputFile
        )
        val results = evaluator.evaluateInference()

        assertNotNull(results)
        assertTrue(outputFile.exists(), "Artifact depth10_factorial_filtering_results.json must exist")

        // Round-trip deserialization verification
        val deserialized: Depth10FactorialFilteringResults = mapper.readValue(outputFile)
        assertEquals(12, deserialized.conditions.size)
        assertEquals(250, deserialized.metadata.queryCount)

        // Verify pre-registered primary confirmatory comparison
        val conf = deserialized.confirmatoryInference.primaryComparison
        assertEquals("D10_UNFILTERED vs D8_UNFILTERED", conf.comparison)
        assertTrue(conf.meanDeltaRecall10_N200 > 0.0, "D10 gain over D8 must be positive")
        assertTrue(conf.permutationTwoSidedPValue < 0.05, "Sign-flip permutation p-value must be < 0.05")
        assertTrue(conf.ci95Lower > 0.0, "Bootstrap 95% CI lower bound must be > 0.0")
        assertTrue(conf.ci95Upper >= conf.ci95Lower)
        assertTrue(conf.statisticallySignificant, "Primary comparison must be statistically significant")

        println("=== Primary Confirmatory Inference Results ===")
        println("Comparison: ${conf.comparison}")
        println("Mean Delta Recall@10 (N=200): ${conf.meanDeltaRecall10_N200} pp")
        println("Permutation P-Value (P=10,000): ${conf.permutationTwoSidedPValue}")
        println("Stratified Bootstrap 95% CI: [${conf.ci95Lower}, ${conf.ci95Upper}] pp")
        println("Statistically Significant: ${conf.statisticallySignificant}")
    }
}
