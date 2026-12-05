package com.chessprobe.benchmark.retrieval

/** The run summary: every figure printed beside its definition. */
object BenchmarkSummary {
    fun markdown(
        corpus: String,
        report: CorpusReport,
        motif: MotifReport,
        config: Map<String, Any?>,
    ): String =
        buildString {
            appendLine("# Dynamic retrieval benchmark: $corpus corpus (${config["size"]})")
            appendLine()
            appendLine(
                "These figures describe this Lichess dataset, not any player's games, with depth 16 as the answer key.",
            )
            appendLine(
                "They are not comparable with #722/#723/#729, which used different data (Chess.com master games) and engine settings.",
            )
            appendLine()
            appendLine("- Corpus: ${report.corpusSize} positions, ${report.queryCount} queries")
            appendLine(
                "- Positions whose depth-10 line gave no tokens (line not resolved, or no tactical motif): " +
                    "${report.zeroTokenPositions}, of which queries: ${report.zeroTokenQueries}",
            )
            appendLine(
                "- Queries with fewer than 10 right answers (fewer than 10 positions share a Depth-16 token): ${report.shortReferenceQueries}",
            )
            appendLine("- Engine: ${config["engineVersion"]}, binary SHA-256 `${config["engineSha256"]}`, bench ${config["engineBench"]}")
            appendLine("- Depth-10 settings fingerprint (engine, search limits, token version): `${config["continuationConfigHash"]}`")
            appendLine("- Searches repeated after an engine time-out (a time-out is never used as a result): ${config["timeoutRetries"]}")
            appendLine(
                "- Results fingerprint (every query's recall, MRR and MAP; equal fingerprints mean identical results): " +
                    "`${report.reproducibilityDigest}`",
            )
            appendLine()
            append(DEFINITIONS)
            append(corpusTable(report))
            appendLine("## Motif pools (#607)")
            appendLine()
            append(MOTIF_DEFINITIONS)
            appendLine("| Hit@1 | Hit@5 | Hit@10 | MRR |")
            appendLine("|---:|---:|---:|---:|")
            appendLine("| ${pct(motif.hitAt1)} | ${pct(motif.hitAt5)} | ${pct(motif.hitAt10)} | ${f4(motif.mrr)} |")
        }

    private fun corpusTable(report: CorpusReport) =
        buildString {
            appendLine("## Corpus")
            appendLine()
            appendLine("| N | TargetRecall@10 | MRR@1 | MAP@N | Unique | Postings | Latency mean ms | Latency p95 ms |")
            appendLine("|---:|---:|---:|---:|---:|---:|---:|---:|")
            report.budgets.forEach {
                appendLine(
                    "| ${it.budget} | ${pct(it.targetRecallAt10)} | ${f4(it.mrrAt1)} | ${f4(it.mapAtN)} | ${it.uniqueCandidates} | " +
                        "${"%.0f".format(
                            it.meanPostingsVisited,
                        )} | ${"%.3f".format(it.latencyMeanMs)} | ${"%.3f".format(it.latencyP95Ms)} |",
                )
            }
            appendLine()
            appendLine("- Index memory (estimate): ${report.indexHeapBytes / 1024} KB")
            appendLine(
                "- Time to build the index from scratch: ${"%.1f".format(
                    report.coldBuildMs,
                )} ms (#729's target was 650 ms; for context only)",
            )
            appendLine()
        }

    private val DEFINITIONS =
        """
        ## How to read the figures

        - **What is tested.** For each query position, the search returns the N positions it judges most similar. It compares the
          tactical tokens of a quick depth-10 engine line (production's own code). The query itself is never counted.
        - **The answer key.** The same comparison, but with tokens from a deeper depth-16 engine line and checking every position.
          Its 10 closest positions to a query are that query's **right answers**; its closest one is the **best match**.
        - **N**: how many positions the search returns per query. Production uses 100.
        - **TargetRecall@10**: how many of the 10 right answers the search returned, as a share; 30% means 3 of 10.
          (|returned ∩ right answers| / 10, averaged over queries.)
        - **MRR@1**: how high the best match was ranked: 1 if first, 0.5 if second, 0.1 if tenth, 0 if not returned; averaged over
          queries. The "@1" means one target, not a cut-off.
        - **MAP@N**: like recall, but a right answer near the top of the list counts more than one near the bottom; 1.0 means all
          10 right answers fill the first 10 places. ((1/10) × the sum, over each right answer returned, of the share of right
          answers among the results up to its place.)
        - **Unique**: how many different positions came back across all queries.
        - **Postings**: how much index data one query reads, a measure of its work.
        - **Latency**: time per query in milliseconds, after three warm-up passes. For information only; never a pass/fail check.

        """.trimIndent() + "\n"

    private val MOTIF_DEFINITIONS =
        """
        Each of 32 tactics puzzles ranks only its own 200 candidate puzzles, using the same search. A candidate is a right answer
        when it is listed as using the same tactic (`targetPositives`).

        - **Hit@k**: share of puzzles with a right answer among the first k results.
        - **MRR**: how high the first right answer was ranked: 1 if first, 0.5 if second, and so on; 0 if none was returned
          (candidates sharing no token with the puzzle are not returned).

        """.trimIndent() + "\n"

    private fun pct(value: Double) = "%.2f%%".format(value * 100)

    private fun f4(value: Double) = "%.4f".format(value)
}
