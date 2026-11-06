# Plan: Depth 10 MultiPV 3 Evaluation & Factorial Score-Difference Filtering

Reference Spec: [`docs/staging/specs/2026-11-06-depth-10-multipv-3-evaluation.md`](<local-path>) (Revision 4.0)

## Declarative Contract & Boundaries

```yaml
contract:    com.chessecho.research.Depth10MultiPv3Evaluation
topology:    single
invariants:
  - ZERO_PRODUCTION_CHANGES: Zero edits to backend/src/main/ or production controllers/services. Verified by git status assertion asserting zero changes outside backend/src/test/ and docs/research/.
  - IMMUTABLE_REFERENCE_DATA: Zero edits or recomputations to backend/src/test/resources/research/engine_evaluation_cache_d16_mpv1.json (10,252 records, SHA-256 142aa3e5...) or corpus_a.json (10,000 positions, SHA-256 56e3fe21...). Verified by checksums.
  - IMMUTABLE_D8_BASELINE: Zero modification or re-generation of backend/src/test/resources/research/engine_evaluation_cache_d8_mpv3.json (10,000 records, SHA-256 9dcc0714...). D8 conditions strictly reuse this cache.
  - FACTORIAL_DESIGN: 2 search depths (D8, D10) x 5 score-difference thresholds (Unfiltered, 0.3, 0.5, 0.7, 1.0 pawns) = 10 primary factorial conditions, plus 2 Rank-1-only controls (12 conditions total).
  - STRICT_POST_HOC_FILTERING: All score-difference filtering conditions are executed strictly in memory from precomputed engine caches using Model A Summed Clamped aggregation. Verified by asserting zero engine process invocations during filtering benchmarks.
  - SINGLE_ENGINE_GENERATION_PHASE: Engine evaluation is strictly limited to generating the D10 MPV3 cache for the 10,000 positions of Corpus A (and 50-position timing pilot verification, plus 6 worker warm-up dummy positions).
  - CALIBRATED_6WORKER_TIMING_GATE: 50-position stratified timing pilot executing on the actual 6-worker execution harness, measuring true parallel wall-clock runtime, worker busy/idle times, and P90 latency.
  - AUTHORITATIVE_Q250: Evaluates the exact same 250 probe queries from Issue #722 & #723 (139 White, 111 Black; mean universe size 5,001.80) sampled via kotlin.random.Random(42L). Fully contained in Corpus A.
  - EXTENDED_CLUSTERING_METRICS: Evaluates Recall@{10, 25, 40}, Top-{10, 25, 40} reference yield, Top-10 reference yield@N, MRR, candidate pool exhaustion, and unique candidate counts across candidate budgets N in {50, 80, 100, 200, 500, 1000}.
  - NEIGHBOURHOOD_ANALYSIS: Direct top-K neighbourhood analysis at K in {10, 25, 40} measuring inter-system stability (Jaccard, rank displacement), reference fidelity (D16 agreement, reference Jaccard), and sample-level reciprocal-neighbour reachability diagnostic.
  - RIGOROUS_STATISTICAL_INFERENCE: Pre-registered primary confirmatory test (D10 Unfiltered vs D8 Unfiltered on Recall@10 at N=200) evaluated via paired sign-flip permutation test (P=10,000 Monte Carlo samples, finite-sample p-value (b+1)/(P+1), stratified by color) and stratified paired bootstrap 95% CIs (B=10,000, seed 42L). Threshold and interaction comparisons classified as exploratory.
  - NO_FABRICATED_FAILURE_SCORES: Failed evaluations are quarantined in engine_evaluation_failures_d10_mpv3.json with explicit failure status and null scores; never encoded with scoreCp=0. 100% successful evaluation required for cache acceptance.
  - STRICT_SCOPE_DISCIPLINE: Zero execution of Leiden community clustering in this study; graph-level validation remains a separate subsequent research phase. Zero production asymmetric querying architecture.
artifacts:
  - backend/src/test/resources/research/depth10_multipv3_timing_pilot_results.json
  - backend/src/test/resources/research/engine_evaluation_cache_d10_mpv3.json
  - backend/src/test/resources/research/engine_evaluation_failures_d10_mpv3.json
  - backend/src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete
  - backend/src/test/resources/research/depth10_factorial_filtering_results.json
report:      docs/research/issue-723-depth10-multipv3-factorial-report.md
```

---

## Milestone Tasks

- [x] T1: Data models, failure DTOs, and parameterized 15-parameter cache preimage generator
  goal: Define DTO structures for failure quarantine (`Depth8EngineFailureRecord`), completion receipt, and implement the parameterized 15-parameter SHA-256 cache key generator supporting nominal depth 10.
  files: backend/src/test/kotlin/com/chessecho/research/Depth8MultiPvModels.kt, backend/src/test/kotlin/com/chessecho/research/Depth8CacheSerializationTest.kt
  acceptance: `./gradlew test --tests "com.chessecho.research.Depth8CacheSerializationTest"` passes green, asserting exact 15-parameter preimage generation with `depth=10`, `multipv=3`, and `extLimits=d10_n5000_p10`, SHA-256 hex hashing, and JSON round-trip serialization matching §7 schemas.
  spec: docs/staging/specs/2026-11-06-depth-10-multipv-3-evaluation.md#72-exact-15-parameter-sha-256-preimage

- [x] T2: Calibrated 6-worker stratified timing pilot and feasibility gate harness
  goal: Implement and execute the 50-position stratified timing pilot across 6 persistent workers at nominal depth 10 MultiPV 3 with worker warm-up, measuring parallel wall-clock runtime, worker busy/idle time distributions in milliseconds, and evaluating the 3-metric feasibility gate.
  files: backend/src/test/kotlin/com/chessecho/research/Depth10MultiPvTimingPilotRunner.kt, backend/src/test/kotlin/com/chessecho/research/Depth10MultiPvTimingPilotTest.kt, backend/src/test/resources/research/depth10_multipv3_timing_pilot_results.json
  acceptance: `./gradlew test --tests "com.chessecho.research.Depth10MultiPvTimingPilotTest"` passes green, generating `depth10_multipv3_timing_pilot_results.json` conforming to §7.4.1 schema, verifying gate status resolution (PASS $\le 6.0\text{ s}$ / CONDITIONAL / FAIL), and asserting non-negative millisecond worker idle times.
  spec: docs/staging/specs/2026-11-06-depth-10-multipv-3-evaluation.md#62-redesigned-50-position-pilot-specification

- [x] T3: Corpus A Depth-10 MultiPV-3 parallel batch generation and failure quarantine runner
  goal: Implement the 6-worker parallel batch generator to evaluate all 10,000 positions of Corpus A at depth 10 MultiPV 3 with persistent worker reuse, 10s watchdog with `destroyForcibly()`, two-pass retry failure quarantine, snapshot isolation, atomic persistence, and completion receipt issuance.
  files: backend/src/test/kotlin/com/chessecho/research/Depth10MultiPvCorpusGenerator.kt, backend/src/test/kotlin/com/chessecho/research/Depth10MultiPvCorpusGenerationTest.kt, backend/src/test/resources/research/engine_evaluation_cache_d10_mpv3.json, backend/src/test/resources/research/engine_evaluation_failures_d10_mpv3.json, backend/src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete
  acceptance: `./gradlew test --tests "com.chessecho.research.Depth10MultiPvCorpusGenerationTest"` passes green, asserting receipt verification before loading, exactly 10,000 successful records in `engine_evaluation_cache_d10_mpv3.json`, zero unhandled worker exceptions, and atomic issuance of `engine_evaluation_cache_d10_mpv3.json.complete`.
  spec: docs/staging/specs/2026-11-06-depth-10-multipv-3-evaluation.md#9-experimental-integrity-failure-handling--reproducibility

- [x] T4: Factorial post-hoc score-difference filtering and candidate retrieval benchmark (12 conditions)
  goal: Build in-memory dynamic inverted indices across all 12 factorial conditions using Model A Summed Clamped aggregation, execute candidate retrieval for Q250 across budgets $N \in \{50, 80, 100, 200, 500, 1000\}$ against Depth-16 ground truth, and measure Recall@{10, 25, 40}, Top-{10, 25, 40} reference yield, yield@N, MRR, candidate pool exhaustion, and index posting statistics.
  files: backend/src/test/kotlin/com/chessecho/research/Depth10FactorialFilteringBenchmark.kt, backend/src/test/kotlin/com/chessecho/research/Depth10FactorialFilteringBenchmarkTest.kt
  acceptance: `./gradlew test --tests "com.chessecho.research.Depth10FactorialFilteringBenchmarkTest"` passes green, asserting receipt verification on cache load, zero process builder engine executions during filtering, and complete retrieval metric population across all 12 conditions and 6 budgets.
  spec: docs/staging/specs/2026-11-06-depth-10-multipv-3-evaluation.md#2-factorial-experimental-architecture--conditions

- [x] T5: Confirmatory statistical inference, interaction contrasts, and neighbourhood analysis
  goal: Execute the primary confirmatory paired sign-flip permutation test ($P=10,000$, finite-sample $(b+1)/(P+1)$, stratified by color) on Recall@10 at $N=200$, stratified paired bootstrap 95% CIs ($B=10,000$), query-level interaction contrasts ($\Delta_{\text{interaction}}$), and clustering neighbourhood analysis ($K \in \{10, 25, 40\}$: stability, D16 agreement, reciprocal reachability diagnostic), outputting the comprehensive results artifact.
  files: backend/src/test/kotlin/com/chessecho/research/Depth10StatisticalInferenceEvaluator.kt, backend/src/test/kotlin/com/chessecho/research/Depth10StatisticalInferenceTest.kt, backend/src/test/resources/research/depth10_factorial_filtering_results.json
  acceptance: `./gradlew test --tests "com.chessecho.research.Depth10StatisticalInferenceTest"` passes green, generating `depth10_factorial_filtering_results.json` matching §7.4.2 schema, verifying confirmatory p-value calculation, White/Black stratum sensitivity CIs, bootstrap interaction contrasts, and neighbourhood fidelity metrics.
  spec: docs/staging/specs/2026-11-06-depth-10-multipv-3-evaluation.md#5-statistical-inference--experimental-analysis

- [x] T6: Research report authoring and milestone checkpoint
  goal: Author the comprehensive experimental research report evaluating results against the 3-tier adoption matrix (§8.1), score filtering threshold selection framework (§8.2), and downstream graph launch warrant (§8.4), recording the provisional V1 research direction and git commit checkpoint.
  files: docs/research/issue-723-depth10-multipv3-factorial-report.md
  acceptance: `docs/research/issue-723-depth10-multipv3-factorial-report.md` exists on disk with complete empirical tables, decision outcome dispositions, and git diff assertion confirming zero edits outside `backend/src/test/` and `docs/research/`.
  spec: docs/staging/specs/2026-11-06-depth-10-multipv-3-evaluation.md#8-pre-registered-decision-framework
