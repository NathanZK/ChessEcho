# Research Specification: Depth-10 MultiPV-3 Full-Corpus Graph Validation & Leiden Community Analysis

**Specification ID:** `SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-GRAPH-VALIDATION`  
**Revision:** 1.3 (Final Methodological Correction Pass)  
**Date:** 2026-11-07  
**Status:** FINAL SPECIFICATION (Methodologically Closed, Ready for Planning)  
**Parent / Baseline Research Issues:** [#723](https://github.com/NathanZK/ChessEcho/issues/723) (D10 MultiPV Retrieval Benchmark), [#722](https://github.com/NathanZK/ChessEcho/issues/722) (Static Filtering Limitations)  
**Target Repository:** [NathanZK/ChessEcho](https://github.com/NathanZK/ChessEcho)  
**Execution Worktree:** `implement_issue_702_praxis` (branch: `research/issue-722-combined-filtering-dynamic-similarity`)  

---

## Declarative Contract & Boundaries

```yaml
contract:    com.chessecho.research.Depth10GraphValidationExperiment
test:        backend/src/test/kotlin/com/chessecho/research/Depth10GraphValidationExperimentTest.kt
topology:    single
invariants:
  - ZERO_PRODUCTION_CHANGES: Zero modifications to production source code in backend/src/main/. All graph validation harnesses and analysis classes reside strictly in backend/src/test/kotlin/com/chessecho/research/.
  - TEST_SCOPE_EDGE_ORIGIN_TRACKING: Research harness defines test-scoped data class ResearchGraphEdge in backend/src/test/kotlin/com/chessecho/research/ to track EdgeOrigin.MUTUAL_TOP_K versus EdgeOrigin.TOP_1_RESCUE without modifying production PositionGraphEdge.
  - IMMUTABLE_REFERENCE_DATA: Zero edits to Corpus A (corpus_a.json, 10,000 positions, SHA-256 56e3fe2135ae4cd14c57b469499b67c3beb956044d9de341a9477b5aebc6ef60), Depth-16 ground truth cache (engine_evaluation_cache_d16_mpv1.json, 10,252 records, SHA-256 142aa3e56629843241484f4e8167c4f9f70af146d0630c07df9930e439c5ae36), or Depth-10 MPV3 cache (engine_evaluation_cache_d10_mpv3.json, 10,000 records, SHA-256 371f3c127657b81ae8b61dc986593070744238eeba5612affeb2eb7d7122a0d3).
  - TRANSACTIONAL_INPUT_INTEGRITY_VERIFICATION: Any graph construction runner loading input caches must verify the existence, non-emptiness, and SHA-256 checksums of corpus_a.json and engine_evaluation_cache_d16_mpv1.json, as well as receipt verification of engine_evaluation_cache_d10_mpv3.json.complete before proceeding. On any checksum mismatch or missing input, abort immediately with IllegalStateException.
  - FAIL_CLOSED_ATOMIC_OUTPUT_PUBLICATION: On runner startup, any existing results file (depth10_graph_validation_results.json), completion receipt (depth10_graph_validation_results.json.complete), or stale .tmp files are unconditionally purged before execution. Results are staged to depth10_graph_validation_results.json.tmp, flushed, synced to physical storage, and atomically renamed via java.nio.file.Files.move with StandardCopyOption.ATOMIC_MOVE and StandardCopyOption.REPLACE_EXISTING. If atomic move is unsupported on the underlying filesystem (AtomicMoveNotSupportedException) or any I/O error occurs, the runner fails closed: it aborts immediately, leaves no completion receipt, and never attempts non-atomic copy/delete publication. Stale receipts cannot validate incomplete or stale results.
  - TRANSACTIONAL_RECEIPT_SPECIFICATION: Receipt depth10_graph_validation_results.json.complete is written atomically following results file verification with schema: targetFile, sha256, recordCount, matrix, generatedAt, and status ("COMPLETE" or "COMPLETE_GATE_FAILURE").
  - IN_MEMORY_EXPERIMENT_CONTAINMENT: All 9 configurations accumulate results in memory across Tasks G2, G3, and G4. No partial results files are committed to disk upon abort or unexpected exception.
  - EXHAUSTIVE_3X3_FACTORIAL_MATRIX: Evaluates strictly 9 primary experimental graph configurations crossing 3 dynamic representation conditions (D10 Unfiltered baseline, D10 TH 0.7 provisional candidate, D10 TH 0.5 memory-constrained candidate) with 3 candidate neighbourhood sizes K in {10, 25, 40} at standard production thresholds (floorThreshold = 0.40, top1Threshold = 0.65).
  - UNTHRESHOLDED_DEGREE_DIAGNOSTIC_PURITY: Unthresholded degree distribution diagnostics evaluate pure mutual K-NN graph degrees with similarity threshold theta_floor = 0.00 and Top-1 rescue edges strictly disabled (E_rescue = empty), isolating underlying embedding reciprocity from threshold pruning and rescue additions.
  - TURN_PARTITIONED_SUBGRAPH_TOPOLOGY: Candidate generation strictly partitions by active turn (q.turn == cand.turn), yielding two disjoint subgraphs GW (|VW| = 5,025) and GB (|VB| = 4,975) with zero inter-color edges (E(GW, GB) = ∅). Topological bounds such as GCC are evaluated within turn subgraphs against their actual node counts.
  - SEPARATION_OF_GRAPH_LEVELS: Diagnostic sample-level reciprocal reachability evaluated on Q250 in Issue #723 is strictly distinguished from full-corpus symmetric graph construction across all 10,000 nodes.
  - DETERMINISTIC_GRAPH_CONSTRUCTION: Candidate ranking, tie-breaking, reciprocal matching, and edge ordering are strictly deterministic using canonical 3-tuple sort keys (similarity descending, canonicalFen ascending, positionId ascending) and undirected canonical vertex pairs (min(u, v), max(u, v)) by integer corpus index.
  - ZERO_SELF_EDGES: Self-loops (u == v) are strictly forbidden and asserted absent in all graph representations (|E_{self}| == 0).
  - EXPLICIT_ISOLATE_TREATMENT_AND_DUAL_REPORTING: Nodes with degree 0 (no reciprocal edges) are assigned cluster_id = null and tracked as isolate_rate; they are excluded from community counts, singleton counts, intra-community density, modularity sums, and primary common-node partition distance (NMI_common/VI_common). In addition, full-corpus partition comparisons (NMI_full/VI_full) where isolates are assigned unique singleton clusters, along with isolate coverage overlap (J_iso) and transition matrices, are reported separately so excluded isolates never conceal coverage differences.
  - MULTI_SEED_LEIDEN_EVALUATION: All 9 configurations are evaluated across baseline seed 42L and perturbation seeds {43L, 44L} to establish partition stability via Variation of Information (VI) and Normalized Mutual Information (NMI).
  - RESOLUTION_SWEEP_PROTOCOL: Resolution perturbations (gamma_rb in {1.00, 1.25, 1.50}) on primary candidates (K=25) are evaluated using fixed baseline seed 42L.
  - SEMANTIC_COMPARABILITY_AND_SINGLETON_EXCLUSION: Intra-community dynamic similarity is defined as the pooled, pair-weighted mean cosine similarity across all distinct within-community position pairs in multi-member communities (|C_k| >= 2). Singleton communities are strictly excluded from intra-community coherence. This pooled formulation makes intra-community similarity directly comparable to the representation-specific random position-pair baseline computed over 10,000 turn-matched pairs (seed 42L).
  - PROVISIONAL_DIAGNOSTIC_GATES: Numerical thresholds in Section 6 are provisional technical diagnostic gates to detect topological breakdown; passing them certifies mathematical tractability, NOT chess-semantic quality.
  - NON_ABORTING_DIAGNOSTIC_GATE_FAILURE: If any configuration fails viability or stability gates, execution records the diagnostic failure state in the results JSON and completes gracefully, emitting status: COMPLETE_GATE_FAILURE in the completion receipt.
  - NO_METRIC_SUBSTITUTION: High modularity or low cluster count is never accepted as standalone proof of chess similarity. Grounding requires multi-dimensional validation including degree stability, component fragmentation, proxy agreement with D16, and qualitative structural inspection.
artifacts:
  - backend/src/test/resources/research/depth10_graph_validation_results.json
  - backend/src/test/resources/research/depth10_graph_validation_results.json.complete
report:      docs/research/issue-723-depth10-graph-validation-report.md
```

---

## 1. Research Context, Architectural Lineage & Problem Statement

### 1.1 Context & Motivation
Under GitHub Issue #723, nominal **Depth-10 MultiPV-3** dynamic token search was empirically confirmed and formally adopted as the V1 dynamic similarity baseline for ChessEcho:
- **Retrieval Performance:** On the authoritative 250 probe queries ($Q_{250}$), Depth-10 Unfiltered achieved **20.52% TargetRecall@10 at $N=200$** versus **18.20%** for Depth-8 Unfiltered ($+2.32\text{ pp}$ empirical gain, paired sign-flip permutation $p = 0.0253 < 0.05$, bootstrap 95% CI $[+0.36, +4.28]\text{ pp}$).
- **Posting Reduction:** Post-hoc score-difference filtering at threshold $\theta = 0.7\text{ pawns}$ pruned 52,519 postings ($-13.9\%$) while preserving $93.2\%$ of unfiltered recall ($19.12\%$) and increasing Top-25 reference yield from $4.69\%$ to $4.78\%$.
- **Computational Feasibility:** Batch generation of all 10,000 Grandmaster positions (Corpus A) completed in **4 minutes 52.7 seconds** (throughput: $34.2\text{ pos/s}$ across 6 cores) with zero evaluation failures.

However, candidate retrieval across isolated queries evaluates only the *first step* of the ChessEcho clustering architecture. The downstream production pipeline relies on **Relaxed Mutual Nearest Neighbour (MNN) graph construction** and **Leiden community detection** to organize the 10,000 corpus positions into coherent clusters for fast similarity indexing.

### 1.2 Core Architectural Question
**Does the superior candidate retrieval performance of Depth-10 MultiPV-3 translate into well-formed, stable, and structurally meaningful corpus graphs under Relaxed Mutual Nearest Neighbour construction and Leiden community clustering, or do dynamic continuation tokens cause pathological graph fragmentation, giant components, or unstable communities?**

---

## 2. Architectural Trace: From D10 Tokens to Leiden Communities

### 2.1 Complete Production vs Research Dataflow

```
[Corpus A: 10,000 Positions (Indexed u in 0..9,999; White: 5,025, Black: 4,975)]
           │
           ▼
[D10 MPV3 Cache (tokensByRank)]
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│ 1. Token Aggregation (Model A Summed Clamped)               │
│    Unfiltered: Ranks {1, 2, 3}                              │
│    Threshold 0.7: Rank 1 + {r in {2,3} : Δ <= 70 cp}        │
│    Threshold 0.5: Rank 1 + {r in {2,3} : Δ <= 50 cp}        │
│    Mate Rules: Rules A–E from Issue #723 benchmark.         │
│    Clamping: ?px, ?ox, ?+, ?=, ?#, ?S clamped to 1.0.       │
└─────────────────────────────────────────────────────────────┘
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│ 2. Stage 1: Candidate Generation (BM25 Inverted Index)      │
│    For each node u in Corpus A:                             │
│    Traverses postings of active terms & scores candidates   │
│    via BM25 (k1=1.2, b=0.75, unweighted term set).          │
│    Extracts top N=200 candidates with activeTurn == u.turn. │
└─────────────────────────────────────────────────────────────┘
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│ 3. Stage 2: Candidate Reranking (Dynamic Cosine Similarity) │
│    Compute Cosine Similarity sim(u, v) over dynamic vectors │
│    Evaluated strictly on the <= 200 retrieved candidates    │
│    (<= 2,000,000 vector dot products across all 10k nodes). │
│    Sort candidates: sim(u, v) desc, v.canonicalFen asc,     │
│    v.positionId asc. TopK(u) and Top1(u) are re-ranked top. │
└─────────────────────────────────────────────────────────────┘
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│ 4. Stage 3: Reciprocal Edge Construction (Relaxed MNN)      │
│    Condition A (Mutual Top-K):                              │
│      sim(u, v) >= floorThresh AND v in TopK(u) AND u in TopK(v)│
│    Condition B (Top-1 Rescue):                              │
│      (u, v) NOT in E_mutual AND sim(u, v) >= top1Thresh AND │
│      (v == Top1(u) OR u == Top1(v))                         │
│    Result: E_mutual ∩ E_rescue = ∅, |E| = |E_mut| + |E_res| │
│    Edge weight: w(u, v) = sim(u, v) in [0.40, 1.00]         │
└─────────────────────────────────────────────────────────────┘
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│ 5. ResearchGraph Representation                             │
│    Undirected edges canonicalized: (min(u, v), max(u, v))   │
│    Edge origin: MUTUAL_TOP_K vs TOP_1_RESCUE                │
│    Isolates (deg=0) explicitly tracked: cluster_id = null   │
└─────────────────────────────────────────────────────────────┘
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│ 6. Leiden Community Detection (CWTS Library)                │
│    Evaluated independently on GW (|VW|=5,025) & GB (|VB|=4,975)│
│    Local RB resolution scaling: cpmRes_W = RB / 2m_W,        │
│    cpmRes_B = RB / 2m_B, optimizing Reichardt-Bornholdt Q.  │
│    LeidenAlgorithm(cpmRes, 10 iter, rand=0.01, seed)        │
│    Isolates receive cluster_id = null; excluded from Leiden │
└─────────────────────────────────────────────────────────────┘
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│ 7. Graph & Cluster Diagnostic Evaluation                    │
│    Topology, Reciprocity, Seed Stability, D16 Proxy Overlap │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 The Dynamic Vector Contract & Implementation Semantics
To guarantee mathematical reproducibility and prevent semantic drift across representations, the dynamic vector representation follows an explicit, verified contract matching `Depth10FactorialFilteringBenchmark.kt` and `DynamicTfidfScorer.kt`:

1. **Token Aggregation (Model A Summed Clamped):**
   - For a cached position evaluation with $P$ principal variations and `tokensByRank` map:
     - **Unfiltered:** Retains ranks $r \in \{1, 2, 3\}$.
     - **Threshold $\theta = 0.7$:** Retains rank 1 plus ranks $r \in \{2, 3\}$ if score delta $\Delta \le 70\text{ cp}$ (or $\le 0.7\text{ pawns}$).
     - **Threshold $\theta = 0.5$:** Retains rank 1 plus ranks $r \in \{2, 3\}$ if score delta $\Delta \le 50\text{ cp}$ (or $\le 0.5\text{ pawns}$).
   - **Mate Score Retention Rules (Rules A–E):**
     - *Case A (Rank 1 winning mate, $\text{score}_1 \ge 25,000$):* Retains rank $k \in \{2, 3\}$ if $\text{score}_k \ge 25,000$ and $m_k \le m_1 + \tau$, where $m_i = 30,000 - \text{score}_i$, with tolerance $\tau = 1$ for $\theta = 0.7$ and $\tau = 1$ for $\theta = 0.5$.
     - *Case B (Rank 1 non-mate, rank $k$ blunders into mate, $\text{score}_k \le -25,000$):* Pruned unconditionally ($\text{retain} = \text{false}$).
     - *Case C (Rank 1 getting mated, $\text{score}_1 \le -25,000$ and $\text{score}_k \le -25,000$):* Retains rank $k$ if $(m_1 - m_k) \le \tau$ where $m_i = 30,000 + \text{score}_i$.
     - *Case D (Rank 1 getting mated, but rank $k$ avoids mate, $\text{score}_k > -25,000$):* Retained unconditionally ($\text{retain} = \text{true}$).
     - *Case E (Standard positional centipawns):* Retains rank $k$ if $\text{score}_1 - \text{score}_k \le \text{round}(\theta \times 100.0)$.
   - **Token Namespaces, Summation & Episode Flag Clamping:**
     - Dynamic tokens comprise strictly two distinct namespaces:
       - **Continuation Action Tokens (prefix `!`):** Encodes piece move sequences (e.g. `!-PN`, `!-NK`, `!xRR`, `!xN`, `!xP`, `!B>Q`, `!-K`, `!Q>N`). These maintain raw summed frequency across all retained ranks: $\text{rawTf}(t, d) = \sum_{r \in \text{retained}} \text{freq}(t, r)$.
       - **Episode Flag Tokens (prefix `?`):** Encodes terminal or tactical conditions (e.g. `?px`, `?ox`, `?+`, `?=`, `?#`, `?S`). These are clamped to at most $1.0$ across retained ranks:
         $$\text{tf}(t, d) = \begin{cases} 1.0 & \text{if } t.\text{startsWith}("?") \land \text{rawTf}(t, d) > 0.0 \\ \text{rawTf}(t, d) & \text{otherwise} \end{cases}$$
     - Crucially, neither namespace begins with static pawn prefixes (`P(`, `p(`, `I`, `F`, `l`, `S`, `'F`, `w[`, `b[`). Therefore, `isPawnToken` returns `false` for 100% of all dynamic tokens without exception.

2. **Collection IDF Statistics (Independent per Representation):**
   - In accordance with information retrieval standards and Issue #723's implementation, **collection statistics are computed independently per representation condition** across all 10,000 corpus documents.
   - For a given representation condition, let $\text{df}(t) = |\{d \in \text{Corpus A} : \text{tf}(t, d) > 0\}|$.
   - Robertson–Spärck Jones IDF with $+0.5$ smoothing:
     $$\text{idf}(t) = \max\left(0.0, \ln\left(1.0 + \frac{N_{\text{corpus}} - \text{df}(t) + 0.5}{\text{df}(t) + 0.5}\right)\right)$$
     where $N_{\text{corpus}} = 10,000$.

3. **Dynamic Vector Encoding, Euclidean Normalization & Zero-Vector Handling:**
   - Term weight in document vector $\mathbf{v}_u$:
     $$v_u(t) = \text{tf}(t, u) \cdot \text{idf}(t)$$
   - Vector Euclidean norm:
     $$\|\mathbf{v}_u\|_2 = \sqrt{\sum_{t} v_u(t)^2}$$
   - **Zero-Vector Handling:** If a position has no active dynamic tokens after filtering or all tokens have $\text{idf} = 0$, $\|\mathbf{v}_u\|_2 = 0.0$. The cosine similarity between any vector and a zero-norm vector is defined strictly as $0.0$.

4. **Disambiguation of the Three Retrieval / Scoring Stages:**
   - **Stage 1: Candidate Search (BM25 Inverted Index Scoring):** The query term set $Q(u) = \{t : \text{tf}(t, u) > 0\}$ is an unweighted set of active query terms. Candidates with matching side-to-move ($v.\text{turn} == u.\text{turn}, v \ne u$) are scored via Robertson–Spärck Jones BM25 matching `DynamicTacticalScorer.bm25Score`:
     $$\text{BM25}(Q(u), v) = \sum_{t \in Q(u)} \text{idf}_{\text{bm25}}(t) \cdot \frac{\text{tf}(t, v) \cdot (k_1 + 1.0)}{\text{tf}(t, v) + k_1 \cdot \left(1.0 - b + b \cdot \frac{|d_v|}{\text{avgdl}}\right)}$$
     where:
     - $k_1 = 1.2$, $b = 0.75$.
     - Document length $|d_v| = \sum_{t} \text{tf}(t, v)$.
     - Average document length $\text{avgdl} = \frac{\sum_{d \in \text{Corpus A}} |d|}{N_{\text{corpus}}}$ (computed over all 10,000 corpus documents).
     - $\text{idf}_{\text{bm25}}(t) = \ln\left(1.0 + \frac{N_{\text{corpus}} - \text{df}(t) + 0.5}{\text{df}(t) + 0.5}\right)$.
     - Zero and empty handling: If $Q(u)$ is empty or $\text{avgdl} == 0.0$ or $N_{\text{corpus}} == 0$, the BM25 score is $0.0$. If $\text{tf}(t, v) \le 0.0$, the term contributes $0.0$. Candidates with non-positive score ($\text{score} \le 0.0$) or matching query canonical FEN ($v.\text{canonicalFen} == u.\text{canonicalFen}$) are discarded.
     The top $N=200$ candidate IDs are retrieved, tie-broken by: BM25 score descending, canonical FEN ascending, position ID ascending.
   - **Stage 2: Candidate Reranking (Dynamic Cosine Similarity):** Dynamic cosine similarity $\text{sim}(u, v) = \frac{\mathbf{v}_u \cdot \mathbf{v}_v}{\|\mathbf{v}_u\|_2 \|\mathbf{v}_v\|_2} \in [0.0, 1.0]$ is computed strictly for the top $N=200$ candidates retrieved in Stage 1 ($\le 2,000,000$ sparse vector dot products across all 10,000 positions). Candidates are reranked by: $\text{sim}(u, v)$ descending, $v.\text{canonicalFen}$ ascending, $v.\text{positionId}$ ascending. The top $K$ positions in this reranked list define $\text{TopK}(u)$, and the first position defines $\text{Top1}(u)$.
   - **Stage 3: Graph Edge Weighting:** Undirected edges surviving Relaxed MNN filtering receive edge weight equal to their dynamic cosine similarity $w(u, v) = \text{sim}(u, v) \in [0.40, 1.00]$.

### 2.3 Component Reusability & Architectural Mismatch Analysis

Source inspection of the existing codebase establishes which production components are reusable and identifies critical design mismatches between static and dynamic similarity:

| Pipeline Stage | Existing Production Implementation | Research Benchmark Implementation | Architectural Reusability & Required Adaptation |
|---|---|---|---|
| **Token Representation** | `PositionDocument.kt`, `PositionClusterVector.kt` | `Depth10FactorialFilteringBenchmark.kt` | **Reusable with Adaptation:** Production vectors use `alpha` to split pawn vs piece tokens. Dynamic tokens comprise continuation action tokens (`!`) and episode flag tokens (`?`). Neither matches static pawn prefixes in `isPawnToken` (which checks `P(`, `p(`, `I`, `F`, etc.), so `isPawnToken` returns `false` for 100% of dynamic tokens. Dynamic vectors must use pure $L_2$-normalized sparse TF-IDF vectors without degenerate pawn/piece splitting. Represented as `Map<String, Double>` with Euclidean norm $\|\mathbf{v}\|_2 = 1.0$. |
| **Candidate Retrieval** | `PositionInvertedIndex.kt` | `Depth8DynamicInvertedIndex.kt` | **Adaptation Required:** Production `PositionInvertedIndex` computes unweighted IDF sums ($\sum \text{IDF}$). The research benchmark proved BM25 ($k_1=1.2, b=0.75$) dramatically outperforms unweighted IDF by saturating high-frequency tactical motifs. The experiment uses BM25 candidate generation matching `DynamicTacticalScorer.bm25Score` at budget $N=200$. |
| **Similarity Scoring** | `PositionClusterSimilarityScorer.kt` | `DynamicTfidfScorer.kt` | **Reusable:** `cosineSimilarity(u, v)` computes standard cosine similarity over sparse token vectors. When all tokens are normalized dynamic terms, cosine similarity properly bounds edge weights in $[0.0, 1.0]$. |
| **Graph Construction** | `RelaxedMnnGraphBuilder.kt` | Forward/Reverse BM25 diagnostic | **Reusable via Research Adapter:** Production `RelaxedMnnGraphBuilder.kt` implements mutual top-$K$ and top-1 rescue, but `PositionGraphEdge` does not store edge origin. Research harness encapsulates graph construction in `Depth10GraphValidationExperiment` producing `ResearchGraphEdge(u, v, weight, origin)` to verify $R_{\text{strict}}$ and $R_{\text{rescue}}$ without modifying production source code. |
| **Leiden Clustering** | `PositionLeidenCommunityDetector.kt` | Not implemented in benchmark | **100% Reusable:** Wraps `nl.cwts.networkanalysis.LeidenAlgorithm` with atomic isolate handling and resolution scaling ($CPM = RB / 2m$). Executed independently on White and Black subgraphs to respect side-to-move disconnectivity. |

### 2.4 Candidate Search Complexity & Relationship Space Sizing
Prior documentation informally referred to evaluating all "10,000 × 10,000 candidate relationships". This claim is architecturally and computationally inaccurate. The candidate search space is hierarchically bounded across four distinct filtering tiers:

1. **Theoretical Unconstrained Pair Space:**
   $$\binom{10,000}{2} = \frac{10,000 \times 9,999}{2} = 49,995,000\text{ undirected pairs}$$
   When restricted by active turn ($V_W = 5,025, V_B = 4,975$), the cross-color search space is strictly eliminated ($E(G_W, G_B) = \emptyset$), reducing theoretical intra-color directed pairs to:
   $$(5,025 \times 5,024) + (4,975 \times 4,974) = 25,245,600 + 24,745,650 = 49,991,250\text{ directed pairs}$$
2. **Inverted Index Posting Traversal & Document Scoring (Stage 1):**
   BM25 inverted index candidate retrieval does NOT evaluate all 50 million intra-color pairs. It traverses the posting lists for query terms in $Q(u)$ and scores only candidate positions that share at least one active dynamic term with $u$ and share side-to-move ($v.\text{turn} == u.\text{turn}$). The total number of scored candidate instances depends on posting list lengths and term co-occurrence. From these scored candidates, at most $N=200$ top candidates per position are extracted.
3. **Cosine Reranking Space (Stage 2):**
   Dynamic cosine similarity is computed strictly for the retrieved $\le 200$ candidate positions per query:
   $$\text{Max Evaluated Candidate Instances} = 10,000 \times 200 = 2,000,000\text{ candidate instances}$$
   This $2,000,000$ bound strictly governs the dynamic vector dot product reranking workload, not the inverted index posting traversal and BM25 scoring in Stage 1.
4. **Surviving Graph Edge Space (Stage 3):**
   Relaxed MNN filtering (mutual top-$K$ and top-1 rescue with $\theta_{\text{floor}} = 0.40, \theta_{\text{top1}} = 0.65$) collapses the directed candidate pool into the final undirected graph edge set:
   - Strict mutual top-$K$ edges: $0 \le |E_{\text{mutual}}| \le \frac{|V| \cdot K}{2}$ ($50,000$ for $K=10$; $125,000$ for $K=25$; $200,000$ for $K=40$).
   - Top-1 rescue edges: $0 \le |E_{\text{rescue}}| \le |V| = 10,000$.
   - Theoretical upper bound on total undirected edges:
     $$0 \le |E| \le |V| \left(\frac{K}{2} + 1\right)$$
     Yielding theoretical maximum bounds of:
     - $K = 10$: $\le 60,000\text{ undirected edges}$
     - $K = 25$: $\le 135,000\text{ undirected edges}$
     - $K = 40$: $\le 210,000\text{ undirected edges}$
   The actual number of surviving edges $|E|$ will be determined empirically during execution, pruned by similarity thresholding ($\theta_{\text{floor}} = 0.40, \theta_{\text{top1}} = 0.65$) and mutual ranking reciprocity. Runtime and memory figures in this specification are unverified planning estimates and will be empirically profiled during Task G3 execution.

---

## 3. The 9 Experimental Graph Configurations

To rigorously assess representation quality and neighbourhood size scaling, the study evaluates an exhaustive $3 \times 3$ factorial matrix crossing the 3 D10 representation conditions with 3 neighbourhood sizes $K$:

### 3.1 Configuration Matrix

| Configuration ID | Representation Condition | MultiPV Filtering ($\theta$) | Candidate Budget ($N$) | Neighbourhood ($K$) | Cosine Floor ($\theta_{\text{floor}}$) | Top-1 Floor ($\theta_{\text{top1}}$) |
|---|---|---|---|---|---|---|
| **`G_D10_UNF_K10`** | D10 MPV3 Unfiltered | None (Ranks $\{1, 2, 3\}$) | 200 | 10 | 0.40 | 0.65 |
| **`G_D10_UNF_K25`** | D10 MPV3 Unfiltered | None (Ranks $\{1, 2, 3\}$) | 200 | 25 | 0.40 | 0.65 |
| **`G_D10_UNF_K40`** | D10 MPV3 Unfiltered | None (Ranks $\{1, 2, 3\}$) | 200 | 40 | 0.40 | 0.65 |
| **`G_D10_TH07_K10`** | D10 MPV3 Filtered | $\theta = 0.7\text{ pawns}$ ($70\text{ cp}$) | 200 | 10 | 0.40 | 0.65 |
| **`G_D10_TH07_K25`** | D10 MPV3 Filtered | $\theta = 0.7\text{ pawns}$ ($70\text{ cp}$) | 200 | 25 | 0.40 | 0.65 |
| **`G_D10_TH07_K40`** | D10 MPV3 Filtered | $\theta = 0.7\text{ pawns}$ ($70\text{ cp}$) | 200 | 40 | 0.40 | 0.65 |
| **`G_D10_TH05_K10`** | D10 MPV3 Filtered | $\theta = 0.5\text{ pawns}$ ($50\text{ cp}$) | 200 | 10 | 0.40 | 0.65 |
| **`G_D10_TH05_K25`** | D10 MPV3 Filtered | $\theta = 0.5\text{ pawns}$ ($50\text{ cp}$) | 200 | 25 | 0.40 | 0.65 |
| **`G_D10_TH05_K40`** | D10 MPV3 Filtered | $\theta = 0.5\text{ pawns}$ ($50\text{ cp}$) | 200 | 40 | 0.40 | 0.65 |

*Note on Floor Thresholding:* The primary evaluation matrix consists strictly of these 9 configurations evaluated at production floor thresholds ($\theta_{\text{floor}} = 0.40, \theta_{\text{top1}} = 0.65$). The effect of unthresholded structural $K$-NN ($\theta_{\text{floor}} = 0.00$) is evaluated strictly as an in-memory degree distribution diagnostic during candidate generation (Dimension A.5) without expanding the 9-configuration matrix or creating secondary configuration IDs.

### 3.2 Side-to-Move Graph Symmetry & Disjoint Subgraph Execution
In chess tactical dynamics, positions with White to move and positions with Black to move have distinct move options, active threats, and tempo rights.
- Candidate retrieval strictly filters by matching `sideToMove` (`q.turn == cand.turn`).
- Consequently, the full corpus graph naturally decomposes into two disjoint subgraphs:
  $$G = G_W \cup G_B, \quad V_W \cap V_B = \emptyset, \quad E(G_W, G_B) = \emptyset$$
  where exact inspection of Corpus A establishes $|V_W| = 5,025$ positions and $|V_B| = 4,975$ positions (total $|V| = 10,000$).
- **Mathematical Implication for Global Metrics:**
  Because $E(G_W, G_B) = \emptyset$, any global connected component cannot exceed $|V_W| = 5,025$ or $|V_B| = 4,975$. Hence, global $\text{GCC}_{\text{global}} \le \max(|V_W|, |V_B|) / 10,000 = 5,025 / 10,000 = 0.5025$ by mathematical necessity. Topological connectedness bounds (such as the $\text{GCC} \le 0.85$ gate) are therefore evaluated strictly within each turn-partitioned subgraph against their actual node counts:
  $$\text{GCC}_W = \frac{|V_{W, \text{largest}}|}{|V_W|}, \quad \text{GCC}_B = \frac{|V_{B, \text{largest}}|}{|V_B|}$$
  requiring $\max(\text{GCC}_W, \text{GCC}_B) \le 0.85$.
- **Thread Safety & Parallel Execution:**
  Because $V_W$ and $V_B$ are disjoint, $G_W$ and $G_B$ candidate generation, edge construction, and Leiden clustering are completely independent and share no mutable state. They may be executed concurrently on separate worker threads or sequentially with an explicit synchronization barrier before global metric aggregation.

---

## 4. Multi-Dimensional Graph Evaluation Framework

Evaluation is organized into four distinct analytical dimensions, ensuring graph mechanics, neighbourhood quality, clustering behavior, and chess semantics are never conflated:

```
┌────────────────────────────────────────────────────────────────────────┐
│                   Graph Validation Evaluation Suite                     │
├───────────────────┬───────────────────┬───────────────────┬────────────┤
│   Dimension A     │   Dimension B     │   Dimension C     │Dimension D │
│Graph Construction │Neighbourhood Qual.│  Leiden Behavior  │Practical / │
│   & Topology      │  & Reciprocity    │   & Stability     │Chess Useful│
├───────────────────┼───────────────────┼───────────────────┼────────────┤
│• Node/Edge Counts │• Corpus Recip. MNN│• Community Count  │• Motif Reps│
│• Isolate Rate     │• Strict/Rescue R  │• Size Distribution│• Pawn/Piece│
│• Degree (P50..Max)│• Cross-Conf Overl.│• RB / NG Modularity  Coherence │
│• Components (GCC) │• D16 Proxy Overlap│• Seed Stability   │• Centroid  │
│• Resource Profile │  (Q250 Probe)     │• Resolution Sweep │  Separation│
└───────────────────┴───────────────────┴───────────────────┴────────────┘
```

### 4.1 Dimension A: Graph Construction & Topological Mechanics
Evaluates the physical topology and mathematical connectivity of the constructed graphs:
1. **Node Count ($|V|$) & Edge Count ($|E|$):** Total vertices ($|V|=10,000$, with $|V_W|=5,025$ and $|V_B|=4,975$) and undirected edges $|E| = |E_W| + |E_B|$.
2. **Isolated Node Proportion ($P_{\text{isolate}}$):** Fraction of positions with degree zero ($d(u) = 0$):
   $$P_{\text{isolate}} = \frac{1}{|V|} \sum_{u \in V} \mathbb{I}(d(u) == 0)$$
   *Provisional Diagnostic Gate:* $P_{\text{isolate}} \le 15.0\%$ to detect severe edge starvation.
3. **Degree Distribution & Unthresholded Degree Diagnostics:**
   - Thresholded degree metrics under production floor ($\theta_{\text{floor}} = 0.40$): Median degree ($d_{50}$), P90 ($d_{90}$), P99 ($d_{99}$), and Maximum degree ($d_{\max}$).
   - **Expanded Unthresholded Degree Diagnostics ($\theta_{\text{floor}} = 0.00$):** To detect whether the static floor threshold $\theta_{\text{floor}} = 0.40$ induces artificial edge starvation on sparser dynamic vectors, candidate generation also records the full unthresholded structural $K$-NN degree profile:
     - `unthresholdedDegreeMedian`, `unthresholdedDegreeP90`, `unthresholdedDegreeP99`, `unthresholdedDegreeMax`, and `unthresholdedIsolateRate`.
     - *Exclusion of Top-1 Rescue:* Unthresholded degree diagnostics evaluate pure mutual $K$-NN graph degrees with similarity threshold set to $\theta_{\text{floor}} = 0.00$, and with Top-1 rescue edges strictly disabled ($E_{\text{rescue}} = \emptyset$). This isolates the purely structural nearest-neighbour reciprocity of the dynamic embedding space from both threshold-induced edge pruning and asymmetric rescue additions.
   - Verifies absence of pathological hub formation ($d_{\max} \le 5K$) and quantifies degree truncation induced by cosine floor filtering.
4. **Connected Component Structure:**
   - Evaluated within disjoint turn subgraphs ($V_W$ and $V_B$):
     $$\text{GCC}_W = \frac{|V_{W, \text{largest}}|}{|V_W|}, \quad \text{GCC}_B = \frac{|V_{B, \text{largest}}|}{|V_B|}, \quad \text{GCC}_{\max} = \max(\text{GCC}_W, \text{GCC}_B)$$
   - Total number of connected components ($N_{\text{comp}}$): Count of multi-node connected components ($|V_i| \ge 2$). Degree-0 isolated nodes are excluded from $N_{\text{comp}}$ and tracked strictly via $P_{\text{isolate}}$.
   - Component size distribution: reveals whether the graph forms a single uninformative hairball or fractures into thousands of disconnected fragments.
5. **Edge Weight Distribution:**
   - Mean, median, P10, and P90 of edge cosine similarities.
   - Verifies that edge weights have sufficient dynamic range rather than collapsing to a narrow interval.
6. **Computational Resource Efficiency (Planning Estimates):**
   - Full 10,000-node graph construction wall-clock time ($T_{\text{graph}}$) and peak heap memory ($\Delta M_{\text{heap}}$), recorded as empirical benchmarks during execution.

### 4.2 Dimension B: Full-Corpus Neighbourhood Quality & Reciprocity
Expands the localized $Q_{250}$ retrieval findings to global graph-wide edge consistency:
1. **Full-Corpus Reciprocal MNN Rate ($\text{Recip}_{\text{global}}$):**
   Proportion of directed candidate relationships that achieve mutual nearest-neighbour symmetry across all 10,000 nodes:
   $$\text{Recip}_{\text{global}}(K) = \begin{cases} \frac{2 \cdot |E_{\text{mutual}}|}{\sum_{u \in V} \min(K, |C(u)|)} & \text{if } \sum_{u \in V} \min(K, |C(u)|) > 0 \\ 0.0 & \text{otherwise} \end{cases}$$
   where $|C(u)|$ is the retrieved candidate count for node $u$ (up to $N=200$).
2. **Strict Mutual vs Top-1 Rescue Composition:**
   Measures what proportion of graph edges originate from strict mutual top-$K$ vs disjoint top-1 rescue fallbacks:
   $$R_{\text{strict}} = \begin{cases} \frac{|E_{\text{mutual}}|}{|E|} & \text{if } |E| > 0 \\ 0.0 & \text{if } |E| == 0 \end{cases}, \quad R_{\text{rescue}} = \begin{cases} \frac{|E_{\text{rescue}}|}{|E|} & \text{if } |E| > 0 \\ 0.0 & \text{if } |E| == 0 \end{cases}$$
   where $E_{\text{rescue}} = \{ (u, v) \notin E_{\text{mutual}} : \text{sim}(u, v) \ge \theta_{\text{top1}} \land (v == \text{Top1}(u) \lor u == \text{Top1}(v)) \}$, ensuring $E_{\text{mutual}} \cap E_{\text{rescue}} = \emptyset$ and $R_{\text{strict}} + R_{\text{rescue}} = 1.0$.
   *Provisional Diagnostic Gate:* $R_{\text{strict}} \ge 75.0\%$ to ensure the graph is dominated by mutual nearest neighbours rather than asymmetric rescues.
3. **Cross-Configuration Neighbourhood Jaccard Overlap:**
   Measures neighbourhood stability between representation conditions (Unfiltered vs TH 0.7 vs TH 0.5) at matching $K$:
   $$J_{\text{conf}}(A, B) = \frac{1}{|V|} \sum_{u \in V} J_u(A, B)$$
   where $J_u(A, B) = \frac{|N_A(u) \cap N_B(u)|}{|N_A(u) \cup N_B(u)|}$ for adjacent graph neighbours $N_A(u)$ and $N_B(u)$. If $|N_A(u) \cup N_B(u)| == 0$ (degree 0 in both), $J_u(A, B) = 1.0$.
4. **Reference Neighbourhood Agreement on $Q_{250}$ (Proxy Validation):**
   Evaluates agreement between graph neighbours $N_{\text{graph}}(q)$ and the top $K$ candidate positions from the D16 ground truth cache $N_{\text{ref}, K}(q)$ (filtered by matching turn) for each query $q \in Q_{250}$:
   $$\text{Yield}_K(q) = \frac{|N_{\text{graph}}(q) \cap N_{\text{ref}, K}(q)|}{K}, \quad \bar{Y}_K = \frac{1}{|Q_{250}|} \sum_{q \in Q_{250}} \text{Yield}_K(q)$$
   with fixed denominator $K$. If $d(q) == 0$, $\text{Yield}_K(q) = 0.0$.
   - **Explicit Proxy Qualification:** This metric is strictly documented as an *engine-derived heuristic proxy agreement*, not human ground truth.

### 4.3 Dimension C: Leiden Clustering Behavior & Partition Stability
Evaluates whether the Leiden algorithm produces robust, well-distributed community structures:
1. **Community Count & Size Distribution:**
   - Evaluated strictly over non-isolate communities ($|C_k| \ge 1$, where member positions have $d(u) > 0$). Isolated nodes ($d=0$, `cluster_id = null`) are strictly excluded from community statistics.
   - Total detected communities $N_{\text{comm}} = N_{\text{comm}, W} + N_{\text{comm}, B}$.
   - Median, mean, P10, and P90 of community sizes ($|C_k|$).
   - Singleton community proportion:
     $$P_{\text{singleton}} = \begin{cases} \frac{|\{C_k : |C_k| = 1\}|}{N_{\text{comm}}} & \text{if } N_{\text{comm}} > 0 \\ 0.0 & \text{otherwise} \end{cases}$$
   - Very small community proportion:
     $$P_{\text{small}} = \begin{cases} \frac{|\{C_k : |C_k| \le 5\}|}{N_{\text{comm}}} & \text{if } N_{\text{comm}} > 0 \\ 0.0 & \text{otherwise} \end{cases}$$
2. **Leiden Objective & Mathematical Resolution Semantics:**
   - **CWTS Leiden Implementation Trace:**
     In `PositionLeidenCommunityDetector.kt`, the CWTS `Network` is constructed with `setNodeWeightsToTotalEdgeWeights = true`. For any node $i$, its node weight is set to its weighted degree $k_i = \sum_j A_{ij}$. For a cluster $c \subseteq V$, the cluster weight is $K_c = \sum_{i \in c} k_i$.
   - **Mathematical Validation of Resolution Conversion:**
     CWTS `LeidenAlgorithm` (extending `CPMClusteringAlgorithm`) defines the internal quality function:
     $$\mathcal{Q}_{\text{CWTS}} = \frac{1}{2m} \left[ \sum_c 2 e_c - \gamma_{\text{cpm}} \sum_c K_c^2 \right]$$
     Substituting the production conversion $\gamma_{\text{cpm}} = \frac{\gamma_{\text{rb}}}{2m}$:
     $$\mathcal{Q}_{\text{CWTS}} = \frac{1}{2m} \sum_c \left[ 2 e_c - \frac{\gamma_{\text{rb}}}{2m} K_c^2 \right] = \sum_c \left[ \frac{e_c}{m} - \gamma_{\text{rb}} \left(\frac{K_c}{2m}\right)^2 \right] = Q_{\text{RB}}(\gamma_{\text{rb}})$$
     which proves that CWTS `LeidenAlgorithm` under this conversion **strictly optimizes degree-weighted Reichardt–Bornholdt modularity $Q_{\text{RB}}(\gamma_{\text{rb}})$**, rather than Traag's unweighted Constant Potts Model ($\gamma n_c^2$).
   - **Local Subgraph Resolution Scaling:**
     Because candidate generation strictly partitions by side-to-move, Leiden community detection is executed independently on $G_W$ and $G_B$. To maintain exact modularity semantics on each subgraph, resolution scaling uses local subgraph edge weights:
     $$\gamma_{\text{cpm}, W} = \frac{\gamma_{\text{rb}}}{2 m_W}, \quad \gamma_{\text{cpm}, B} = \frac{\gamma_{\text{rb}}}{2 m_B}$$
     where $m_W = \sum_{e \in E_W} w_e$ and $m_B = \sum_{e \in E_B} w_e$.
   - **Modularity Metrics Reported:**
     - Reichardt–Bornholdt Modularity $Q_{\text{RB}}(\gamma_{\text{rb}})$ at production default $\gamma_{\text{rb}} = 1.25$.
     - Standard Newman–Girvan Modularity $Q_{\text{NG}} = Q_{\text{RB}}(1.00)$ computed as an extrinsic diagnostic.
   - **Methodological Qualification & Limitations:**
     Modularity is susceptible to the resolution limit (Fortunato & Barthelemy, 2007) and can be high even in random graphs. Modularity scores are reported strictly as optimization diagnostics, **never as standalone proof of chess clustering quality**.
3. **Seed Stability (Algorithmic Determinism Across Randomness):**
   Evaluated across all 9 configurations by executing Leiden with random seeds $\{42L, 43L, 44L\}$:
   - Evaluated over positions that are assigned non-null clusters in both partitions: $V_{\text{eval}} = \{u \in V : c_1(u) \ne \text{null} \land c_2(u) \ne \text{null}\}$.
   - **Normalized Mutual Information (NMI):**
     $$\text{NMI}(C_1, C_2) = \frac{2 \cdot I(C_1; C_2)}{H(C_1) + H(C_2)} \in [0.0, 1.0]$$
   - **Variation of Information (VI):**
     $$\text{VI}(C_1, C_2) = H(C_1 | C_2) + H(C_2 | C_1)$$
   - **Stability Gate Aggregation:** Evaluates pairwise stability against baseline seed $42L$:
     $$\text{NMI}_{\min} = \min(\text{NMI}(C_{42}, C_{43}), \text{NMI}(C_{42}, C_{44}))$$
     requiring $\text{NMI}_{\min} \ge 0.90$.
4. **Resolution Sensitivity Analysis:**
   Evaluates partition behavior on primary candidate configurations (`G_D10_UNF_K25`, `G_D10_TH07_K25`, `G_D10_TH05_K25`) under Reichardt–Bornholdt resolution perturbations:
   $$\gamma_{\text{rb}} \in \{1.00, 1.25, 1.50\}$$
5. **Cross-Configuration Partition Comparison & Isolate Tracking Protocol:**
   When comparing partitions across representation conditions (Unfiltered vs TH 0.7 vs TH 0.5):
   - **Common-Node Partition Distance:** $\text{NMI}_{\text{common}}$ and $\text{VI}_{\text{common}}$ evaluated strictly on positions non-isolated in both partitions:
     $$V_{\text{common}} = \{ u \in V : c_A(u) \ne \text{null} \land c_B(u) \ne \text{null} \}$$
   - **Isolate Coverage & Overlap Reporting:**
     Tracks isolate sets $V_{\text{iso}, A}$ and $V_{\text{iso}, B}$. Reports:
     - Isolate counts $|V_{\text{iso}, A}|, |V_{\text{iso}, B}|$ and rates.
     - Jaccard isolate overlap: $J_{\text{iso}}(A, B) = \frac{|V_{\text{iso}, A} \cap V_{\text{iso}, B}|}{|V_{\text{iso}, A} \cup V_{\text{iso}, B}|}$.
     - Transition counts: Connected $\to$ Isolated ($|V_{\text{conn}, A} \cap V_{\text{iso}, B}|$) and Isolated $\to$ Connected ($|V_{\text{iso}, A} \cap V_{\text{conn}, B}|$).
   - **Full-Corpus Partition Distance:** $\text{NMI}_{\text{full}}$ and $\text{VI}_{\text{full}}$ evaluated across all 10,000 nodes, where each isolate $u \in V_{\text{iso}}$ is assigned a unique singleton cluster ID ($c(u) = -u - 1$). This guarantees that excluding isolates from primary NMI never conceals substantial differences in graph coverage.

### 4.4 Dimension D: Practical Usefulness & Chess-Semantic Grounding
Bridge the gap between graph topology and genuine chess similarity:
1. **Intra-Community Pairwise Coherence & Inter-Cluster Separation:**
   - **Pooled Pair-Weighted Mean Intra-Community Pairwise Cosine Similarity ($\bar{S}_{\text{intra}}$):**
     To ensure rigorous mathematical comparability with the random position-pair baseline and eliminate trivial coherence inflation from singleton communities, intra-community dynamic similarity is computed as the pooled, pair-weighted mean across all distinct within-community position pairs:
     Let $\mathcal{P}_{\text{intra}} = \bigcup_{k : |C_k| \ge 2} \{ (u, v) : u < v, u \in C_k, v \in C_k \}$ be the set of distinct within-community position pairs across all multi-member communities.
     The total number of distinct within-community pairs is:
     $$N_{\text{pairs, intra}} = |\mathcal{P}_{\text{intra}}| = \sum_{k : |C_k| \ge 2} \binom{|C_k|}{2}$$
     The pooled mean intra-community cosine similarity is:
     $$\bar{S}_{\text{intra}} = \begin{cases} \frac{1}{N_{\text{pairs, intra}}} \sum_{k : |C_k| \ge 2} \sum_{u < v \in C_k} \text{sim}(\mathbf{v}_u, \mathbf{v}_v) & \text{if } N_{\text{pairs, intra}} > 0 \\ 0.0 & \text{otherwise} \end{cases}$$
     Singletons ($|C_k| = 1$) contain zero internal pairs and are strictly excluded from both numerator and denominator, eliminating trivial $1.0$ self-similarity bias. This pooled, pair-weighted mean weights each distinct within-community pair equally, directly matching the sampling structure of the 10,000 random position pairs $\bar{S}_{\text{random}}$.
   - **Inter-Cluster Centroid Cosine Similarity ($\bar{S}_{\text{inter}}$):**
     Centroid vectors $\mathbf{c}_k = \frac{1}{|C_k|} \sum_{u \in C_k} \mathbf{v}_u$ are computed for each community. Mean pairwise cosine similarity among centroids of the top 5 largest communities:
     $$\bar{S}_{\text{inter}} = \frac{1}{\binom{5}{2}} \sum_{1 \le j < k \le 5} \text{sim}(\mathbf{c}_j, \mathbf{c}_k)$$
   - **Inter-Cluster Centroid Cosine Distance ($D_{\text{inter}}$):**
     $$D_{\text{inter}} = 1.0 - \bar{S}_{\text{inter}}$$
     where higher distance unambiguously reflects greater tactical separation between distinct communities.
   - **Representation-Specific Baseline Random Pairwise Similarity ($\bar{S}_{\text{random}}$):**
     Because score-difference filtering changes vector sparsity and term distribution, the baseline random pairwise cosine similarity is computed independently for each representation condition (Unfiltered, TH 0.7, TH 0.5):
     - Drawn from 10,000 random distinct position pairs $(u, v)$ with matching turn ($u.\text{turn} == v.\text{turn}, u \ne v$) using deterministic seed $42L$.
     - $\bar{S}_{\text{random}} = \frac{1}{10,000} \sum_{i=1}^{10,000} \text{sim}(\mathbf{v}_{u_i}, \mathbf{v}_{v_i})$.
   - **Intra-to-Random Ratio:** The ratio $\bar{S}_{\text{intra}} / \bar{S}_{\text{random}}$ is reported as a descriptive summary of community concentration relative to chance.
2. **Qualitative Motif Sampling & Boundary Inspection Protocol:**
   - Deterministic sampling protocol (tie-broken by community ID ascending):
     - Top 5 largest communities.
     - 5 median-sized communities (20–50 positions).
     - 5 small boundary communities (5–10 positions).
   - For each sampled community:
     - Inspect up to 3 positions closest to the centroid (core members).
     - Inspect up to 3 positions farthest from the centroid (boundary/fringe members).
     - If $|C_k| < 6$, inspect all available members without truncation.
   - Evaluate whether positions share identifiable chess motifs:
     - Pawn structure classification (e.g. French Winawer, Sicilian Dragon, Isolated Queen's Pawn).
     - King safety & attacking motifs (e.g. opposite-side castling pawn storms, piece sacrifices on h7/g7).
     - Piece activity & tactical themes (e.g. open d-file rook pressure, knight outposts on d5/e5).
3. **Evidence Requirements Before Production Adoption (Informational Policy - Out of Test Scope):**
   Before any dynamic graph configuration can be certified for production deployment, the following multi-attribute criteria must be satisfied:
   - Intra-cluster pairwise dynamic similarity substantially exceeds the representation-specific random baseline pairs ($\bar{S}_{\text{intra}} > \bar{S}_{\text{random}}$) with meaningful tactical concentration.
   - Community boundaries separate distinct tactical themes rather than partitioning identical structures arbitrarily.
   - Qualitative inspection confirms core positions share recognizable structural/tactical motifs.
   *(Note: The ratio $\bar{S}_{\text{intra}} / \bar{S}_{\text{random}}$ is a descriptive comparative metric, not a hard numeric acceptance gate. Passing technical diagnostic gates in Section 6 certifies mathematical tractability, NOT chess-semantic quality. Production adoption certification is an engineering/domain decision, strictly out of scope for test execution).*

---

## 5. Research Design, Controls & Invariants

### 5.1 Controlled Variables & Exact Inputs
- **Corpus A:** Exactly 10,000 Grandmaster positions (`corpus_a.json`, SHA-256 `56e3fe2135ae4cd14c57b469499b67c3beb956044d9de341a9477b5aebc6ef60`), array-indexed $0 \le u < 10,000$.
- **Engine Cache:** Complete Depth-10 MultiPV-3 cache (`engine_evaluation_cache_d10_mpv3.json`, SHA-256 `371f3c127657b81ae8b61dc986593070744238eeba5612affeb2eb7d7122a0d3`).
- **Ground Truth Cache:** Complete Depth-16 MultiPV-1 cache (`engine_evaluation_cache_d16_mpv1.json`, SHA-256 `142aa3e56629843241484f4e8167c4f9f70af146d0630c07df9930e439c5ae36`).
- **Candidate Pool Budget:** Fixed at $N=200$ for all candidate retrievals, consistent with Issue #723.
- **Tie-Breaking Rule:** Strict canonical 3-tuple sort key for ranking candidates $v$ for query $u$:
  1. Dynamic Cosine similarity $\text{sim}(u, v)$ descending (`Double`)
  2. Canonical FEN $v.\text{canonicalFen}$ ascending (`String`)
  3. Position UUID string $v.\text{positionId}$ ascending (`String`)
- **Undirected Edge Canonicalization:** Undirected edge between positions $u$ and $v$ is ordered by integer corpus index:
  $$\text{canonicalEdge}(u, v) = (u, v) \quad \text{where } u.\text{index} < v.\text{index}$$

### 5.2 Deterministic Edge Construction & Origin Tracking
- Self-edges ($u == v$) are discarded unconditionally during edge collection.
- Multi-edges are deduplicated using canonical integer index pairs $(u < v)$.
- Edge origin is tracked via research-scoped data structures:
  ```kotlin
  data class ResearchGraphEdge(
      val u: Int,
      val v: Int,
      val weight: Double,
      val origin: EdgeOrigin
  )
  enum class EdgeOrigin { MUTUAL_TOP_K, TOP_1_RESCUE }
  ```
- Undirected edge weight is stored as the cosine similarity $\text{sim}(u, v) \in [0.0, 1.0]$.

### 5.3 Staged vs Full 9-Configuration Execution Trade-off Analysis
We analyze whether to execute a staged subset or all 9 configurations:
- **Computational Cost per Configuration (Unverified Planning Estimates):**
  - 10,000 candidate retrievals via BM25 inverted index: ~1.5 seconds.
  - Cosine similarity ranking & Relaxed MNN edge filtering: ~0.8 seconds.
  - CWTS Leiden clustering (10 iterations $\times$ 3 seeds): ~1.2 seconds.
  - Metric computation: ~0.5 seconds.
  - Total planning estimate per configuration: **$\approx 4.0\text{ seconds}$**.
- **Full 9-Configuration Batch Runtime (Unverified Planning Estimate):**
  $$9 \times 4.0\text{ s} \approx \mathbf{36.0\text{ seconds}}$$
- **Trade-off Decision:**
  Because the total estimated wall-clock runtime for all 9 configurations is under 40 seconds and estimated to consume $< 250\text{ MB}$ of heap, **a staged reduction is unnecessary and scientifically undesirable**. Executing the complete $3 \times 3$ factorial design provides full topological trade-off curves with zero missing data cells, zero confounding, and immediate cross-condition comparisons. All timings and memory footprints will be empirically benchmarked and reported during Task G3/G4 execution.

### 5.4 Seed and Resolution Protocol
- **Primary Seed:** $42L$ (pre-registered baseline across all 9 configurations).
- **Stability Seeds:** $\{43L, 44L\}$ evaluated across **all 9 configurations** to compute pairwise NMI and VI stability.
- **Baseline Resolution:** $\gamma_{\text{rb}} = 1.25$ (production default).
- **Resolution Perturbations:** $\gamma_{\text{rb}} \in \{1.00, 1.50\}$ evaluated on the 3 primary candidate configurations: `G_D10_UNF_K25`, `G_D10_TH07_K25`, and `G_D10_TH05_K25`.
- **Resolution Sweep Seed Protocol:** Resolution perturbations are evaluated using the fixed baseline seed $42L$, holding the random seed constant while varying the resolution parameter.

---

## 6. Acceptance, Viability & Failure Criteria

### 6.1 Graph Viability Gates (Provisional Technical Diagnostic Gates)
A graph configuration is classified as **VIABLE** for community clustering if and only if:
1. **Connectedness & Isolate Bound:** Isolated node proportion $P_{\text{isolate}} \le 15.0\%$.
2. **Giant Component Bound:** Evaluated per turn subgraph:
   $$\max(\text{GCC}_W, \text{GCC}_B) \le 0.85$$
   ensuring neither color's subgraph degenerates into an undifferentiated single block.
3. **Reciprocal Edge Dominance:** At least $75.0\%$ of edges originate from mutual top-$K$ rather than top-1 rescue fallbacks ($R_{\text{strict}} \ge 0.75$).
4. **Degree Sanity:** Maximum degree does not exceed $5 \times K$ ($d_{\max} \le 5K$), preventing pathological hub dominance.

### 6.2 Clustering Stability Gates (Provisional Technical Diagnostic Gates)
A community partition is classified as **STABLE** if and only if:
1. **Algorithmic Determinism (Seed Stability):** Minimum pairwise common-node NMI against baseline seed $42L$ satisfies:
   $$\text{NMI}_{\min} = \min(\text{NMI}(C_{42}, C_{43}), \text{NMI}(C_{42}, C_{44})) \ge 0.90$$
2. **Fragmentation Guard:** Singleton communities comprise $\le 20.0\%$ of detected non-isolate clusters:
   $$P_{\text{singleton}} \le 0.20$$
3. **Meaningful Granularity:** Total detected non-isolate communities $N_{\text{comm}} \in [50, 500]$ globally (and $N_{\text{comm}, W}, N_{\text{comm}, B} \in [25, 250]$).

### 6.3 Methodological Interpretation of Diagnostic Gates
- **Provisional Nature of Gates:** The numerical thresholds in §6.1 and §6.2 are **provisional technical diagnostic gates**, established to flag pathological topological degeneration (e.g. giant hairballs, extreme isolate rates, or algorithmic instability).
- **No Equivalence with Chess-Semantic Quality:** Passing these technical gates is a prerequisite for mathematical tractability, but **does not establish chess-semantic quality**. A graph configuration may pass all viability and stability gates while clustering tactically unrelated positions together. Ground truth chess validity is evaluated strictly through Dimension D metrics and qualitative master-level structural review.

### 6.4 Gate Failure Control Flow & Containment Policy
- **Non-Aborting Diagnostic Execution:** If any graph configuration violates one or more viability or stability gates:
  1. The execution **does not abort or throw an unhandled exception**.
  2. The configuration result record flags `"isViable": false` or `"isStable": false` with an explicit list of `"violatedGates": ["GCC_EXCEEDED", ...]`.
  3. Full diagnostic metrics across all 4 dimensions are computed and committed to the results artifact to provide actionable scientific visibility into failure modes.
  4. The completion receipt records `"status": "COMPLETE_GATE_FAILURE"`.

---

## 7. Artifact Schemas & Transactional Verification Contracts

### 7.1 Primary Results Artifact Schema (`depth10_graph_validation_results.json`)
The primary output artifact is committed as an atomic JSON document with the following schema:

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "Depth10GraphValidationResults",
  "type": "object",
  "required": ["metadata", "configurations", "resolutionSweep", "randomBaselines"],
  "properties": {
    "metadata": {
      "type": "object",
      "required": ["specId", "revision", "corpusSize", "whiteCount", "blackCount", "candidateBudgetN", "executionTimestamp", "jvmVersion"],
      "properties": {
        "specId": { "type": "string", "const": "SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-GRAPH-VALIDATION" },
        "revision": { "type": "string" },
        "corpusSize": { "type": "integer", "const": 10000 },
        "whiteCount": { "type": "integer", "const": 5025 },
        "blackCount": { "type": "integer", "const": 4975 },
        "candidateBudgetN": { "type": "integer", "const": 200 },
        "executionTimestamp": { "type": "string" },
        "jvmVersion": { "type": "string" }
      }
    },
    "randomBaselines": {
      "type": "object",
      "required": ["unfiltered", "th07", "th05", "sampleSize", "seed"],
      "properties": {
        "unfiltered": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
        "th07": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
        "th05": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
        "sampleSize": { "type": "integer", "const": 10000 },
        "seed": { "type": "integer", "const": 42 }
      }
    },
    "configurations": {
      "type": "array",
      "minItems": 9,
      "maxItems": 9,
      "items": {
        "type": "object",
        "required": [
          "configurationId", "representation", "thresholdPawns", "k", "floorThreshold", "top1Threshold",
          "dimensionA_topology", "dimensionB_neighbourhood", "dimensionC_clustering", "dimensionD_semantics",
          "isViable", "isStable", "violatedGates"
        ],
        "properties": {
          "configurationId": { "type": "string" },
          "representation": { "type": "string", "enum": ["UNFILTERED", "TH_0_7", "TH_0_5"] },
          "thresholdPawns": { "type": ["number", "null"] },
          "k": { "type": "integer", "enum": [10, 25, 40] },
          "floorThreshold": { "type": "number", "const": 0.40 },
          "top1Threshold": { "type": "number", "const": 0.65 },
          "dimensionA_topology": {
            "type": "object",
            "required": [
              "nodeCount", "edgeCount", "edgeCountWhite", "edgeCountBlack",
              "isolateCount", "isolateRate",
              "degreeMedian", "degreeP90", "degreeP99", "degreeMax",
              "unthresholdedDegreeMedian", "unthresholdedDegreeP90", "unthresholdedDegreeP99", "unthresholdedDegreeMax", "unthresholdedIsolateRate",
              "numComponents", "gccWhite", "gccBlack", "gccMax",
              "edgeWeightMean", "edgeWeightMedian", "edgeWeightP10", "edgeWeightP90",
              "constructionTimeMs", "peakHeapDeltaMb"
            ],
            "properties": {
              "nodeCount": { "type": "integer", "const": 10000 },
              "edgeCount": { "type": "integer", "minimum": 0 },
              "edgeCountWhite": { "type": "integer", "minimum": 0 },
              "edgeCountBlack": { "type": "integer", "minimum": 0 },
              "isolateCount": { "type": "integer", "minimum": 0, "maximum": 10000 },
              "isolateRate": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "degreeMedian": { "type": "number", "minimum": 0.0 },
              "degreeP90": { "type": "number", "minimum": 0.0 },
              "degreeP99": { "type": "number", "minimum": 0.0 },
              "degreeMax": { "type": "integer", "minimum": 0 },
              "unthresholdedDegreeMedian": { "type": "number", "minimum": 0.0 },
              "unthresholdedDegreeP90": { "type": "number", "minimum": 0.0 },
              "unthresholdedDegreeP99": { "type": "number", "minimum": 0.0 },
              "unthresholdedDegreeMax": { "type": "integer", "minimum": 0 },
              "unthresholdedIsolateRate": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "numComponents": { "type": "integer", "minimum": 0 },
              "gccWhite": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "gccBlack": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "gccMax": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "edgeWeightMean": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "edgeWeightMedian": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "edgeWeightP10": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "edgeWeightP90": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "constructionTimeMs": { "type": "integer", "minimum": 0 },
              "peakHeapDeltaMb": { "type": "number" }
            }
          },
          "dimensionB_neighbourhood": {
            "type": "object",
            "required": [
              "reciprocalMnnRateGlobal", "strictEdgesCount", "rescueEdgesCount", "strictRatio", "rescueRatio", "refNeighbourAgreementQ250",
              "jaccardOverlapVsUnfiltered", "jaccardOverlapVsTh07", "jaccardOverlapVsTh05"
            ],
            "properties": {
              "reciprocalMnnRateGlobal": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "strictEdgesCount": { "type": "integer", "minimum": 0 },
              "rescueEdgesCount": { "type": "integer", "minimum": 0 },
              "strictRatio": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "rescueRatio": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "refNeighbourAgreementQ250": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "jaccardOverlapVsUnfiltered": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "jaccardOverlapVsTh07": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "jaccardOverlapVsTh05": { "type": "number", "minimum": 0.0, "maximum": 1.0 }
            }
          },
          "dimensionC_clustering": {
            "type": "object",
            "required": [
              "communityCount", "communityCountWhite", "communityCountBlack",
              "sizeMedian", "sizeMean", "sizeP10", "sizeP90",
              "singletonCount", "singletonRate", "smallCommunityCount", "smallCommunityRate",
              "reichardtBornholdtModularity", "newmanGirvanModularity",
              "nmiSeed42Vs43Common", "nmiSeed42Vs44Common", "nmiMinCommon",
              "viSeed42Vs43Common", "viSeed42Vs44Common",
              "nmiSeed42Vs43Full", "nmiSeed42Vs44Full", "nmiMinFull",
              "viSeed42Vs43Full", "viSeed42Vs44Full",
              "isolateOverlapJaccardMin",
              "crossConfigNmiCommonVsUnfiltered", "crossConfigViCommonVsUnfiltered",
              "crossConfigNmiFullVsUnfiltered", "crossConfigViFullVsUnfiltered",
              "crossConfigIsolateJaccardVsUnfiltered",
              "crossConfigConnectedToIsolatedVsUnfiltered", "crossConfigIsolatedToConnectedVsUnfiltered"
            ],
            "properties": {
              "communityCount": { "type": "integer", "minimum": 0 },
              "communityCountWhite": { "type": "integer", "minimum": 0 },
              "communityCountBlack": { "type": "integer", "minimum": 0 },
              "sizeMedian": { "type": "number", "minimum": 0.0 },
              "sizeMean": { "type": "number", "minimum": 0.0 },
              "sizeP10": { "type": "number", "minimum": 0.0 },
              "sizeP90": { "type": "number", "minimum": 0.0 },
              "singletonCount": { "type": "integer", "minimum": 0 },
              "singletonRate": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "smallCommunityCount": { "type": "integer", "minimum": 0 },
              "smallCommunityRate": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "reichardtBornholdtModularity": { "type": "number", "minimum": -1.0, "maximum": 1.0 },
              "newmanGirvanModularity": { "type": "number", "minimum": -1.0, "maximum": 1.0 },
              "nmiSeed42Vs43Common": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "nmiSeed42Vs44Common": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "nmiMinCommon": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "viSeed42Vs43Common": { "type": "number", "minimum": 0.0 },
              "viSeed42Vs44Common": { "type": "number", "minimum": 0.0 },
              "nmiSeed42Vs43Full": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "nmiSeed42Vs44Full": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "nmiMinFull": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "viSeed42Vs43Full": { "type": "number", "minimum": 0.0 },
              "viSeed42Vs44Full": { "type": "number", "minimum": 0.0 },
              "isolateOverlapJaccardMin": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "crossConfigNmiCommonVsUnfiltered": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "crossConfigViCommonVsUnfiltered": { "type": "number", "minimum": 0.0 },
              "crossConfigNmiFullVsUnfiltered": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "crossConfigViFullVsUnfiltered": { "type": "number", "minimum": 0.0 },
              "crossConfigIsolateJaccardVsUnfiltered": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "crossConfigConnectedToIsolatedVsUnfiltered": { "type": "integer", "minimum": 0 },
              "crossConfigIsolatedToConnectedVsUnfiltered": { "type": "integer", "minimum": 0 }
            }
          },
          "dimensionD_semantics": {
            "type": "object",
            "required": ["intraClusterDynamicSimMean", "interClusterCentroidSimilarityMean", "interClusterCentroidDistanceMean", "intraOverRandomRatio"],
            "properties": {
              "intraClusterDynamicSimMean": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "interClusterCentroidSimilarityMean": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "interClusterCentroidDistanceMean": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
              "intraOverRandomRatio": { "type": "number", "minimum": 0.0 }
            }
          },
          "isViable": { "type": "boolean" },
          "isStable": { "type": "boolean" },
          "violatedGates": { "type": "array", "items": { "type": "string" } }
        }
      }
    },
    "resolutionSweep": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["configurationId", "rbResolution", "seed", "communityCount", "singletonRate", "reichardtBornholdtModularity"],
        "properties": {
          "configurationId": { "type": "string" },
          "rbResolution": { "type": "number", "enum": [1.00, 1.25, 1.50] },
          "seed": { "type": "integer", "const": 42 },
          "communityCount": { "type": "integer", "minimum": 0 },
          "singletonRate": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
          "reichardtBornholdtModularity": { "type": "number", "minimum": -1.0, "maximum": 1.0 }
        }
      }
    }
  }
}
```

### 7.2 Completion Receipt Schema (`depth10_graph_validation_results.json.complete`)
```json
{
  "targetFile": "depth10_graph_validation_results.json",
  "sha256": "8a7c...64-char-hex...",
  "recordCount": 9,
  "matrix": "3x3",
  "generatedAt": "2026-11-07T02:00:00Z",
  "status": "COMPLETE"
}
```
*Note:* If any configuration violated viability or stability gates, `status` is emitted as `"COMPLETE_GATE_FAILURE"`.

### 7.3 Fail-Closed Atomic Publication & Recovery Protocol
1. **Pre-Execution Invalidation:** On runner startup, before executing any graph construction or writing new outputs, any existing receipt (`depth10_graph_validation_results.json.complete`), existing results file (`depth10_graph_validation_results.json`), and any stale `.tmp` files (`depth10_graph_validation_results.json.tmp`, `depth10_graph_validation_results.json.complete.tmp`) are explicitly deleted (`Files.deleteIfExists`). This ensures that if the experiment aborts midway, no stale or obsolete results or receipts remain to be falsely interpreted as complete.
2. Results JSON is written to temporary staging path `depth10_graph_validation_results.json.tmp`.
3. The file stream is explicitly flushed and synced to physical storage.
4. The temporary file is atomically renamed to `depth10_graph_validation_results.json` via `java.nio.file.Files.move(tmpPath, finalPath, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)`.
5. **Fail-Closed on Non-Atomic Publication or I/O Failure:** If `Files.move` throws `AtomicMoveNotSupportedException` (e.g. across mount/filesystem boundaries) or any `IOException` occurs, the runner **fails closed**: it logs a critical error, aborts execution immediately with `IllegalStateException`, and emits **no** completion receipt. Non-atomic fallback sequences (such as copy followed by delete) are strictly forbidden, ensuring partial or unverified outputs can never appear valid.
6. SHA-256 checksum of the written `depth10_graph_validation_results.json` is computed and verified against the in-memory payload.
7. Receipt JSON is written to `depth10_graph_validation_results.json.complete.tmp`, flushed, synced, and atomically moved to `depth10_graph_validation_results.json.complete` via `Files.move(..., StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)`. If receipt atomic move fails, the runner fails closed with an exception and unlinks any partial receipt.

---

## 8. Threats to Validity

1. **Resolution Limit of Modularity:**
   CWTS Leiden optimizes modularity-like quality functions. In 10,000-node graphs, modularity has a theoretical resolution limit that can merge distinct tactical clusters.
   *Mitigation:* Evaluate multiple resolution values ($\gamma_{\text{rb}} \in \{1.00, 1.25, 1.50\}$) and evaluate intra-cluster centroid variance alongside modularity.
2. **Engine-Derived Reference Proxy vs Chess Ground Truth:**
   Depth-16 MultiPV-1 dynamic rankings are computed by Stockfish, not human grandmasters. High agreement with Depth-16 proves fidelity to deep engine search, not necessarily chess-aesthetic validity.
   *Mitigation:* Explicitly label D16 comparisons as heuristic engine-proxy agreement and conduct qualitative chess motif inspections.
3. **Static Threshold Carryover Risk:**
   Production thresholds (`floorThreshold = 0.40`) were tuned for static piece/pawn vectors. Dynamic continuation vectors may exhibit lower baseline cosine similarity.
   *Mitigation:* Benchmark both standard thresholding ($\theta_{\text{floor}} = 0.40$) and structural unthresholded $K$-NN ($\theta_{\text{floor}} = 0.00$) to detect artificial edge starvation.
4. **Candidate Pool Budget Truncation:**
   Restricting candidate retrieval to $N=200$ positions means potential mutual nearest neighbours outside the top 200 are excluded.
   *Mitigation:* Prior Issue #723 benchmarks demonstrated that $N=200$ captures >93% of accessible dynamic targets with 0.0% exhaustion; higher budgets yield diminishing returns.

---

## 9. Staging & Execution Plan Outline (For Subsequent Planning)

*Note: Execution is deferred until this specification is approved.*
- **Task G1: Dynamic Vector Adapter & Origin Tracking Model:** Adapter converting aggregated D10 tokens to sparse $L_2$-normalized dynamic vectors without static pawn/piece splitting; test-scoped `ResearchGraphEdge` data class.
- **Task G2: Full-Corpus BM25 Candidate Generation:** Batch inverted index generating top 200 candidates for all 10,000 positions with turn filtering.
- **Task G3: Full-Corpus Relaxed MNN Graph Construction:** Constructing the 9 graph configurations, evaluating turn-subgraph GCC, isolate proportions, and edge origin ratios ($R_{\text{strict}}, R_{\text{rescue}}$).
- **Task G4: Leiden Community Detection & Multi-Seed Stability:** Executing Leiden clustering across seeds $\{42L, 43L, 44L\}$ and resolution perturbations, computing NMI/VI stability metrics.
- **Task G5: Qualitative Motif Sampling & Diagnostic Reporting:** Programmatic centroid and boundary sampling; authoring comprehensive graph validation report with domain analysis.
- **Task G6: Transactional Serialization & Receipt Verification:** Atomic write of results JSON and completion receipt; test assertion verification in `Depth10GraphValidationExperimentTest.kt`.




