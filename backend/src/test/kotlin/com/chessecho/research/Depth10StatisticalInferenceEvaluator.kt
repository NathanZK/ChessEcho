package com.chessecho.research

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import java.io.File

/**
 * Statistical inference evaluator according to
 * SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-MULTIPV3 (§5, §7.4.2).
 */
class Depth10StatisticalInferenceEvaluator(
    private val corpusFile: File = File("src/test/resources/research/corpus_a.json"),
    private val d16CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d16_mpv1.json"),
    private val d8CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d8_mpv3.json"),
    private val d10CacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json"),
    private val receiptFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete"),
    private val outputFile: File = File("src/test/resources/research/depth10_factorial_filtering_results.json"),
) {
    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    fun evaluateInference(): Depth10FactorialFilteringResults {
        val benchmark = Depth10FactorialFilteringBenchmark(
            corpusFile = corpusFile,
            d16CacheFile = d16CacheFile,
            d8CacheFile = d8CacheFile,
            d10CacheFile = d10CacheFile,
            receiptFile = receiptFile,
        )

        // 1. Run full benchmark with confirmatory inference (§5.1, §5.2)
        val results = benchmark.runBenchmark()

        // 2. Persist artifact to disk
        outputFile.parentFile?.mkdirs()
        mapper.writeValue(outputFile, results)
        println("Saved final factorial filtering results artifact to ${outputFile.name}")

        val conf = results.confirmatoryInference.primaryComparison
        println("=== Depth 10 Confirmatory Statistical Inference ===")
        println("Comparison: ${conf.comparison}")
        println("Mean Delta Recall@10 (N=200): ${conf.meanDeltaRecall10_N200} pp")
        println("Permutation Two-Sided P-Value: ${conf.permutationTwoSidedPValue}")
        println("Stratified Bootstrap 95% CI: [${conf.ci95Lower}, ${conf.ci95Upper}] pp")
        println("Statistically Significant: ${conf.statisticallySignificant}")

        return results
    }
}
