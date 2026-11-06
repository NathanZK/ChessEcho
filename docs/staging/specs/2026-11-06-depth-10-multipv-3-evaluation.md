# Research Specification: Depth 10 MultiPV 3 Evaluation & Factorial Score-Difference Filtering

**Specification ID:** `SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-MULTIPV3`  
**Revision:** 4.0 (Planning-Ready Factorial Research Specification)  
**Date:** 2026-11-06  
**Status:** APPROVED RESEARCH SPECIFICATION (Ready for Execution Planning)  
**Parent / Baseline Research Issues:** [#723](https://github.com/NathanZK/ChessEcho/issues/723) (Depth 8 Dynamic Similarity), [#722](https://github.com/NathanZK/ChessEcho/issues/722) (Static Filtering Limits), [#721](https://github.com/NathanZK/ChessEcho/issues/721)  
**Target Repository:** [NathanZK/ChessEcho](https://github.com/NathanZK/ChessEcho)  
**Execution Worktree:** `implement_issue_702_praxis` (branch: `research/issue-722-combined-filtering-dynamic-similarity`)  

---

## Declarative Contract & Boundaries

```yaml
contract:    com.chessecho.research.Depth10MultiPv3Evaluation
topology:    single
invariants:
  - ZERO_PRODUCTION_CHANGES: Zero edits to backend/src/main/ or production controllers/services. Verified by git status assertion asserting zero changes outside backend/src/test/ and docs/research/.
  - IMMUTABLE_REFERENCE_DATA: Zero edits or recomputations to backend/src/test/resources/research/engine_evaluation_cache_d16_mpv1.json (10,252 records) or corpus_a.json (10,000 positions). Verified by SHA-256 integrity checksums.
  - IMMUTABLE_D8_BASELINE: Zero modification or re-generation of backend/src/test/resources/research/engine_evaluation_cache_d8_mpv3.json (10,000 records). D8 conditions strictly reuse this cache.
  - FACTORIAL_DESIGN: 2 search depths (D8, D10) x 5 score-difference thresholds (Unfiltered, 0.3, 0.5, 0.7, 1.0 pawns) = 10 primary factorial conditions, plus 2 Rank-1-only controls (12 conditions total).
  - STRICT_POST_HOC_FILTERING: All score-difference filtering conditions are executed strictly in memory from precomputed engine caches. Verified by asserting zero engine process invocations during filtering benchmarks.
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

## 1. Research Objectives, Hypotheses & Factorial Scope

### 1.1 Context & Motivation
GitHub Issue #723 established **Depth 8 MultiPV 3 (Condition C3 / MPV3_R13)** as the provisional operating baseline for ChessProbe V1 dynamic similarity:
- In symmetric candidate retrieval against fixed Depth-16 ground truth, D8 MPV3 achieved **18.20% Recall@10 at $N=200$** and **46.52% at $N=1000$**, with **0.0% candidate pool exhaustion**.
- D8 MPV3 demonstrated strong Pareto-efficiency over D8 MPV5: moving from MPV 3 to MPV 5 yielded only +0.28 pp recall (18.20% $\to$ 18.48%) while increasing engine search latency by 63% (37.9 ms $\to$ 62.0 ms) and tripling search node evaluations (45.7k $\to$ 122.3k).
- However, two fundamental questions remain before committing to a dynamic indexing architecture for downstream **Relaxed Mutual Nearest Neighbour (MNN) graph construction and Leiden clustering**:
  1. **Search Depth Scaling:** Does deepening nominal root search from Depth 8 to Depth 10 provide a meaningful candidate preservation gain that justifies a $\approx 2.5\times$ increase in engine search node evaluations?
  2. **MultiPV Noise Pruning:** MultiPV forces the engine to return secondary and tertiary variations even when they are severe tactical blunders. Does filtering secondary variations based on their evaluation loss relative to Rank 1 prune tactical noise, improve candidate precision, and reduce index document size without sacrificing target recall?
  3. **Interaction:** Does nominal Depth 10 interact with score-difference filtering differently than Depth 8? (e.g. are Depth-10 secondary lines deeper and more resilient to filtering than Depth-8 lines?).

### 1.2 Core Research Questions
1. **Factor 1 (Depth):** Does nominal Depth 10 outperform Depth 8 under identical score-difference thresholds in target candidate recovery (Recall@{10, 25, 40}) and top-$K$ neighbourhood fidelity?
2. **Factor 2 (Score-Difference Threshold):** Does filtering secondary MultiPV lines at thresholds $\theta \in \{0.3, 0.5, 0.7, 1.0\}$ pawns improve candidate pool precision and reduce index postings while preserving target recall relative to unfiltered MultiPV 3?
3. **Factor Interaction (Depth $\times$ Threshold):** Does search depth alter the optimal score-difference threshold?
4. **Clustering Suitability:** Which combination of depth and score threshold produces top-$K$ candidate neighbourhoods ($K \in \{10, 25, 40\}$) with the highest agreement with Depth-16 ground truth and the greatest reciprocal edge consistency for subsequent Relaxed Mutual KNN graph construction?

### 1.3 Pre-registered Empirical Hypotheses
1. **Hypothesis 1 (Main Effect of Depth):** Nominal Depth 10 Unfiltered achieves a statistically significant improvement on **BM25 Recall@10 at $N=200$** over Depth 8 Unfiltered, with a paired sign-flip permutation test $p_{\text{perm}} < 0.05$, a paired query-level stratified bootstrap 95% confidence interval lower bound strictly positive ($\Delta^*_{2.5\%} > 0.0$), and sample mean gain $\bar{\Delta} \ge \mathbf{+1.5\text{ percentage points}}$ (reaching $\ge \mathbf{19.70\%}$).
2. **Hypothesis 2 (Main Effect of Score-Difference Filtering):** Post-hoc score filtering at $\theta \in [0.5, 0.7]\text{ pawns}$ prunes at least **$15.0\%$ of total index postings** and reduces average document length ($\text{avgdl}$) by $\ge 15\%$, while preserving at least **$98.0\%$ of unfiltered target recall** at $N=200$ (relative recall loss $\le 2.0\%$) and increasing Top-25 and Top-40 reference yields.
3. **Hypothesis 3 (Calibrated Hardware Feasibility):** Under the actual 6-worker execution harness, the 50-position stratified timing pilot projects a full 10,000-position batch runtime $T_{\text{batch\_projected}} \le \mathbf{20.0\text{ minutes}}$ (with mean per-position latency $\bar{T}_{\text{pos}} \le 120\text{ ms}$ and $\text{P90} \le 300\text{ ms}$), well within our 60-minute hardware ceiling.
4. **Hypothesis 4 (Downstream Neighbourhood Agreement — Exploratory):** Top-$K$ candidate neighbourhoods ($K \in \{25, 40\}$) generated by Depth 10 exhibit higher agreement and Jaccard overlap with Depth-16 reference neighbourhoods than Depth 8. This hypothesis is strictly exploratory: it is evaluated descriptively and via stratified paired bootstrap 95% confidence intervals on the paired query-level differences in reference agreement ($\Delta \text{Agreement}_K = \text{Agreement}_K(\text{D10}) - \text{Agreement}_K(\text{D8})$) and reference Jaccard ($\Delta J_K(\text{system}, \text{D16}) = J_K(\text{D10}, \text{D16}) - J_K(\text{D8}, \text{D16})$), without confirmatory p-value hypothesis testing.

---

## 2. Factorial Experimental Architecture & Conditions

The experiment is structured as a **$2 \times 5$ factorial design** (2 search depths $\times$ 5 score-difference filtering thresholds), augmented with 2 Rank-1-only controls, yielding **12 evaluated conditions**.

### 2.1 Primary Factorial Conditions Matrix

| Condition ID | Search Depth | Score Threshold ($\theta$) | Variation Retention Rule (Centipawns & Mate Exceptions) | Engine Evaluation Source |
|---|---|---|---|---|
| **D8_UNFILTERED** | Nominal Depth 8 | Unfiltered | Retain ranks 1, 2, 3 unconditionally | Immutable cache: `d8_mpv3.json` |
| **D8_TH_0_3** | Nominal Depth 8 | $0.3\text{ pawns}$ ($30\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 30\text{ cp}$ (mate $\tau=0$ moves) | In-memory post hoc from `d8_mpv3.json` |
| **D8_TH_0_5** | Nominal Depth 8 | $0.5\text{ pawns}$ ($50\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 50\text{ cp}$ (mate $\tau=1$ move) | In-memory post hoc from `d8_mpv3.json` |
| **D8_TH_0_7** | Nominal Depth 8 | $0.7\text{ pawns}$ ($70\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 70\text{ cp}$ (mate $\tau=1$ move) | In-memory post hoc from `d8_mpv3.json` |
| **D8_TH_1_0** | Nominal Depth 8 | $1.0\text{ pawns}$ ($100\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 100\text{ cp}$ (mate $\tau=2$ moves) | In-memory post hoc from `d8_mpv3.json` |
| **D10_UNFILTERED** | Nominal Depth 10 | Unfiltered | Retain ranks 1, 2, 3 unconditionally | Generated cache: `d10_mpv3.json` |
| **D10_TH_0_3** | Nominal Depth 10 | $0.3\text{ pawns}$ ($30\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 30\text{ cp}$ (mate $\tau=0$ moves) | In-memory post hoc from `d10_mpv3.json` |
| **D10_TH_0_5** | Nominal Depth 10 | $0.5\text{ pawns}$ ($50\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 50\text{ cp}$ (mate $\tau=1$ move) | In-memory post hoc from `d10_mpv3.json` |
| **D10_TH_0_7** | Nominal Depth 10 | $0.7\text{ pawns}$ ($70\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 70\text{ cp}$ (mate $\tau=1$ move) | In-memory post hoc from `d10_mpv3.json` |
| **D10_TH_1_0** | Nominal Depth 10 | $1.0\text{ pawns}$ ($100\text{ cp}$) | Retain rank 1; rank $k \in \{2, 3\}$ if $\Delta_{\text{score}}(k) \le 100\text{ cp}$ (mate $\tau=2$ moves) | In-memory post hoc from `d10_mpv3.json` |
| **D8_RANK1_ONLY** | Nominal Depth 8 | Rank 1 alone | Retain rank 1 strictly (discard ranks 2 & 3) | In-memory post hoc from `d8_mpv3.json` |
| **D10_RANK1_ONLY** | Nominal Depth 10 | Rank 1 alone | Retain rank 1 strictly (discard ranks 2 & 3) | In-memory post hoc from `d10_mpv3.json` |

### 2.2 Mate-Score Source Verification & Filtering Mechanics

#### 2.2.1 Source-Verified Mate Encoding in Stockfish UCI
Source inspection of `Depth8EngineWorker.kt:407-420` confirms the exact UCI parse mechanics:
1. **Root-Player Perspective:** Stockfish UCI evaluations are reported strictly from the perspective of the side to move at the root position.
2. **Forced Winning Mate ($M > 0$):** `score mate M` (where $M \in \mathbb{Z}^+$ is the full-move count to checkmate) is mapped to centipawns via:
   $$\text{scoreCp} = 30,000 - M$$
   Faster winning mates produce strictly higher centipawn values ($M=1 \implies +29,999$; $M=5 \implies +29,995$).
3. **Forced Losing Mate ($M < 0$):** `score mate M` (where $M \in \mathbb{Z}^-$ and $|M|$ is the full-move count until the root player is checkmated) is mapped via:
   $$\text{scoreCp} = -30,000 - M = -30,000 + |M|$$
   Longer resistance produces strictly higher (less negative) values ($|M|=5 \implies -29,995$; $|M|=1 \implies -29,999$).
4. **Outcome Classification:**
   - `WINNING_MATE`: $\text{scoreCp} \ge 25,000$, with distance to mate $M = 30,000 - \text{scoreCp}$ full moves.
   - `LOSING_MATE`: $\text{scoreCp} \le -25,000$, with resistance distance $|M| = 30,000 + \text{scoreCp}$ full moves.
   - `POSITIONAL`: $-25,000 < \text{scoreCp} < 25,000$.

#### 2.2.2 Explicit Mate Move Tolerance ($\tau_{\text{mate}}(\theta)$) & Research Policy
In accordance with conservative research discipline, when Rank 1 is already a forced win, secondary variations are evaluated strictly by whether they also deliver checkmate within an acceptable integer move tolerance $\tau_{\text{mate}}(\theta)$:
- For $\theta = 0.3\text{ pawns}$: $\tau = 0$ moves (only exact equal-length mates: $M_k = M_1$).
- For $\theta = 0.5\text{ pawns}$: $\tau = 1$ move (winning: $M_k \le M_1 + 1$; losing: resistance loss $\le 1$ move).
- For $\theta = 0.7\text{ pawns}$: $\tau = 1$ move.
- For $\theta = 1.0\text{ pawns}$: $\tau = 2$ moves (winning: $M_k \le M_1 + 2$; losing: resistance loss $\le 2$ moves).

*Conservative Research Choice:* Forcing variations that do not deliver checkmate when Rank 1 is a forced win are discarded unconditionally. This prevents diluted or spurious tactical motifs from entering the document when the position is deterministically won.

#### 2.2.3 Branch-Exhaustive Variation Retention Logic
For secondary variations $k \in \{2, 3\}$:
- **Case A (Rank 1 is a winning mate, $\text{scoreCp}(1) \ge 25,000$):** Retain Rank $k$ if and only if Rank $k$ is also a winning mate ($\text{scoreCp}(k) \ge 25,000$) with move distance $M_k \le M_1 + \tau_{\text{mate}}(\theta)$. Any non-mating secondary line or losing mate is discarded unconditionally.
- **Case B (Rank 1 is NOT mate, but Rank $k$ blunders into mate, $\text{scoreCp}(k) \le -25,000$):** Discard Rank $k$ unconditionally.
- **Case C (Rank 1 is getting mated, $\text{scoreCp}(1) \le -25,000$):** Root player is lost. Rank 1 provides maximum resistance ($|M_1| \ge |M_k|$). The resistance lost by playing variation $k$ is $|M_1| - |M_k|$. Retain Rank $k$ if and only if Rank $k$ is also a losing mate ($\text{scoreCp}(k) \le -25,000$) and resistance lost is within tolerance:
  $$|M_1| - |M_k| \le \tau_{\text{mate}}(\theta)$$
  Blunders allowing faster checkmate ($|M_1| - |M_k| > \tau_{\text{mate}}(\theta)$) are discarded.
- **Case D (Rank 1 is getting mated, but Rank $k$ avoids mate, $\text{scoreCp}(k) > -25,000$):** Retain Rank $k$ unconditionally (superior line avoiding forced mate).
- **Case E (Standard positional centipawns, $|\text{scoreCp}(1)| < 25,000$ and $|\text{scoreCp}(k)| < 25,000$):** Retain Rank $k$ if and only if:
  $$\Delta_{\text{score}}(k) = \text{scoreCp}(1) - \text{scoreCp}(k) \le \theta \times 100\text{ cp}$$

#### 2.2.4 Source-Verified Token Aggregation Semantics across Retained Ranks
Source inspection of `Depth8EngineWorker.kt:352-366` (`aggregateModelA`) and `Depth8DynamicInvertedIndex.kt:55-72` (`extractAggregatedTokens`) establishes the exact mathematical semantics used to combine per-rank token maps into the final document token map:

1. **Aggregation Operation (Model A — Summed TF with Clamped Episode Flags):**
   For a position with retained rank set $\mathcal{R} \subseteq \{1, 2, 3\}$, the document token map $D$ is constructed by aggregating the per-rank maps $\{ \text{tokensByRank}[r] \}_{r \in \mathcal{R}}$ as follows:
   - **Non-Episode Dynamic Tokens:** For standard dynamic tokens (piece-square actions, tactical motifs, discovered attacks, quiet pawn pushes, etc.), weights are summed across all retained ranks where the token occurs:
     $$D(t) = \sum_{r \in \mathcal{R}} \text{tokensByRank}[r](t)$$
   - **Duplicate Episode Flags (Binary Clamping):** Episode-level state flags—identified by `t.startsWith("?")` (specifically `?px` [passed pawn], `?ox` [opposed passed pawn], `?+` [check], `?=` [equality], `?#` [mate], `?S` [stalemate])—represent categorical position properties rather than move frequencies. If an episode flag appears in multiple retained ranks, its aggregated weight is clamped to binary presence ($1.0$):
     $$D(t) = \min\left(1.0, \sum_{r \in \mathcal{R}} \text{tokensByRank}[r](t)\right) = 1.0$$
2. **Universal Uniformity across All 12 Experimental Conditions:**
   All 12 evaluated conditions execute this exact same Model A aggregation operation, differing strictly and solely in which ranks are admitted to the retained set $\mathcal{R}$:
   - **Unfiltered MultiPV 3 Baseline (`D8_UNFILTERED`, `D10_UNFILTERED`):** Retains all available ranks ($\mathcal{R} = \{1, 2, 3\}$ for positions with $\ge 3$ legal moves). All available ranks are aggregated via Model A.
   - **Score-Difference Filtering Conditions ($\theta \in \{0.3, 0.5, 0.7, 1.0\}\text{ pawns}$ for D8 and D10):** Rank 1 is retained unconditionally ($1 \in \mathcal{R}$). Secondary ranks $k \in \{2, 3\}$ are admitted to $\mathcal{R}$ if and only if they satisfy the score-difference and mate criteria defined in Section 2.2.3. The retained subset $\mathcal{R}$ is then aggregated via Model A.
   - **Rank-1-Only Controls (`D8_RANK1_ONLY`, `D10_RANK1_ONLY`):** Retains strictly Rank 1 ($\mathcal{R} = \{1\}$). Model A evaluated over a singleton rank trivially returns $\text{tokensByRank}[1]$ directly.
3. **Positions with $<3$ Legal Moves:** In Corpus A, exactly 94 positions have fewer than 3 legal moves (checkmates, stalemates, or 1-2 legal moves). When a position has $< 3$ principal variations, filtering operates strictly over the available variations without throwing exceptions or generating dummy lines.
4. **Defensive In-Memory Copying & Process Isolation:** During post-hoc filtering, `tokensByRank` maps are read immutably from cache records and aggregated into newly allocated `Map<String, Double>` instances. No in-place modification of cached DTOs or shared maps is permitted. All filtering conditions execute post-hoc in memory; zero engine subprocesses are launched during filtering benchmarks.

---

## 3. Retrieval Implementation & Downstream Graph Mechanics

### 3.1 Retrieval Implementation Verification: Empty Documents & Zero Scores
Source inspection of `Depth8DynamicInvertedIndex.kt:145-165` establishes the following verified engine behaviors:
1. **Zero-Score Candidate Omission:** The retrieval methods `retrieveBm25Candidates` and `retrieveTfidfCandidates` filter candidate positions via `if (score > 0.0) scored.add(...)`.
2. **Omission from Result Lists:** Documents with an empty token bag `{}` or zero term overlap with the query receive a score of $0.0$ and are **omitted entirely from the scored candidate list**. They are not returned with zero scores.
3. **Candidate Exhaustion Impact:** Candidate exhaustion is defined as $|C_N(q)| < N$. Because zero-score documents are omitted, candidate exhaustion directly measures how often the index runs out of positions with positive term overlap ($S > 0$). Pruning terms via aggressive score filtering increases candidate pool exhaustion if too many candidates lose all matching terms.
4. **Metric Terminology & Fixed-Denominator Semantics:** In conventional information retrieval, "precision at cutoff $K$" divides by the number of retrieved candidates $|C_K(q)|$. In our clustering candidate evaluation, the top-$K$ quality metrics utilize a fixed denominator $K \in \{10, 25, 40\}$:
   $$\text{Top-K reference yield}(q) = \frac{|C_{\min(K, N)}(q) \cap \text{TopK}_{\text{d16}}(q)|}{K}$$
   Because the denominator is fixed to $K$ even when candidate exhaustion occurs ($|C_{\min(K, N)}(q)| < K$), any missing or unfilled candidate slot is counted as an unsuccessful retrieval ($0$ target hits). To avoid misrepresenting this as conventional precision, these metrics are formally designated **`Top-10 reference yield`**, **`Top-25 reference yield`**, and **`Top-40 reference yield`** (evaluated at cutoff $K$ within candidate pool $C_N(q)$). Candidate pool exhaustion is tracked as an independent, non-confounded diagnostic metric.
5. **Receipt Enforcement for Downstream Retrieval:** Any downstream candidate indexing, retrieval benchmark, or test suite loading `engine_evaluation_cache_d10_mpv3.json` **MUST** first verify the existence and integrity of the transactional completion receipt `engine_evaluation_cache_d10_mpv3.json.complete` and assert that the file contains exactly 10,000 valid records. If the completion receipt is absent or if the cache contains fewer than 10,000 successful records, downstream loading is strictly aborted to prevent reading uncommitted periodic flush snapshots.

### 3.2 Extended Retrieval Metrics Suite
All metrics are evaluated across candidate budgets $N \in \{50, 80, 100, 200, 500, 1000\}$ on the exact 250 probe queries ($Q_{250}$):

1. **Recall@10:** $|C_N(q) \cap \text{Top10}_{\text{d16}}(q)| / 10.0$ (Primary continuity metric with Issues #722 & #723).
2. **Recall@25:** $|C_N(q) \cap \text{Top25}_{\text{d16}}(q)| / 25.0$ (Intermediate candidate preservation metric).
3. **Recall@40:** $|C_N(q) \cap \text{Top40}_{\text{d16}}(q)| / 40.0$ (Wide candidate preservation metric for dense clustering).
4. **Top-10 reference yield:** Fixed denominator 10: $|C_{\min(10, N)}(q) \cap \text{Top10}_{\text{d16}}(q)| / 10.0$ for budgets $N \ge 10$. Missing candidate slots count as unsuccessful retrievals.
5. **Top-25 reference yield:** Fixed denominator 25: $|C_{\min(25, N)}(q) \cap \text{Top25}_{\text{d16}}(q)| / 25.0$ for budgets $N \ge 25$. Missing candidate slots count as unsuccessful retrievals.
6. **Top-40 reference yield:** Fixed denominator 40: $|C_{\min(40, N)}(q) \cap \text{Top40}_{\text{d16}}(q)| / 40.0$ for budgets $N \ge 40$. Missing candidate slots count as unsuccessful retrievals.
7. **Top-10 reference yield@N:** Density of ground-truth Top-10 targets within the full retrieved pool $C_N(q)$:
   $$\text{Top10Yield@N}(q) = \begin{cases} \frac{|C_N(q) \cap \text{Top10}_{\text{d16}}(q)|}{\min(N, |C_N(q)|)} & \text{if } |C_N(q)| > 0 \\ 0.0 & \text{if } |C_N(q)| = 0 \end{cases}$$
8. **Mean Reciprocal Rank (MRR):**
   - $\text{MRR@N\_top1}$: Reciprocal rank ($1/\text{rank}$) of the #1 reference neighbour $c_1^*(q)$ in $C_N(q)$ ($0.0$ if absent).
   - $\text{MRR@N\_firstRef}$: Reciprocal rank ($1/\text{rank}$) of the first retrieved target from $\text{Top10}_{\text{d16}}(q)$ present in $C_N(q)$ ($0.0$ if absent).
9. **Candidate Pool Exhaustion Rate (%):** Proportion of queries where $|C_N(q)| < N$.
10. **Unique Candidates Retrieved:** Distinct candidate UUIDs across all 250 pools.
11. **Index Statistics:** Mean document length ($\text{avgdl}$), total non-zero postings, posting reduction percentage relative to baseline, and JVM heap footprint of postings in megabytes.

### 3.3 Reference Neighbourhood Ground Truth
Reference rankings are generated via `DynamicReferenceRankingEvaluator` using the immutable `engine_evaluation_cache_d16_mpv1.json` (10,252 records) over Corpus A ($M=10,000$).
For each query $q \in Q_{250}$:
- $\text{Top10}_{\text{d16}}(q)$: The 10 corpus positions with highest Robertson-Spärck Jones BM25 score against $q$.
- $\text{Top25}_{\text{d16}}(q)$: The 25 corpus positions with highest BM25 score against $q$.
- $\text{Top40}_{\text{d16}}(q)$: The 40 corpus positions with highest BM25 score against $q$.
All references enforce identical same-side-to-move filtering and self-exclusion ($q \notin \text{TopK}_{\text{d16}}(q)$).

---

## 4. Clustering-Oriented Neighbourhood Analysis ($K \in \{10, 25, 40\}$)

### 4.1 Sample-Level Reciprocal-Neighbour Diagnostic Methodology & Limitations
To assess representation suitability for downstream Relaxed Mutual KNN graph construction without executing full-graph generation, we evaluate top-$K$ candidate neighbourhoods ($K \in \{10, 25, 40\}$) constructed from candidate pools ($N=1000$):

1. **Verification of Q250 and Candidate Universe Symmetry:**
   - **Corpus Containment:** Source verification of `Depth8MultiPvRetrievalBenchmarkTest.kt:66-68` confirms that $Q_{250}$ is sampled directly from `corpusDocs` via `corpusDocs.shuffled(Random(42L)).take(250)`. Therefore, $Q_{250} \subset \text{Corpus A}$ holds unconditionally.
   - **Reverse Index Eligibility:** Because every probe query belongs to Corpus A, every probe query $q$ is present in the candidate index and is eligible to be retrieved when candidate $v$ is searched against the corpus.
   - **Filter Symmetry:** In `Depth8DynamicInvertedIndex.kt`, same-side-to-move filtering (`cand.sideToMove == query.sideToMove`) and self-exclusion (`cand.canonicalFen != query.canonicalFen`) are mathematically symmetric relations between any pair $(u, v)$.
2. **Reverse-Search Procedure:**
   For each probe query $q \in Q_{250}$ and each retrieved neighbour $v \in N_K^{\text{system}}(q) \subset C_{1000}(q)$:
   - Candidate $v$'s cached dynamic token bag is queried against the in-memory inverted index of Corpus A to retrieve $v$'s top $\lfloor \alpha K \rfloor$ nearest neighbours in Corpus A, denoted $N_{\lfloor \alpha K \rfloor}^{\text{system}}(v)$ (with self-exclusion $v \notin N(v)$).
   - Reciprocal reachability is verified if $q \in N_{\lfloor \alpha K \rfloor}^{\text{system}}(v)$.
   - Measure sample reciprocal preservation rate across all $250 \times K$ directed edges:
     $$\text{ReciprocalPreservation}(K, \alpha) = \frac{1}{|Q_{250}| \times K} \sum_{q \in Q_{250}} \sum_{v \in N_K(q)} \mathbb{I}\left( q \in N_{\lfloor \alpha K \rfloor}^{\text{system}}(v) \right)$$
     evaluated for exploratory diagnostic neighbourhood size multipliers $\alpha = 1.0$ (probing edge reversibility at strict $1.0\times$ scale) and $\alpha = 1.5$ (probing edge reversibility at relaxed $1.5\times$ scale).
3. **Explicit Diagnostic Classification & Methodological Guard:**
   - **Diagnostic Approximation of Edge Reversibility:** This reverse-search procedure probes candidate reachability strictly for edges incident to the 250 sample probe queries $Q_{250}$ ($250 \times 40 = 10,000$ in-memory BM25 index lookups, executing in $<2.5\text{ s}$).
   - **Distinction from Production Relaxed MNN:** In the full production graph builder (`RelaxedMnnGraphBuilder.kt`), the Relaxed MNN rule operates globally across all $M=10,000$ corpus nodes, computing mutual nearest-neighbour edges, degree bounds, dynamic distance weighting, and edge sparsification.
   - **Scope Guard:** This diagnostic does **NOT** reproduce the production edge-construction rule, construct the complete $10,000 \times 10,000$ corpus graph, or validate/partition the full corpus graph. It serves strictly as a sample-level diagnostic approximation of edge reciprocity to evaluate whether dynamic token representations support reversible neighbourhoods prior to a dedicated graph validation study.

### 4.2 Additional Neighbourhood Fidelity Metrics
We evaluate candidate neighbourhoods along two strictly distinct axes: (A) inter-system stability between Depth 8 and Depth 10, and (B) fidelity/agreement with Depth-16 reference ground truth.

#### 4.2.1 Inter-System Stability (Depth 8 vs Depth 10)
1. **Neighbourhood Intersection Size:** $\text{Intersect}_K(\text{D8}, \text{D10}) = |N_K^{\text{D8}}(q) \cap N_K^{\text{D10}}(q)|$.
2. **Inter-System Jaccard Overlap:**
   $$J_K(\text{D8}, \text{D10}) = \frac{|N_K^{\text{D8}}(q) \cap N_K^{\text{D10}}(q)|}{|N_K^{\text{D8}}(q) \cup N_K^{\text{D10}}(q)|}$$
3. **Mean Rank Displacement of Shared Neighbours:**
   $$\text{RankDisplacement}_K = \begin{cases} \frac{1}{|S|} \sum_{v \in S} |\text{rank}_{\text{D10}}(v) - \text{rank}_{\text{D8}}(v)| & \text{if } |S| > 0 \\ \text{NaN} & \text{if } |S| = 0 \end{cases}$$
   where $S = N_K^{\text{D8}}(q) \cap N_K^{\text{D10}}(q)$. If $|S| = 0$, the empty-intersection case is recorded and excluded from the mean.

#### 4.2.2 Reference Neighbourhood Fidelity (System vs Depth 16 Ground Truth)
1. **Reference Agreement Fraction:**
   $$\text{Agreement}_K(\text{system}) = \frac{|N_K^{\text{system}}(q) \cap N_K^{\text{D16}}(q)|}{K}$$
   Normalizes intersection size strictly by neighbourhood size $K$ (measuring reference recall within top-$K$ candidates).
2. **Reference Jaccard Overlap:**
   $$J_K(\text{system}, \text{D16}) = \frac{|N_K^{\text{system}}(q) \cap N_K^{\text{D16}}(q)|}{|N_K^{\text{system}}(q) \cup N_K^{\text{D16}}(q)|}$$
   Normalizes intersection size by union size $|N_K^{\text{system}}(q) \cup N_K^{\text{D16}}(q)| = 2K - |N_K^{\text{system}}(q) \cap N_K^{\text{D16}}(q)|$, measuring overall set similarity against ground truth.

#### 4.2.3 Evaluation Protocol for Hypothesis 4
- Hypothesis 4 is evaluated **descriptively** across $K \in \{10, 25, 40\}$.
- Effect-size uncertainty is estimated via stratified paired bootstrap 95% confidence intervals ($B=10,000$, seed `Random(42L)`) on the paired query-level differences in reference agreement:
  $$\Delta \text{Agreement}_K = \text{Agreement}_K(\text{D10}) - \text{Agreement}_K(\text{D8})$$
  and paired differences in reference Jaccard overlap:
  $$\Delta J_K(\text{system}, \text{D16}) = J_K(\text{D10}, \text{D16}) - J_K(\text{D8}, \text{D16})$$
- No confirmatory p-value hypothesis test or formal significance claim is made for Hypothesis 4.

---

## 5. Statistical Inference & Experimental Analysis

### 5.1 Pre-registered Confirmatory Comparison vs Exploratory Status
1. **Sole Pre-registered Primary Confirmatory Comparison:**
   $$\Delta_{\text{primary}} = \text{Recall@10}_{\text{D10\_UNFILTERED}}(N=200) - \text{Recall@10}_{\text{D8\_UNFILTERED}}(N=200)$$
2. **Exploratory Status of Threshold Comparisons:**
   Selecting the "best" score threshold $\theta^*$ and evaluating it on the exact same 250 queries ($Q_{250}$) introduces selection bias (overfitting). Therefore, all comparisons involving post-hoc filtering thresholds (including $\Delta_{\text{filtered}}$) are formally classified as **exploratory**. They provide descriptive trade-off curves (recall vs precision vs index size) rather than confirmatory hypothesis tests.
3. **Factorial Interaction Analysis (Depth $\times$ Threshold):**
   - **Methodological Distinction:** While the experiment utilizes a balanced $2 \times 5$ factorial structure, factorial structure alone does **not** automatically establish or confirm an interaction effect between search depth and score filtering.
   - **Descriptive Profile Analysis:** We primarily evaluate interaction descriptively via condition response profiles across filtering thresholds $\theta \in \{\text{Unfiltered}, 0.3, 0.5, 0.7, 1.0\}\text{ pawns}$. Specifically, we examine whether the Recall@10, Top-25 reference yield, and target yield curves across $\theta$ run parallel between Depth 8 and Depth 10 or exhibit systematic divergence/convergence.
   - **Exploratory Interaction Contrasts & Difference-in-Differences:**
     Query-level difference-in-differences (interaction contrast) is calculated for each threshold $\theta$:
     $$\Delta_{\text{interaction}}(q_i; \theta) = \left[ Y_{\text{D10},\theta}(q_i) - Y_{\text{D10},\text{Unfiltered}}(q_i) \right] - \left[ Y_{\text{D8},\theta}(q_i) - Y_{\text{D8},\text{Unfiltered}}(q_i) \right]$$
     summarized with stratified paired bootstrap 95% confidence intervals across the 250 queries.
   - **Exploratory Repeated-Measures Linear Mixed-Effects Model & Methodological Qualification:**
     - We formulate an exploratory two-way repeated-measures linear mixed-effects model on query-level scores:
       $$Y_{ijk} = \mu + \alpha_j + \beta_k + (\alpha\beta)_{jk} + u_i + \epsilon_{ijk}$$
       where $\alpha_j$ is the fixed depth factor ($j \in \{\text{D8}, \text{D10}\}$), $\beta_k$ is the fixed threshold factor ($k \in \{1..5\}$), $u_i \sim \mathcal{N}(0, \sigma_u^2)$ is the random query intercept ($i=1..250$), and $(\alpha\beta)_{jk}$ is the fixed interaction term.
     - **Bounded Methodological Qualification (Gaussian Assumptions):** Query-level retrieval metrics (such as Recall@10 and Top-K reference yields) are discrete (taking values in $\{0/K, 1/K, \dots, K/K\}$) and bounded on $[0, 1]$, which can create floor/ceiling compressions and non-normal residuals. Therefore, standard Gaussian linear mixed-effects model assumptions (normality of residuals $\epsilon_{ijk} \sim \mathcal{N}(0, \sigma^2)$, normality of random effects $u_i \sim \mathcal{N}(0, \sigma_u^2)$, and homoscedasticity across factor cells) must be formally checked through residual diagnostics (Q-Q plots, Shapiro-Wilk test on residuals, and residual vs fitted value plots).
     - **Violation & Fallback Policy:** If residual diagnostics indicate material violations of normality or homoscedasticity, the linear mixed-effects model is reported as **unsuitable for inferential interpretation**, and the study relies strictly on the non-parametric query-level paired bootstrap interaction contrasts ($\Delta_{\text{interaction}}(q_i; \theta)$) and descriptive condition response profiles.
     - **In-Engine Test Scope vs Offline Statistical Modeling:** The test harness executing in `backend/src/test/` directly implements and serializes the non-parametric query-level paired bootstrap interaction contrasts ($\Delta_{\text{interaction}}(q_i; \theta)$) using `Random(42L)` without external library dependencies. The repeated-measures linear mixed-effects model is formulated as an optional offline post-hoc specification (to be computed via external tools like R `lme4` or Python `statsmodels` if query-level raw scores are exported). In-engine benchmark acceptance is determined solely by the pre-registered non-parametric bootstrap contrasts.
   - **Zero Confirmatory Interaction Claims:** All interaction analyses, contrasts, and model $p$-values are strictly exploratory; no confirmatory hypothesis test or claim of statistical significance is pre-registered for factor interaction.

### 5.2 Statistical Inference Protocol
For the primary confirmatory comparison ($\Delta_{\text{primary}}$):
1. **Paired Sign-Flip Permutation Test & Inference Contract:**
   - **Null Hypothesis & Symmetry Assumption:** Under the null hypothesis $H_0: \Delta_i \stackrel{d}{=} -\Delta_i$, the paired sign-flip permutation test strictly assumes that the conditional distribution of query-level differences $\Delta_i = Y_{\text{D10}}(q_i) - Y_{\text{D8}}(q_i)$ is **symmetric about zero** given the observed absolute magnitudes $|\Delta_i|$. A zero population mean alone ($\mu_\Delta = 0$) does **not** establish exchangeability under sign reflection if the underlying difference distribution is skewed or heavy-tailed.
   - **Inference Framing:** The sign-flip permutation test is therefore formally framed as testing the null hypothesis of conditional symmetry about zero ($H_0: \text{distribution of } \Delta_i \text{ is symmetric about } 0$).
   - **Stratified Permutation Execution:**
     - Execute $P = 10,000$ Monte Carlo sign-flip permutations with deterministic seed `Random(42L)`.
     - Permutations are performed **independently within strata**: sign flips are assigned independently across the White query stratum ($n_W = 139$) and the Black query stratum ($n_B = 111$) to preserve strata marginals.
     - **Deterministic Query Traversal Order:** Queries in $Q_{250}$ are traversed in canonical order (sorted by `canonicalFen`) within each stratum before assigning signs from `Random(42L)` to ensure 100% bitwise reproducible sign configurations across environments.
     - In each permutation $p$, assign an independent random sign $s_i \in \{-1, +1\}$ with $P(s_i = +1) = 0.5$ to each query difference $\Delta_i$.
     - Calculate the permutation mean:
       $$\bar{\Delta}^{(p)} = \frac{1}{250} \sum_{i=1}^{250} s_i \Delta_i$$
   - **Finite-Sample Monte Carlo P-Value:**
     Because $P = 10,000$ samples are drawn from the $2^{250}$ possible sign configurations, the result is a **Monte Carlo estimate** of the permutation p-value (not an exact enumeration). Applying the standard unbiased finite-sample correction:
     $$p_{\text{perm}} = \frac{b + 1}{P + 1} = \frac{1 + \sum_{p=1}^P \mathbb{I}\left( |\bar{\Delta}^{(p)}| \ge |\bar{\Delta}_{\text{obs}}| \right)}{P + 1}$$
     where $b$ is the number of sampled permutations satisfying the two-sided extremeness rule $|\bar{\Delta}^{(p)}| \ge |\bar{\Delta}_{\text{obs}}|$.
   - Confirmatory statistical significance requires $p_{\text{perm}} < 0.05$.
2. **Stratified Paired Bootstrap Confidence Intervals (Primary Effect-Size Uncertainty):**
   - Because the sign-flip permutation test requires conditional symmetry about zero, the **stratified paired bootstrap 95% confidence interval** serves as the **primary effect-size uncertainty estimate** for the population mean gain $\mu_\Delta$, as it requires no distributional symmetry assumptions.
   - Execute $B = 10,000$ paired bootstrap resamples with seed `Random(42L)`.
   - **Stratified Resampling:** Each bootstrap resample draws 139 queries with replacement from the White stratum ($n_W = 139$) and 111 queries with replacement from the Black stratum ($n_B = 111$).
   - **Percentile Selection Rule:** For $B = 10,000$ sorted bootstrap sample means, the 95% confidence interval bounds are extracted via standard 0-indexed integer ranks: lower bound at index $250$ ($\lfloor 0.025 \times B \rfloor$) and upper bound at index $9750$ ($\lfloor 0.975 \times B \rfloor$).
   - Construct the two-sided **95% bootstrap percentile confidence interval**: $[\bar{\Delta}^*_{\text{2.5\%}}, \bar{\Delta}^*_{\text{97.5\%}}]$.
   - Confirmatory statistical significance requires the lower bound $\bar{\Delta}^*_{\text{2.5\%}} > 0.0$.
   - Construct the two-sided **95% bootstrap percentile confidence interval**: $[\bar{\Delta}^*_{\text{2.5\%}}, \bar{\Delta}^*_{\text{97.5\%}}]$.
   - Confirmatory statistical significance requires the lower bound $\bar{\Delta}^*_{\text{2.5\%}} > 0.0$.
3. **Stratified Sensitivity Analysis:** Independent bootstrap CIs are also reported separately for the White stratum and Black stratum to verify balanced retrieval gains across sides to move.

---

## 6. Computational Feasibility & Calibrated 6-Worker Timing Pilot

### 6.1 Calibration & Reclassification of Historical Runtimes
In Issue #723, the execution log recorded that generating **all 30,000 evaluations** (10,000 for MPV1, 10,000 for MPV3, 10,000 for MPV5) completed in **6 minutes 39 seconds** ($399\text{ seconds}$).
- **Observed 6-Worker Throughput:** $30,000 / 399\text{ s} \approx \mathbf{75.2\text{ evaluations / second}}$ across the pool ($\approx 12.5\text{ evals/s/worker}$).
- **Historical Estimate Reclassification:** The single-batch figure of $\approx 133\text{ seconds}$ is an idealized pro-rata throughput reference ($399 / 3$), not an observed individually timed MPV3 batch runtime. The actual D10 MPV3 batch runtime will be determined directly by the calibrated 50-position pilot.

#### Straggler & Barrier Overhead Analysis
In `Depth8MultiPvCorpusGenerator.kt`, work is dispatched in chunks of size $W=6$ with a barrier wait (`for (f in futures) f.get()`).
This introduces three real-world overhead sources:
1. **Chunk Barrier Straggler Effect:** Chunk duration is governed by $\max(T_1, \dots, T_6)$ rather than the mean.
2. **IPC Pipe Contention:** Concurrent stdout writes from 6 Stockfish processes.
3. **Periodic Disk Serialization:** Flushing JSON caches every 1,000 positions.

### 6.2 Redesigned 50-Position Pilot Specification
1. **Deterministic Sampling:** 50 stratified positions from Corpus A (`Random(42L)`): 15 early-game ($\le 12$ plies), 25 middle-game ($13-40$ plies), 10 late-game ($> 40$ plies), pre-filtered via `Depth8CacheKeyGenerator.isSupportedByEngine` and pre-sorted by `canonicalFen`.
2. **Per-Worker Warm-up Procedure:** Exactly 6 untimed dummy positions are dispatched across the 6 workers (at least 1 dedicated evaluation per worker) before starting the pilot timing clock, ensuring every worker process initializes UCI options, warms JIT paths, and allocates engine memory buffers.
3. **Execution & Primary Worker Balance Metrics:**
   Execute 50 positions through `Depth8MultiPvCorpusGenerator` using 6 persistent workers (`configuredMultiPv = 3`, `nominalDepth = 10`). Measure:
   - Tasks completed per worker ($c_i$ for $i=1..6$).
   - Total worker busy time (ms): $\text{busyTimeMs}_i = \sum_{p \in \text{tasks}_i} T_{\text{pos\_ms}}(p)$.
   - Per-worker mean evaluation latency (ms): $\bar{T}_i = \text{busyTimeMs}_i / c_i$.
   - Worker idle time (ms): $\text{idleTimeMs}_i = (T_{\text{pilot\_wall}} \times 1,000\text{ ms}) - \text{busyTimeMs}_i$.
   - Overall pilot wall-clock time: $T_{\text{pilot\_wall}}$ (in seconds).
   - Per-position latency distribution: Min, median, mean ($\bar{T}_{\text{pos}}$), P90, and max.
4. **Calibrated Batch Projection:**
   $$T_{\text{batch\_projected}} = 200 \times T_{\text{pilot\_wall}}\text{ seconds} = \frac{200 \times T_{\text{pilot\_wall}}}{60}\text{ minutes}$$

### 6.3 Feasibility Gate Thresholds & Conflict Resolution

| Gate Level | Pilot Wall-Clock ($T_{\text{pilot\_wall}}$) | Projected Full Batch ($T_{\text{batch\_projected}}$) | Per-Position P90 Latency | Mean Latency ($\bar{T}_{\text{pos}}$) | Operational Action |
|---|---|---|---|---|---|
| **PASS** | $\le \mathbf{6.0\text{ seconds}}$ | $\le \mathbf{20.0\text{ minutes}}$ | $\le \mathbf{300\text{ ms}}$ | $\le \mathbf{120\text{ ms}}$ | Approved to execute full batch. |
| **CONDITIONAL / REVIEW** | $\mathbf{6.0\text{ s}} < T \le \mathbf{18.0\text{ s}}$ | $\mathbf{20.0\text{ min}} < T \le \mathbf{60.0\text{ min}}$ | $\mathbf{300\text{ ms}} < \text{P90} \le \mathbf{600\text{ ms}}$ | $\mathbf{120\text{ ms}} < \bar{T} \le \mathbf{250\text{ ms}}$ | Execution Paused for worker load audit. |
| **FAIL** | $> \mathbf{18.0\text{ seconds}}$ | $> \mathbf{60.0\text{ minutes}}$ | $> \mathbf{600\text{ ms}}$ | $> \mathbf{250\text{ ms}}$ | Hard Gate Breached. Abort D10 batch. |

*Conflict Precedence Rule:* Gate status is resolved as:
$$\text{GateStatus} = \max\left( \text{status}(T_{\text{pilot\_wall}}), \text{status}(\text{P90}), \text{status}(\bar{T}_{\text{pos}}) \right)$$
under ordering $\text{FAIL} > \text{CONDITIONAL} > \text{PASS}$. If any metric is FAIL, the gate is FAIL. If any is CONDITIONAL and none is FAIL, the gate is CONDITIONAL. PASS requires all metrics to satisfy PASS.

---

## 7. Cache Identity, Data Contract & Artifact Schemas

### 7.1 Dedicated D10 Cache File & Container Schema
`backend/src/test/resources/research/engine_evaluation_cache_d10_mpv3.json`
- **Root Container Schema:** `Map<String, Depth8CachedEngineRecord>` mapping 64-character hex SHA-256 digests to cached engine records.

### 7.2 Exact 15-Parameter SHA-256 Preimage
Each cached record is uniquely identified by the SHA-256 hex digest of the 15-parameter preimage string:
```text
engine=Stockfish 19:binHash=<binSha256>:depth=10:multipv=3:threads=1:hash=64:ponder=false:syzygy=none:analyseMode=true:hashPolicy=clearHash:ext=bounded_pv:extLimits=d10_n5000_p10:extTimeoutMs=10000:tokenVersion=bizjak_v1:fen=<normalizedFen>
```
- `depth`: Explicitly passed as `10`.
- `multipv`: Fixed at `3`.
- `extLimits`: Matches `Depth8EngineWorker.runHorizonSearch` command `d10_n5000_p10`.
- `binHash`: Fixed SHA-256 of the Stockfish 19 binary (`dc2f18c34ae962dff591b66147d220ec06e61d756b93d8a4f5e04fd8e55c251f`).

### 7.3 Illustrative Cache Record Schema (Structural Template Only)
> [!IMPORTANT]
> The JSON snippet below illustrates structural field hierarchy and internal consistency with MultiPV 3. It contains non-empirical placeholder values and must not be interpreted as experimental output.

```json
{
  "canonicalFen": "<placeholder_canonical_fen_4_fields>",
  "normalizedFen": "<placeholder_normalized_fen_6_fields_0_1>",
  "depth": 10,
  "multiPv": 3,
  "bestMove": "<placeholder_best_move_rank1>",
  "scoreCp": 0,
  "principalVariations": [
    {
      "rank": 1,
      "scoreCp": 0,
      "moves": ["<m1>", "<m2>", "<m3>", "<m4>", "<ext1>"],
      "nominalDepth": 10,
      "nominalMoves": ["<m1>", "<m2>", "<m3>", "<m4>"],
      "extensionMoves": ["<ext1>"],
      "terminationReason": "<QUIET_STOP|TERMINAL|PLY_LIMIT|NODE_LIMIT|TIMEOUT>",
      "nominalNodes": null,
      "extensionNodes": null,
      "totalNodes": null
    },
    {
      "rank": 2,
      "scoreCp": 0,
      "moves": ["<alt_m1>", "<alt_m2>"],
      "nominalDepth": 10,
      "nominalMoves": ["<alt_m1>", "<alt_m2>"],
      "extensionMoves": [],
      "terminationReason": "<QUIET_STOP|TERMINAL|PLY_LIMIT|NODE_LIMIT|TIMEOUT>",
      "nominalNodes": null,
      "extensionNodes": null,
      "totalNodes": null
    },
    {
      "rank": 3,
      "scoreCp": 0,
      "moves": ["<alt3_m1>", "<alt3_m2>"],
      "nominalDepth": 10,
      "nominalMoves": ["<alt3_m1>", "<alt3_m2>"],
      "extensionMoves": [],
      "terminationReason": "<QUIET_STOP|TERMINAL|PLY_LIMIT|NODE_LIMIT|TIMEOUT>",
      "nominalNodes": null,
      "extensionNodes": null,
      "totalNodes": null
    }
  ],
  "dynamicTokens": {
    "<token_a>": 1.0,
    "<token_b>": 1.0
  },
  "tokensByRank": {
    "1": { "<token_a>": 1.0 },
    "2": { "<token_b>": 1.0 },
    "3": { "<token_a>": 1.0 }
  },
  "elapsedMs": 0,
  "timedOut": false
}
```

### 7.4 Artifact JSON Schemas
1. **Timing Pilot Artifact (`depth10_multipv3_timing_pilot_results.json`):**
   ```json
   {
     "metadata": {
       "generatedAt": "ISO-8601 string",
       "sampleCount": 50,
       "workerCount": 6,
       "stockfishVersion": "Stockfish 19",
       "stockfishBinarySha256": "string",
       "status": "PASS | CONDITIONAL | FAIL"
     },
     "feasibilitySummary": {
       "measuredWallClockSeconds": 0.0,
       "projectedBatchMinutes": 0.0,
       "meanLatencyMs": 0.0,
       "p90LatencyMs": 0.0,
       "gateStatus": "PASS | CONDITIONAL | FAIL"
     },
     "workerDiagnostics": {
       "tasksCompletedPerWorker": { "w1": 0, "w2": 0, "w3": 0, "w4": 0, "w5": 0, "w6": 0 },
       "busyTimeMsPerWorker": { "w1": 0.0, "w2": 0.0, "w3": 0.0, "w4": 0.0, "w5": 0.0, "w6": 0.0 },
       "idleTimeMsPerWorker": { "w1": 0.0, "w2": 0.0, "w3": 0.0, "w4": 0.0, "w5": 0.0, "w6": 0.0 },
       "meanLatencyMsPerWorker": { "w1": 0.0, "w2": 0.0, "w3": 0.0, "w4": 0.0, "w5": 0.0, "w6": 0.0 }
     },
     "latencyDistribution": {
       "minMs": 0.0,
       "medianMs": 0.0,
       "meanMs": 0.0,
       "p90Ms": 0.0,
       "maxMs": 0.0
     }
   }
   ```
2. **Factorial Filtering Artifact (`depth10_factorial_filtering_results.json`):**
   ```json
   {
     "metadata": {
       "experimentId": "EXP-ISSUE-723-DEPTH10-FACTORIAL",
       "timestamp": "ISO-8601 string",
       "corpusSize": 10000,
       "queryCount": 250,
       "budgets": [50, 80, 100, 200, 500, 1000],
       "conditions": ["D8_UNFILTERED", "D8_TH_0_3", "D8_TH_0_5", "D8_TH_0_7", "D8_TH_1_0", "D10_UNFILTERED", "D10_TH_0_3", "D10_TH_0_5", "D10_TH_0_7", "D10_TH_1_0", "D8_RANK1_ONLY", "D10_RANK1_ONLY"]
     },
     "conditions": {
       "<conditionId>": {
         "bm25": {
           "<budgetKey (N=50|N=80|N=100|N=200|N=500|N=1000)>": {
             "recallAt10": 0.0,
             "recallAt25": 0.0,
             "recallAt40": 0.0,
             "top10Yield": 0.0,
             "top25Yield": 0.0,
             "top40Yield": 0.0,
             "top10YieldAtN": 0.0,
             "mrrTop1": 0.0,
             "mrrFirstRef": 0.0,
             "exhaustionRate": 0.0,
             "uniqueCandidates": 0
           }
         },
         "indexStats": {
           "avgdl": 0.0,
           "totalPostings": 0,
           "postingReductionPercent": 0.0,
           "jvmHeapFootprintMb": 0.0
         },
         "neighbourhoodMetrics": {
           "K=10": { "agreementD16": 0.0, "jaccardD16": 0.0, "jaccardD8": 0.0, "intersectD8D10": 0, "rankDisplacementD8D10": 0.0, "reciprocalMnnStrict": 0.0, "reciprocalMnnRelaxed": 0.0 },
           "K=25": { "agreementD16": 0.0, "jaccardD16": 0.0, "jaccardD8": 0.0, "intersectD8D10": 0, "rankDisplacementD8D10": 0.0, "reciprocalMnnStrict": 0.0, "reciprocalMnnRelaxed": 0.0 },
           "K=40": { "agreementD16": 0.0, "jaccardD16": 0.0, "jaccardD8": 0.0, "intersectD8D10": 0, "rankDisplacementD8D10": 0.0, "reciprocalMnnStrict": 0.0, "reciprocalMnnRelaxed": 0.0 }
         }
       }
     },
     "confirmatoryInference": {
       "primaryComparison": {
         "comparison": "D10_UNFILTERED vs D8_UNFILTERED",
         "meanDeltaRecall10_N200": 0.0,
         "permutationTwoSidedPValue": 0.0,
         "ci95Lower": 0.0,
         "ci95Upper": 0.0,
         "statisticallySignificant": false
       }
     }
   }
   ```

3. **Failure Quarantine Artifact (`engine_evaluation_failures_d10_mpv3.json`):**
   ```json
   {
     "metadata": {
       "experimentId": "EXP-ISSUE-723-DEPTH10-FAILURES",
       "generatedAt": "ISO-8601 string",
       "failedCount": 0
     },
     "failures": [
       {
         "canonicalFen": "string",
         "failed": true,
         "timedOut": false,
         "scoreCp": null,
         "retryCount": 3,
         "errorReason": "string",
         "elapsedMs": 0
       }
     ]
   }
   ```

4. **Completion Receipt Metadata (`engine_evaluation_cache_d10_mpv3.json.complete`):**
   ```json
   {
     "targetFile": "engine_evaluation_cache_d10_mpv3.json",
     "sha256": "64-hexadecimal SHA-256 string",
     "recordCount": 10000,
     "generatedAt": "ISO-8601 string",
     "status": "COMPLETE"
   }
   ```

*Note on Metric Scale:* All retrieval recall, yield, and exhaustion metrics are recorded on a percentage scale ($0.0 - 100.0$) consistent with Issue #723 reporting conventions. For Depth 8 conditions, `jaccardD8` evaluates to $1.0$ (identity) and `rankDisplacementD8D10` is $0.0$; for Depth 10 conditions, `jaccardD8` compares $(\text{D10}, \theta)$ against the corresponding baseline $(\text{D8}, \theta)$.

---

## 8. Pre-registered Decision Framework

### 8.1 Exhaustive D10 Adoption Decision Boundaries
Decisions follow a strict 3-tier hierarchy: (1) Statistical Evidence, (2) Practical Retrieval Improvement, (3) Computational Feasibility.

| Statistical Evidence ($p_{\text{perm}} < 0.05, \Delta^*_{2.5\%} > 0.0$) | Practical Gain ($\bar{\Delta}$) | Runtime Feasibility Gate | Decision Outcome | Operational Action |
|---|---|---|---|---|
| **Significant** | Substantial ($\ge +1.5\text{ pp}$) | **PASS** ($\le 20.0\text{ min}$) | **ADOPT D10 MPV3 AS V1 BASELINE** | Confirms D10 MPV3 as new baseline; justifies $2.5\times$ engine compute. |
| **Significant** | Substantial ($\ge +1.5\text{ pp}$) | **CONDITIONAL** ($20-60\text{ min}$) | **CONDITIONAL HOLD / WORKER OPTIMIZATION** | Quality justifies adoption, but execution pauses for worker load balancing before batch generation. |
| **Significant** | Substantial ($\ge +1.5\text{ pp}$) | **FAIL** ($> 60.0\text{ min}$) | **REJECT D10 / HARD COST CEILING** | Hardware ceiling breached. Retain D8 MPV3 baseline regardless of retrieval gain. |
| **Significant** | Moderate ($+1.0 \le \bar{\Delta} < +1.5\text{ pp}$) | **PASS** ($\le 20.0\text{ min}$) | **DESIGNATE D10 OPTIONAL PROFILE** | Retain D8 MPV3 as default; D10 MPV3 available as high-depth offline profile. |
| **Significant** | Moderate ($+1.0 \le \bar{\Delta} < +1.5\text{ pp}$) | **CONDITIONAL or FAIL** | **RETAIN D8 MPV3 BASELINE** | Moderate gain does not justify elevated runtime. Focus on zero-compute filtering. |
| **Significant** | Insignificant ($< +1.0\text{ pp}$) | Any | **RETAIN D8 MPV3 BASELINE** | Gain is operationally negligible. Reject depth scaling; focus on Tier-1 post-hoc filtering. |
| **Not Significant** ($\Delta^*_{2.5\%} \le 0.0$ or $p_{\text{perm}} \ge 0.05$) | Any | Any | **RETAIN D8 MPV3 BASELINE** | Null hypothesis not rejected. Reject depth scaling. |

### 8.2 Decision 2: MultiPV Score Filtering Threshold Selection (Exploratory Recommendation)
Because filtering threshold selection is evaluated on the exact same 250 sample probe queries ($Q_{250}$), selecting an optimal threshold on this sample is susceptible to selection bias (in-sample overfitting). Therefore, any threshold identified here represents a **provisional research recommendation / candidate configuration pending independent validation**, not a certified production operating point:
- **Designate Provisional Candidate Configuration ($\theta^*$):** If threshold $\theta^*$ reduces total index postings by $\ge \mathbf{15.0\%}$ (representation sparsity) while preserving at least $\mathbf{98.0\%}$ of unfiltered Recall@10 at $N=200$ (relative recall loss $\le 2.0\%$) AND improving or maintaining Top-25 reference yield. Confirmation of $\theta^*$ as a production operating point strictly requires subsequent validation on an independent query split (out-of-sample positions) or downstream graph-level evaluation.
- **Designate Secondary Provisional Profile:** If posting savings are between $10.0\%$ and $15.0\%$ with recall preservation $\ge 98.0\%$, designated as an optional candidate profile for memory-constrained indexing pending independent split confirmation.
- **Retain Unfiltered MultiPV 3 Baseline:** If all tested thresholds cause $> 2.0\%$ relative recall degradation or fail to prune meaningful postings ($< 10\%$).

### 8.3 Decision 3: Graph Construction Parameter ($K \in \{25, 40\}$)
- Results inform which candidate neighbourhood size $K$ exhibits the highest reference agreement and reciprocal edge consistency.
- A specific $K$ value is **not** declared a winner in this retrieval experiment; findings are reported as recommendations for the subsequent Relaxed Mutual KNN graph validation phase.

### 8.4 Decision 4: Evidence-Based Warrant for Downstream Graph Validation
- Proceed to downstream Relaxed Mutual KNN graph-level validation when at least one evaluated configuration demonstrates a statistically confirmed, operationally meaningful retrieval improvement or a worthwhile precision/index-size trade-off without unacceptable candidate exhaustion ($< 1.0\%$) or excessive computational cost.
- Do not select a winning $K$ or claim Leiden modularity from this retrieval experiment.

---

## 9. Experimental Integrity, Failure Handling & Reproducibility

### 9.1 Rigorous Engine Failure Policy (No Fabricated Scores)
1. **Quarantine & Error Status:** If a position exhausts all 3 retries or times out under the 10-second watchdog, `Depth8EngineWorker` terminates the worker subprocess via `process.destroyForcibly()` to release native OS IPC pipes, and records an explicit failure status (`failed = true`, `timedOut = true`, `scoreCp = null`, `principalVariations = []`, `dynamicTokens = {}`). Under no circumstances is a failed evaluation assigned a fabricated score (`scoreCp = 0`).
2. **Exclusion from Retrieval & Indexing:** Failed records are quarantined in `engine_evaluation_failures_d10_mpv3.json` and strictly excluded from the active candidate index and evaluation runs.
3. **Two-Pass Recovery & Abort Policy:**
   - Any position failing initial batch evaluation enters a second targeted retry pass.
   - If after the second retry pass any of the 10,000 Corpus A positions or 250 probe queries remains failed, the batch run is declared **INCOMPLETE / ABORTED**.
   - The completion receipt `engine_evaluation_cache_d10_mpv3.json.complete` is not emitted, and downstream retrieval benchmarking is strictly blocked until 100% of required positions are successfully evaluated.
4. **Cache Count Assertion:** The cache acceptance check asserts exactly 10,000 successful records (`failed != true && timedOut != true`).

### 9.2 Thread-Safe Snapshots & Atomic File Persistence
1. **Atomic File Replacement & Lifecycle:** Cache files are serialized atomically: data is written to a process-unique temporary file allocated in the destination directory (`File(cacheFile.parentFile, "${cacheFile.name}.${UUID.randomUUID()}.tmp")`), registered with `tmpFile.toFile().deleteOnExit()`, and replaced via `Files.move(tmpPath, destPath, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)`. On startup, the batch runner purges any pre-existing `*.tmp` files in the directory.
2. **Thread-Safe Snapshot Isolation:** Periodic disk flushing creates an immutable snapshot copy of the concurrent map (`HashMap(concurrentCache)`) before serializing, preventing concurrent worker insertion modification exceptions.
3. **Completion Receipt Flag & Reader Enforcement:** Upon full completion of the 10,000-position batch, a transactional metadata file `engine_evaluation_cache_d10_mpv3.json.complete` containing SHA-256 digest, record count (10,000), and timestamp is written atomically. Downstream retrieval benchmarks must assert the existence and digest validity of this receipt before loading the cache.

### 9.3 Data Completeness & Invariant Assertions
1. **Legal Move Completeness:** Every cache record must contain $\min(3, \text{legalMovesCount})$ principal variations (where $\text{legalMovesCount} \ge 3$ for $>99\%$ of Corpus A positions, and $<3$ only for the 94 positions with fewer than 3 legal moves or terminal states).
2. **Automated Invariant Assertions:**
   - `ZERO_PRODUCTION_CHANGES`: Verified via `git status --porcelain backend/src/main/` returning empty.
   - `IMMUTABLE_REFERENCE_DATA`: Verified via SHA-256 digest assertions on `engine_evaluation_cache_d16_mpv1.json` (`142aa3e56629843241484f4e8167c4f9f70af146d0630c07df9930e439c5ae36`) and `corpus_a.json` (`56e3fe2135ae4cd14c57b469499b67c3beb956044d9de341a9477b5aebc6ef60`).
   - `IMMUTABLE_D8_BASELINE`: Verified via SHA-256 digest assertion on `engine_evaluation_cache_d8_mpv3.json` (`9dcc071468886b2fe8a45f3f737259094e24dc631285fd4058fff9721e6e03a9`).
   - `STRICT_POST_HOC_FILTERING`: Verified by asserting 0 process builder executions during filtering benchmarks.

---

## 10. Working Notes, Peer Reviews & Revision Log

### 10.1 Ponytail Adversarial Review (Lazy Senior Dev Mode)
- **Challenge 1 (Reciprocal-neighbour Validity):**
  *Finding:* Calculating reciprocal reachability only for sample queries is not a complete graph validation.
  *Resolution:* Section 4.1 explicitly classifies reciprocal preservation as a sample-level diagnostic approximation, not a full graph-edge construction, and removes all claims of constructing the complete corpus graph.
- **Challenge 2 (Statistical Selection Bias):**
  *Finding:* Claiming confirmatory status for `BEST_TH` evaluated on the same 250 queries creates optimistic bias.
  *Resolution:* Section 5.1 strips confirmatory status from threshold comparisons, classifying them as exploratory, and restricts confirmatory claims strictly to the pre-registered D10 Unfiltered vs D8 Unfiltered comparison.
- **Challenge 3 (Fabricated Zero Scores):**
  *Finding:* Writing `scoreCp = 0` for failed evaluations distorts centipawn score filtering.
  *Resolution:* Section 9.1 mandates explicit failure quarantine with `scoreCp = null`, requiring 100% successful evaluation before cache acceptance.
- **Challenge 4 (Token Aggregation Simplicity):**
  *Finding:* Complex custom merge logic introduces implementation drift between generator and evaluation pipelines.
  *Resolution:* Section 2.2.4 formally binds all 12 conditions to the source-verified `aggregateModelA` implementation (`Depth8EngineWorker.kt:352`), summing dynamic tokens and clamping duplicate episode flags (`?*`) to 1.0, differing strictly in which ranks are retained.
- **Challenge 5 (Precision Denominator Misnomer):**
  *Finding:* Dividing by fixed $K$ when candidate pools are exhausted is not true IR precision.
  *Resolution:* Section 3.1 & 3.2 renames metrics to `Top-K reference yield`, preserving fixed denominator $K$, treating unfilled candidate slots as zero-hit retrievals, and isolating candidate exhaustion rate as an orthogonal diagnostic.
- **Challenge 6 (Gaussian LMM Fragility on Bounded Metrics):**
  *Finding:* Fitting Gaussian mixed models to discrete $[0, 1]$ recall values produces invalid p-values if residuals violate normality.
  *Resolution:* Section 5.1.3 mandates residual diagnostics and stipulates that if Gaussian assumptions fail, the LMM is declared unsuitable for inference, defaulting strictly to non-parametric paired bootstrap interaction contrasts and descriptive response profiles.

### 10.2 Graphify Dependency Verification
- **Model Compatibility:** Verified in source code that `Depth8MultiPvModels.kt` supports parameterized depth and immutable defensive copying.
- **Index Agnosticism:** Verified in `Depth8DynamicInvertedIndex.kt` that candidate omission for zero-score documents matches specified candidate exhaustion semantics.
- **Production Isolation:** Confirmed zero edits to production code.

### 10.3 Revision History
- **Revision 1.0 (2026-11-06):** Initial draft specification for D10 MPV3 dynamic similarity evaluation.
- **Revision 2.0 (2026-11-06):** Substantive revision addressing peer-review audit (calibrated timing pilot, pre-registered bootstrap analysis, asymmetric diagnostic clarification).
- **Revision 3.0 (2026-11-06):** Expanded research design to a controlled $2 \times 5$ factorial evaluation of search depth (D8 vs D10) and post-hoc score-difference filtering (Unfiltered, 0.3, 0.5, 0.7, 1.0 pawns) plus Rank-1-only controls (12 conditions total). Added clustering-oriented neighbourhood analysis at $K \in \{10, 25, 40\}$.
- **Revision 3.1 (2026-11-06):** Peer-review patch resolving legal move bounds, mate arithmetic, and artifact schemas.
- **Revision 3.2 (2026-11-06):** Final surgical correction pass:
  1. Classified reciprocal-neighbour preservation as a sample-level diagnostic approximation; verified Q250 containment in Corpus A.
  2. Replaced bootstrap p-value with paired sign-flip permutation test ($P=10,000$); stratified bootstrap resampling by color; reclassified threshold comparisons as exploratory.
  3. Replaced `scoreCp=0` error fabrication with explicit failure quarantine, null scores, two-pass retry policy, and 100% completeness gate.
  4. Verified root-player score perspective and integer mate move tolerance from `parseScore`; documented conservative winning mate retention policy.
  5. Replaced task Gini with primary worker busy/idle time metrics; clarified 6-worker warm-up dispatch; reclassified 133s estimate as rough throughput reference.
  6. Verified zero-score document omission in BM25/TF-IDF and its relationship to candidate exhaustion; renamed `Precision@N` to `Top-10 reference yield@N`.
  7. Constructed exhaustive 3-tier adoption decision matrix; replaced fixed graph launch thresholds with qualitative evidence rule.
- **Revision 3.3 (2026-11-06):** Final strictly bounded defect correction pass:
  1. Corrected sign-flip inference contract (§5.2): clarified that sign-flip exchangeability tests the null hypothesis of conditional symmetry about zero ($H_0: \Delta_i \stackrel{d}{=} -\Delta_i$) rather than population mean alone; specified standard finite-sample Monte Carlo p-value $(b+1)/(P+1)$ under two-sided extremeness; specified sign flips performed independently within White ($n=139$) and Black ($n=111$) query strata; affirmed stratified paired bootstrap 95% CI as primary effect-size uncertainty estimate without symmetry assumptions.
  2. Aligned Hypothesis 4 and neighbourhood metrics (§1.3, §4.2): reclassified Hypothesis 4 as strictly exploratory/descriptive (removed unsupported $p<0.01$ claim); strictly distinguished inter-system stability ($J_K(\text{D8}, \text{D10})$) from reference neighbourhood fidelity ($J_K(\text{system}, \text{D16})$ and $\text{Agreement}_K(\text{system})$); specified evaluation via stratified bootstrap CIs on paired differences in reference agreement ($\Delta \text{Agreement}_K$) and reference Jaccard ($\Delta J_K$).
  3. Added factorial interaction analysis protocol (§5.1): specified descriptive condition response profiling and exploratory interaction contrasts / repeated-measures ANOVA; clarified that factorial structure does not automatically imply an interaction effect; affirmed zero confirmatory interaction claims.
  4. Clarified reciprocal diagnostic vs production MNN (§4.1): explicitly labelled $\alpha \in \{1.0, 1.5\}$ as exploratory diagnostic neighbourhood size multipliers; distinguished sample reverse-reachability from the full 10,000-node production Relaxed MNN graph-construction rule.
  5. Qualified threshold adoption (§8.2): reclassified threshold adoption from production operating point to provisional research recommendation / candidate configuration pending independent split validation.
- **Revision 3.4 (2026-11-06):** Targeted bounded correction pass:
  1. Traced and documented exact source-verified token aggregation semantics (§2.2.4): bound all 12 conditions to Model A Summed Clamped semantics (`aggregateModelA`), summing non-episode dynamic token weights and clamping duplicate episode flags (`?*`) to binary presence ($1.0$).
  2. Renamed fixed-denominator metrics to `Top-K reference yield` (§3.1, §3.2, §7.4.2, §8.2): retained fixed denominator $K \in \{10, 25, 40\}$ while explicitly documenting that missing candidate slots count as unsuccessful retrievals, and maintained candidate pool exhaustion as an independent metric.
  3. Added bounded methodological qualification for linear mixed-effects model (§5.1.3): noted that discrete bounded $[0, 1]$ metric values require residual diagnostics; established fallback to non-parametric paired bootstrap interaction contrasts if Gaussian assumptions fail; reaffirmed strictly exploratory status for all interaction analyses.
  4. Performed targeted Ponytail adversarial review on the three corrections (§10.1).
- **Revision 4.0 (2026-11-06):** Final planning-ready research specification:
  1. Resolved BLOCK-1 (§5.1.3): formally distinguished in-engine query-level paired bootstrap contrasts ($\Delta_{\text{interaction}}(q_i; \theta)$) from optional external offline LMM fitting.
  2. Resolved BLOCK-2 (§3.1, §9.2.3): mandated downstream completion receipt verification (`.complete` flag and 10,000-record assertion) prior to cache loading.
  3. Resolved BLOCK-3 (§7.4, §9.1.2): separated primary cache records (`Depth8CachedEngineRecord`) from failure quarantine records (`Depth8EngineFailureRecord`), added quarantine and completion receipt schemas, and updated declarative contract artifacts.
  4. Resolved BLOCK-4 (§6.2.3): corrected worker idle time formula to millisecond units ($\text{idleTimeMs}_i = (T_{\text{pilot\_wall}} \times 1,000) - \text{busyTimeMs}_i$).
  5. Resolved NITs (§5.2, §7.4.2, §9.3.2): added canonical query traversal order determinism, 0-indexed bootstrap percentile selection ranks, full 64-hex SHA-256 digests, and explicit metric scale annotations.
