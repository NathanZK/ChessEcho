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
                "Figures describe retrieval on this Lichess dataset with Depth 16 as the source of truth, not any player's positions.",
            )
            appendLine("They are not comparable with #722/#723/#729, which used a Chess.com master corpus and MultiPV 3 first lines.")
            appendLine()
            appendLine("- Corpus: ${report.corpusSize} positions, ${report.queryCount} queries")
            appendLine(
                "- Positions with no depth-10 tokens (unresolved line or no motif): ${report.zeroTokenPositions}, of them queries: ${report.zeroTokenQueries}",
            )
            appendLine("- Queries whose R has fewer than 10 positions (fewer positive Depth-16 matches): ${report.shortReferenceQueries}")
            appendLine("- Engine: ${config["engineVersion"]}, binary SHA-256 `${config["engineSha256"]}`, bench ${config["engineBench"]}")
            appendLine(
                "- Depth-10 continuation config hash (engine, UCI options, limits, feature versions): `${config["continuationConfigHash"]}`",
            )
            appendLine("- Searches repeated after an engine time-out (a time-out is never a result): ${config["timeoutRetries"]}")
            appendLine("- Reproducibility digest (recall, MRR and MAP of every query and budget): `${report.reproducibilityDigest}`")
            appendLine()
            appendLine("## Definitions")
            appendLine()
            appendLine(
                "- System: depth-10 MultiPV 1 continuation tokens (production path, generated this run) in production `DynamicInvertedIndex`;",
            )
            appendLine("  candidates C_N = the first N hits for the query's own tokens, same side to move, the query itself left out.")
            appendLine(
                "- Reference: exhaustive BM25 over Depth-16 MultiPV 1 tokens, same side, query excluded, ties by score, canonical FEN, id.",
            )
            appendLine("  R = its first 10 positive-score positions; best = its first.")
            appendLine("- TargetRecall@10 = mean |C_N ∩ R| / 10.")
            appendLine("- MRR@1 = mean 1 / rank of best in C_N (0 if absent); \"@1\" names the single target, not a cutoff.")
            appendLine("- MAP@N = mean (1/10) Σ_{i≤N} P@i · rel(i), rel(i) = 1 when the i-th candidate is in R.")
            appendLine("- Unique = distinct positions in C_N across all queries. Postings = mean posting entries read per query.")
            appendLine(
                "- Latency = warm `retrieveCandidates` wall time after three warm-up passes at every budget; reported, never asserted, not reproducible.",
            )
            appendLine()
            append(corpusTable(report))
            appendLine("## Motif pools (#607)")
            appendLine()
            appendLine("Each query ranks only its own 200 candidates by production BM25 over depth-10 tokens of `rootFen`;")
            appendLine(
                "a candidate is correct when its puzzle id is in the query's `targetPositives`. Candidates the index does not return",
            )
            appendLine(
                "(no shared token) count as not found. The whole pool is ranked, whatever each candidate's side to move, as in #607.",
            )
            appendLine()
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
            appendLine("- Index heap (estimate, `estimatedHeapFootprintBytes`): ${report.indexHeapBytes / 1024} KB")
            appendLine("- Cold-start index build: ${"%.1f".format(report.coldBuildMs)} ms (#729's target: 650 ms; context only)")
            appendLine()
        }

    private fun pct(value: Double) = "%.2f%%".format(value * 100)

    private fun f4(value: Double) = "%.4f".format(value)
}
