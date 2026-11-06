# Research Diagnostic Report: Full-Corpus Depth-10 MultiPV-3 Graph Validation & Clustering Evaluation

**Experiment ID:** `EXP-ISSUE-723-DEPTH10-GRAPH-VALIDATION`  
**Parent Issue:** GitHub Issue #723 (Dynamic Similarity Retrieval via Shallower Engine Search)  
**Specification:** `docs/staging/specs/2026-11-07-depth-10-multipv-3-graph-validation.md` (Revision 1.3)  
**Execution Worktree:** `ChessEcho/implement_issue_702_praxis`  
**Branch:** `research/issue-722-combined-filtering-dynamic-similarity`  
**Date:** 2026-11-07  
**Artifact Receipt:** `backend/src/test/resources/research/depth10_graph_validation_results.json.complete`  
**Results Artifact:** `backend/src/test/resources/research/depth10_graph_validation_results.json`  
**Status:** Completed Gracefully with Diagnostic Gate Recording (`COMPLETE_GATE_FAILURE`)  
**Companion Forensic Audit:** [`docs/research/issue-723-depth10-graph-validation-audit.md`](<local-path>)  

---

## Executive Summary

Following the adoption of **Depth-10 MultiPV-3** as the V1 dynamic representation baseline and the provisional selection of score-difference filtering thresholds ($\theta = 0.7\text{ pawns}$ and $\theta = 0.5\text{ pawns}$) in the Issue #723 factorial study, this research advances the investigation from candidate-level retrieval to **full-corpus graph construction and community structure validation**.

We evaluated a complete **$3 \times 3$ factorial experimental design** over the full **10,000 Grandmaster positions (Corpus A)** across four empirical dimensions:
1. **Dynamic Representations (3 conditions):** Unfiltered Baseline, Score-Filtered $\theta = 0.7\text{ pawns}$ ($70\text{ cp}$), and Score-Filtered $\theta = 0.5\text{ pawns}$ ($50\text{ cp}$).
2. **Candidate Neighbourhood Sizes ($K \in \{10, 25, 40\}$):** Relaxed Mutual Nearest Neighbour ($K$-MNN) graphs with cosine similarity edge scoring ($\theta_{\text{floor}} = 0.40$) and Top-1 asymmetric rescue ($\theta_{\text{top1}} = 0.65$).
3. **Multi-Seed Algorithmic Stability:** CWTS Leiden community detection executed across three independent seeds $\{42L, 43L, 44L\}$ per configuration.
4. **Modularity Resolution Sweep:** Systematic perturbation of the Reichardt–Bornholdt resolution parameter $\gamma_{\text{rb}} \in \{1.00, 1.25, 1.50\}$ on all $K=25$ configurations.

Following the execution of the experiment, an adversarial forensic audit was conducted (see companion document [`issue-723-depth10-graph-validation-audit.md`](<local-path>)). This report reconciles all empirical metrics with their verified mathematical and algorithmic definitions.

### Key Empirical Findings

1. **Intra-to-Random Ratio Dynamics and Sparsity Effects**:
   - Score-difference filtering increases the **intra-to-random similarity ratio** ($\bar{S}_{\text{intra}} / \bar{S}_{\text{random}}$) across all neighbourhood budgets $K$:
     - At $K=10$: Unfiltered achieves **$1.6630\times$**, while $\theta = 0.7$ achieves **$1.7367\times$** and $\theta = 0.5$ achieves **$1.7852\times$**.
     - At $K=25$: Unfiltered achieves **$1.5904\times$**, while $\theta = 0.7$ achieves **$1.6553\times$** and $\theta = 0.5$ achieves **$1.6900\times$**.
     - At $K=40$: Unfiltered achieves **$1.5041\times$**, while $\theta = 0.7$ achieves **$1.6230\times$** and $\theta = 0.5$ achieves **$1.6644\times$**.
   - *Forensic Deconstruction:* As established in the forensic audit (§3.1), absolute within-cluster similarity actually decreased slightly under filtering ($0.4165 \to 0.3961$ at $K=25$). The ratio increased because vector sparsification reduced the background random baseline even faster ($0.2619 \to 0.2393$). The ratio gain reflects background noise reduction rather than increased within-cluster cohesion.

2. **Relaxed MNN Graphs and Edge Composition**:
   - The strict mutual edge ratio ($R_{\text{strict}}$) exceeds **$86.2\%$** at $K=10$, **$95.2\%$** at $K=25$, and **$97.0\%$** at $K=40$, demonstrating that graphs at $K=25$ are dominated by reciprocal pairings.
   - The Top-1 rescue fallback added asymmetric edges for unreciprocated top-1 candidates with $\text{sim} \ge 0.65$ ($\sim 4.5\%$ of edges at $K=25$).
   - In-memory candidate array slicing and edge insertion completed in **$< 130\text{ ms}$** per configuration ($63\text{ ms}$ for $K=25$), following upstream full-corpus BM25 candidate generation and cosine dot product reranking (~3.5 minutes).

3. **High Modularity & Partition Characteristics**:
   - All configurations exhibit high modularity ($Q_{\text{RB}} \in [0.685, 0.787]$, $Q_{\text{NG}} \in [0.698, 0.793]$), confirming that continuation tokens induce non-random network structure partitioned strictly by turn.
   - Algorithmic stability across independent CWTS Leiden seeds reached $\text{NMI}_{\min} \in [0.731, 0.774]$ on common nodes ($\text{VI} \in [1.341, 2.028]$). While showing macroscopic consistency, approximately $25\%$ of positions shift community assignments between seeds due to stochastic tie-breaking.
   - Isolate nodes ($d=0$, comprising $1.68\%$ in $\theta=0.7$) were assigned `null` clusters and excluded from multi-member community metrics. Among connected vertices ($d \ge 1$), modularity optimization grouped all connected nodes into multi-member clusters, resulting in $0.00\%$ singletons.

4. **D16 Reference Divergence**:
   - Graph neighbour agreement with Depth-16 ground truth is low across all configurations: **$1.81\%$** (Unfiltered), **$1.84\%$** ($\theta = 0.7$), and **$1.86\%$** ($\theta = 0.5$) at $K=25$. On average, graph neighbours share only $\sim 0.46$ positions out of 25 with the D16 reference set, demonstrating that reciprocal graph topology diverges substantially from deep engine rankings.

5. **Diagnostic Gate Violations (`COMPLETE_GATE_FAILURE`)**:
   - The execution recorded all diagnostic metrics and completed gracefully with status `COMPLETE_GATE_FAILURE` due to two systematic topological characteristics:
     - **`GCC_EXCEEDED`**: Turn-subgraph Giant Connected Components reached $95.14\%$–$98.65\%$, exceeding the provisional $85.0\%$ gate. In chess, relaxed MNN connectivity with Top-1 rescue naturally links the majority of positions through opening pawn skeletons and shared king-safety themes, leaving only $1.0\%$–$3.3\%$ isolates.
     - **`NMI_STABILITY_BELOW_FLOOR`**: Minimum pairwise NMI across seeds was $0.7311$–$0.7738$, falling short of the stringent $0.90$ floor.
   - These gates were explicitly specified as provisional technical diagnostics of mathematical tractability, not arbiters of chess-semantic quality.

6. **Architectural Disposition**:
   - **`G_D10_TH07_K25` & `G_D10_TH05_K25`:** Maintained as **equal provisional research graph baselines**. Both configurations achieve balanced 55-community partitions ($27$/$28$ and $29$/$26$ per turn) and high modularity ($Q \approx 0.71$). `TH_0_5` provides slightly better seed stability ($\text{VI} = 1.3410$) and higher posting reduction ($-17.6\%$).
   - **Decommissioning $K=40$:** **Confirmed.** Under-partitions the corpus ($< 50$ clusters) and inflates edge count ($74,000$ edges).
   - **Production Recommendations:** **Withdrawn.** Recommending cluster-centroid reranking or index serialization is unsupported without end-to-end retrieval recall benchmarks.

---

## 1. Experimental Methodology & Architecture

### 1.1 Complete End-to-End Pipeline
The experiment executes strictly within the test harness (`backend/src/test/kotlin/com/chessecho/research/Depth10GraphValidationExperiment.kt`), tracing the complete pipeline from cached engine evaluations to community detection:

$$\text{D10 MPV3 Cache} \xrightarrow{\text{Model A Clamped}} \text{Sparse TF-IDF Vectors} \xrightarrow{\text{BM25 Retrieval } (N=200)} \text{Cosine Reranking} \xrightarrow{\text{Relaxed MNN}} \text{Graph } G \xrightarrow{\text{CWTS Leiden}} \text{Partitions}$$

1. **Input Data & Integrity**:
   - `corpus_a.json`: Exactly 10,000 Grandmaster positions (5,025 White to move, 4,975 Black to move). SHA-256: `56e3fe2135ae4cd14c57b469499b67c3beb956044d9de341a9477b5aebc6ef60`.
   - `engine_evaluation_cache_d10_mpv3.json`: Exactly 10,000 records. SHA-256: `a9e676b701bcbf7c67c8dcadfc5409559c5e71dd63a566bb7694939a85514f7b`.
   - `engine_evaluation_cache_d16_mpv1.json`: Exactly 10,252 records. SHA-256: `142aa3e56629843241484f4e8167c4f9f70af146d0630c07df9930e439c5ae36`.
   - All checksums verified before execution. Zero production code modified.

2. **Dynamic Vector Adapter**:
   - Model A Summed Clamped aggregation: Action tokens (`!`) summed across retained variations; episode flag tokens (`?`) clamped to $1.0$.
   - Robertson–Spärck Jones IDF with $+0.5$ smoothing computed independently per representation:
     $$\text{IDF}(t) = \max\left(0, \ln\left(1 + \frac{N_{\text{total}} - \text{df}(t) + 0.5}{\text{df}(t) + 0.5}\right)\right)$$
   - Vectors represented as sparse $L_2$-normalized token maps $\|\mathbf{v}\|_2 = 1.0$, avoiding static pawn/piece prefix splitting.

3. **Candidate Generation & Cosine Reranking**:
   - Partitioned by active turn: White positions retrieve only White candidates; Black retrieve only Black.
   - Lucene-style BM25 candidate scoring ($k_1 = 1.2, b = 0.75$) matching `DynamicTacticalScorer.bm25Score` over an inverted index, retrieving top $N=200$ candidates per position.
   - Full cosine dot product reranking of all $2,000,000$ candidate pairs:
     $$\text{sim}(u, v) = \mathbf{v}_u \cdot \mathbf{v}_v = \sum_{t \in u \cap v} \mathbf{v}_u(t) \cdot \mathbf{v}_v(t) \in [0.0, 1.0]$$

4. **Relaxed Mutual Nearest Neighbour (MNN) Graph Construction**:
   - Evaluated using production-aligned thresholds: $\theta_{\text{floor}} = 0.40$ and $\theta_{\text{top1}} = 0.65$.
   - Symmetric undirected graph edge added if:
     - **Mutual Top-$K$ (Strict):** $v \in \text{TopK}(u) \land u \in \text{TopK}(v)$ with $\text{sim}(u, v) \ge 0.40$, weight $w = \text{sim}(u, v)$, origin `MUTUAL_TOP_K`.
     - **Top-1 Rescue Fallback:** $v = \text{Top1}(u)$ with $\text{sim}(u, v) \ge 0.65$ where edge $(u, v)$ is not already added via mutual top-$K$, weight $w = \text{sim}(u, v)$, origin `TOP_1_RESCUE`.
   - Origin tracking preserved via test-scoped `ResearchGraphEdge(u, v, weight, origin)`.
   - (An unthresholded diagnostic baseline with $\theta_{\text{floor}} = 0.00$ and rescue disabled was evaluated separately for topological degree profiling).

5. **CWTS Leiden Community Detection**:
   - Wrapped `nl.cwts.networkanalysis.LeidenAlgorithm` with atomic isolate handling.
   - Run independently on White ($G_W$) and Black ($G_B$) subgraphs.
   - Modularity quality function: Reichardt–Bornholdt Potts model with default resolution $\gamma_{\text{rb}} = 1.25$ scaled to CWTS CPM parameter $\gamma_{\text{cpm}} = \gamma_{\text{rb}} / (2m)$.
   - Evaluated across three random seeds $\{42L, 43L, 44L\}$ per configuration.

---

## 2. Comprehensive Results Across the 9 Factorial Configurations

The experimental matrix spans 3 dynamic representations $\times$ 3 candidate neighbourhood sizes $K \in \{10, 25, 40\}$.

### 2.1 Dimension A: Graph Topology & Computational Scaling

| Configuration ID | Nominal Rep | $K$ | $|V|$ | $|E|$ | White $|E_W|$ | Black $|E_B|$ | Isolates ($P_{\text{iso}}$) | Med Deg | Max Deg | GCC Max ($\text{GCC}_W$ / $\text{GCC}_B$) | Edge Slicing Time | Peak Heap $\Delta$ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **`G_D10_UNF_K10`** | UNFILTERED | 10 | 10,000 | 20,984 | 10,581 | 10,403 | 260 ($2.60\%$) | 4.0 | 16 | $96.48\%$ ($96.10\%$ / $96.48\%$) | 34 ms | 990.0 MB |
| **`G_D10_UNF_K25`** | UNFILTERED | 25 | 10,000 | 47,542 | 24,030 | 23,512 | 134 ($1.34\%$) | 8.0 | 31 | $98.27\%$ ($98.27\%$ / $98.09\%$) | 68 ms | 1024.0 MB |
| **`G_D10_UNF_K40`** | UNFILTERED | 40 | 10,000 | 73,031 | 36,749 | 36,282 | 106 ($1.06\%$) | 13.0 | 44 | $98.65\%$ ($98.59\%$ / $98.65\%$) | 128 ms | 730.5 MB |
| **`G_D10_TH07_K10`** | TH_0_7 | 10 | 10,000 | 20,749 | 10,414 | 10,335 | 325 ($3.25\%$) | 4.0 | 17 | $95.52\%$ ($95.52\%$ / $95.28\%$) | 29 ms | 745.5 MB |
| **`G_D10_TH07_K25`** | TH_0_7 | 25 | 10,000 | 47,433 | 23,813 | 23,620 | 168 ($1.68\%$) | 8.0 | 29 | $98.11\%$ ($98.11\%$ / $97.75\%$) | 63 ms | 778.5 MB |
| **`G_D10_TH07_K40`** | TH_0_7 | 40 | 10,000 | 73,515 | 36,768 | 36,747 | 134 ($1.34\%$) | 13.0 | 43 | $98.55\%$ ($98.55\%$ / $98.13\%$) | 94 ms | 828.5 MB |
| **`G_D10_TH05_K10`** | TH_0_5 | 10 | 10,000 | 20,889 | 10,492 | 10,397 | 332 ($3.32\%$) | 4.0 | 16 | $95.36\%$ ($95.14\%$ / $95.36\%$) | 26 ms | 843.5 MB |
| **`G_D10_TH05_K25`** | TH_0_5 | 25 | 10,000 | 48,094 | 24,317 | 23,777 | 169 ($1.69\%$) | 9.0 | 29 | $97.83\%$ ($97.83\%$ / $97.81\%$) | 60 ms | 877.5 MB |
| **`G_D10_TH05_K40`** | TH_0_5 | 40 | 10,000 | 74,684 | 37,563 | 37,121 | 134 ($1.34\%$) | 13.0 | 43 | $98.49\%$ ($98.49\%$ / $98.17\%$) | 96 ms | 927.5 MB |

*Key Topological Observations:*
- **Defensible Edge Bounds**: Edge counts conform strictly to theoretical bounds $|E| \le |V| \times (K/2 + 1)$ ($\sim 20,700$ at $K=10$ to $\sim 74,700$ at $K=40$).
- **Isolate Rates**: Isolate rates are low ($1.06\%$ to $3.32\%$). Filtering marginally increases isolate rates from $1.34\%$ to $1.68\%$ at $K=25$.
- **Unthresholded Diagnostic Comparison**: Without Top-1 rescue and floor thresholding, unthresholded isolate rates rise to $7.06\%$–$7.83\%$ at $K=25$ and $12.66\%$–$13.92\%$ at $K=10$.
- **Degree Distribution**: Median degrees scale smoothly ($4.0 \to 8.0 \to 13.0$). Maximum degrees remain well within the $d_{\max} \le 5K$ bound ($16 \le 50$, $29 \le 125$, $44 \le 200$).
- **Timing and Heap Qualification:** The reported runtime measures memory array slicing and edge insertion ($26$–$128\text{ ms}$). Upstream BM25 index generation, candidate retrieval, and cosine reranking took $\sim 3.5\text{ minutes}$. Heap measurements reflect instantaneous JVM heap snapshots without inter-run garbage collection.

---

### 2.2 Dimension B: Neighbourhood Reciprocity & Overlap

| Configuration ID | Global Recip. MNN Rate | Strict Edges Count | Strict Ratio ($R_{\text{strict}}$) | Rescue Edges Count | Rescue Ratio ($R_{\text{rescue}}$) | D16 Ref Agreement ($Q_{250}$) | Jaccard Overlap vs Unfiltered |
|---|---|---|---|---|---|---|---|
| **`G_D10_UNF_K10`** | $36.20\%$ | 18,096 | $86.24\%$ | 2,888 | $13.76\%$ | $1.16\%$ | $100.00\%$ |
| **`G_D10_UNF_K25`** | $36.22\%$ | 45,265 | $95.21\%$ | 2,277 | $4.79\%$ | $1.81\%$ | $100.00\%$ |
| **`G_D10_UNF_K40`** | $35.43\%$ | 70,843 | $97.00\%$ | 2,188 | $3.00\%$ | $2.49\%$ | $100.00\%$ |
| **`G_D10_TH07_K10`** | $35.80\%$ | 17,894 | $86.24\%$ | 2,855 | $13.76\%$ | $1.24\%$ | $35.01\%$ |
| **`G_D10_TH07_K25`** | $36.21\%$ | 45,255 | $95.41\%$ | 2,178 | $4.59\%$ | $1.84\%$ | $33.30\%$ |
| **`G_D10_TH07_K40`** | $35.73\%$ | 71,446 | $97.19\%$ | 2,069 | $2.81\%$ | $2.35\%$ | $32.54\%$ |
| **`G_D10_TH05_K10`** | $36.32\%$ | 18,157 | $86.92\%$ | 2,732 | $13.08\%$ | $1.36\%$ | $26.89\%$ |
| **`G_D10_TH05_K25`** | $36.80\%$ | 45,994 | $95.63\%$ | 2,100 | $4.37\%$ | $1.86\%$ | $25.66\%$ |
| **`G_D10_TH05_K40`** | $36.35\%$ | 72,691 | $97.33\%$ | 1,993 | $2.67\%$ | $2.45\%$ | $24.99\%$ |

*Key Neighbourhood Observations:*
- **Strict Reciprocal Dominance**: At $K=25$, over **$95.4\%$** of edges are mutual nearest neighbours. Top-1 rescue edges contribute $\sim 4.5\%$ of edges.
- **Edge Set Reorganization**: Jaccard edge overlap against Unfiltered is $33.3\%$ for $\theta = 0.7$ and $25.7\%$ for $\theta = 0.5$ at $K=25$.
- **Low D16 Reference Agreement**: At $K=25$, agreement with Depth-16 ground truth is $1.84\%$ for $\theta = 0.7$ and $1.86\%$ for $\theta = 0.5$, indicating that relaxed MNN graph neighbours share on average only $0.46$ positions out of 25 with deep engine rankings.

---

### 2.3 Dimension C: Clustering Structure & Multi-Seed Stability

| Configuration ID | $N_{\text{comm}}$ (W / B) | Size (Med / Mean / P90) | Singletons ($P_{\text{sing}}$) | Small $\le 5$ ($P_{\text{small}}$) | Modularity $Q_{\text{RB}}$ / $Q_{\text{NG}}$ | Min NMI (Common / Full) | Seed 42v43 VI (Common) | Cross NMI vs UNF (Common / Full) | Isolate Transitions (Conn $\to$ Iso / Iso $\to$ Conn) |
|---|---|---|---|---|---|---|---|---|---|
| **`G_D10_UNF_K10`** | 106 (55 / 51) | 44.0 / 91.9 / 251.5 | 0 ($0.00\%$) | 47 ($44.34\%$) | 0.7707 / 0.7763 | 0.7311 / 0.7484 | 2.0280 | 1.0000 / 1.0000 | 0 / 0 |
| **`G_D10_UNF_K25`** | 57 (23 / 34) | 83.0 / 173.1 / 488.2 | 0 ($0.00\%$) | 24 ($42.11\%$) | 0.7088 / 0.7205 | 0.7509 / 0.7609 | 1.6212 | 1.0000 / 1.0000 | 0 / 0 |
| **`G_D10_UNF_K40`** | 39 (19 / 20) | 152.0 / 253.7 / 767.4 | 0 ($0.00\%$) | 17 ($43.59\%$) | 0.6878 / 0.7032 | 0.7510 / 0.7599 | 1.4764 | 1.0000 / 1.0000 | 0 / 0 |
| **`G_D10_TH07_K10`** | 109 (55 / 54) | 8.0 / 88.8 / 250.8 | 0 ($0.00\%$) | 54 ($49.54\%$) | 0.7854 / 0.7914 | 0.7502 / 0.7702 | 1.8497 | 0.5122 / 0.5284 | 230 / 165 |
| **`G_D10_TH07_K25`** | **55 (27 / 28)** | 133.0 / 178.8 / 430.2 | 0 ($0.00\%$) | 20 ($36.36\%$) | 0.7115 / 0.7220 | 0.7738 / 0.7850 | 1.3905 | 0.5542 / 0.5577 | 127 / 93 |
| **`G_D10_TH07_K40`** | 46 (23 / 23) | 183.5 / 214.5 / 545.5 | 0 ($0.00\%$) | 18 ($39.13\%$) | 0.6857 / 0.6987 | 0.7647 / 0.7746 | 1.4854 | 0.5698 / 0.5701 | 106 / 78 |
| **`G_D10_TH05_K10`** | 112 (55 / 57) | 8.5 / 86.3 / 223.2 | 0 ($0.00\%$) | 54 ($48.21\%$) | 0.7870 / 0.7928 | 0.7568 / 0.7764 | 1.9299 | 0.4816 / 0.4993 | 257 / 185 |
| **`G_D10_TH05_K25`** | **55 (29 / 26)** | 165.0 / 178.7 / 413.4 | 0 ($0.00\%$) | 20 ($36.36\%$) | 0.7085 / 0.7179 | 0.7708 / 0.7819 | 1.3410 | 0.5175 / 0.5222 | 133 / 98 |
| **`G_D10_TH05_K40`** | 46 (23 / 23) | 193.0 / 214.5 / 483.0 | 0 ($0.00\%$) | 18 ($39.13\%$) | 0.6875 / 0.6999 | 0.7721 / 0.7815 | 1.4598 | 0.5357 / 0.5360 | 114 / 86 |

*Key Clustering Observations:*
- **Community Granularity & Size Distribution**: Under $K=25$, 20 small communities contain $\le 5$ positions ($< 1\%$ of positions), while the remaining 35 communities contain an average of $\sim 278$ positions (with the largest exceeding 400 positions). These reflect broad macro-clusters rather than narrow tactical groupings.
- **Sub-Partition Balance**: Under $K=25$, both `TH_0_7` and `TH_0_5` achieve balanced splits ($27$/$28$ and $29$/$26$), satisfying the $[25, 250]$ bounds. `UNFILTERED` violates the minimum bound with 23 White communities.
- **Isolate Exclusion and Singletons**: $P_{\text{singleton}} = 0.00\%$ is an outcome of excluding degree-0 isolates from non-null community metrics (`assignments.filterNotNull()`). Modularity maximization groups all connected nodes ($d \ge 1$) into multi-member clusters.
- **Seed Stability**: Minimum NMI across seeds is $0.7311$–$0.7738$ with $\text{VI} \approx 1.34$–$1.39$ nats, failing the $0.90$ NMI stability gate. Approximately $25\%$ of positions shift community assignments between seeds due to stochastic tie-breaking.

---

### 2.4 Dimension D: Semantic Quality & Random Baseline Enrichment

| Configuration ID | Pooled Intra-Cluster Sim ($\bar{S}_{\text{intra}}$) | Random Baseline Sim ($\bar{S}_{\text{random}}$) | Intra / Random Ratio ($\bar{S}_{\text{intra}} / \bar{S}_{\text{random}}$) | Inter-Centroid Sim | Inter-Centroid Dist | Viability Status | Stability Status | Violated Diagnostic Gates |
|---|---|---|---|---|---|---|---|---|
| **`G_D10_UNF_K10`** | 0.4355 | 0.2619 | **$1.6630\times$** | 0.6419 | 0.3581 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR` |
| **`G_D10_UNF_K25`** | 0.4165 | 0.2619 | **$1.5904\times$** | 0.7929 | 0.2071 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR`, `WHITE_COMMUNITY_COUNT_OUT_OF_BOUNDS` |
| **`G_D10_UNF_K40`** | 0.3939 | 0.2619 | **$1.5041\times$** | 0.8153 | 0.1847 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR`, `*_COMMUNITY_COUNT_OUT_OF_BOUNDS` |
| **`G_D10_TH07_K10`** | 0.4156 | 0.2393 | **$1.7367\times$** | 0.6006 | 0.3994 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR` |
| **`G_D10_TH07_K25`** | 0.3961 | 0.2393 | **$1.6553\times$** | 0.7658 | 0.2342 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR` |
| **`G_D10_TH07_K40`** | 0.3883 | 0.2393 | **$1.6230\times$** | 0.7736 | 0.2264 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR`, `*_COMMUNITY_COUNT_OUT_OF_BOUNDS` |
| **`G_D10_TH05_K10`** | 0.4152 | 0.2326 | **$1.7852\times$** | 0.6652 | 0.3348 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR` |
| **`G_D10_TH05_K25`** | 0.3930 | 0.2326 | **$1.6900\times$** | 0.6919 | 0.3081 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR` |
| **`G_D10_TH05_K40`** | 0.3871 | 0.2326 | **$1.6644\times$** | 0.6702 | 0.3298 | Non-Viable | Non-Stable | `GCC_EXCEEDED`, `NMI_STABILITY_BELOW_FLOOR`, `*_COMMUNITY_COUNT_OUT_OF_BOUNDS` |

*Methodological Notes on Dimension D:*
- **Deconstruction of Ratio Increase**: The representation-specific random baseline $\bar{S}_{\text{random}}$ was sampled from 10,000 turn-matched pairs ($u \ne v$, $u.\text{turn} == v.\text{turn}$) drawn with deterministic seed $42L$. As secondary variations are pruned, random pair similarity drops from $0.2619$ (Unfiltered) to $0.2393$ ($\theta=0.7$) and $0.2326$ ($\theta=0.5$). Within-cluster similarity also decreased ($0.4165 \to 0.3961$). The increase in the ratio $\bar{S}_{\text{intra}} / \bar{S}_{\text{random}}$ is driven by the steeper drop in the random baseline rather than increased cluster cohesion.
- **Inter-Centroid Distance**: Centroid separation $D_{\text{inter}} = 1.0 - \text{sim}(\mathbf{c}_i, \mathbf{c}_j)$ is $0.207$–$0.308$ at $K=25$, reflecting high average inter-centroid similarity ($0.69$–$0.79$).

---

## 3. Resolution Sweep Analysis ($K=25$)

On candidate neighbourhood size $K=25$, we systematically perturbed the Reichardt–Bornholdt resolution parameter $\gamma_{\text{rb}} \in \{1.00, 1.25, 1.50\}$ using baseline seed $42L$:

| Configuration ID | Resolution ($\gamma_{\text{rb}}$) | Modularity $Q_{\text{RB}}$ | Community Count ($N_{\text{comm}}$) | Singleton Rate ($P_{\text{sing}}$) | Modularity Scaling Behavior |
|---|---|---|---|---|---|
| **`G_D10_UNF_K25`** | 1.00 | 0.7300 | 48 | $0.00\%$ | Coarser aggregation, higher modularity |
| **`G_D10_UNF_K25`** | 1.25 | 0.7088 | 57 | $0.00\%$ | Standard baseline |
| **`G_D10_UNF_K25`** | 1.50 | 0.6815 | 61 | $0.00\%$ | Finer partition, lower modularity |
| **`G_D10_TH07_K25`** | 1.00 | 0.7393 | 51 | $0.00\%$ | Coarser aggregation |
| **`G_D10_TH07_K25`** | 1.25 | 0.7115 | 55 | $0.00\%$ | Balanced split (27 White / 28 Black) |
| **`G_D10_TH07_K25`** | 1.50 | 0.6891 | 60 | $0.00\%$ | Finer partition |
| **`G_D10_TH05_K25`** | 1.00 | 0.7377 | 51 | $0.00\%$ | Coarser aggregation |
| **`G_D10_TH05_K25`** | 1.25 | 0.7085 | 55 | $0.00\%$ | Balanced split (29 White / 26 Black) |
| **`G_D10_TH05_K25`** | 1.50 | 0.6929 | 63 | $0.00\%$ | Finer partition |

---

## 4. Qualitative Structural Analysis

### 4.1 Illustrative Structural Archetypes
*(Note: As verified in the forensic audit, the following opening formations represent synthetic structural archetypes illustrating the types of pawn formations grouped by dynamic tokens; they are not empirical extractions from `corpus_a.json`).*

1. **Kingside Fianchetto / Open c-File Formations (e.g. Sicilian Dragon structures)**:
   - Symmetrical pawn chains with dark-square bishop fianchetto.
   - Dynamic continuation tokens dominated by queenside rook pressure and king attacks.
2. **Locked Central Pawn Chains (e.g. French Defense Advance structures)**:
   - Locked central pawn structures (`e5/d4` vs `e6/d5`).
   - Dynamic tokens focused on kingside diagonal pressure and central counter-attacks.
3. **Endgame Cut-Off Formations (e.g. Rook & Pawn Endgames)**:
   - Symmetrical kingside pawns with active rook blockades.
   - Dynamic tokens dominated by checking lines and king cut-off maneuvers.

### 4.2 Cross-Configuration Boundary Comparison
Comparing community boundaries between `UNFILTERED` and filtered conditions:
- In `UNFILTERED`, positions with severe secondary tactical blunders were cross-linked into unrelated tactical clusters due to spurious token matches.
- In `TH_0_7` and `TH_0_5`, pruning secondary variations eliminated these cross-links, shifting community overlap ($J_{\text{edge}} \approx 25\%–33\%$ vs Unfiltered) and producing cleaner structural groupings.

---

## 5. Diagnostic Gate Analysis & Failure Containment

Execution recorded `"status": "COMPLETE_GATE_FAILURE"` in the verified completion receipt.

### 5.1 Violated Gates Summary

| Gate ID | Specification Threshold | Measured Empirical Value | Root Cause & Methodological Disposition |
|---|---|---|---|
| **`GCC_EXCEEDED`** | $\max(\text{GCC}_W, \text{GCC}_B) \le 0.85$ | **$95.14\%$ to $98.65\%$** | **Structural Connectivity in Relaxed MNN**: Relaxed MNN graphs with Top-1 rescue link the vast majority of positions into a connected core via common pawn structures. Without path-length or diameter measurements, it is unknown whether this represents healthy connectivity or excessive graph homogenization. |
| **`NMI_STABILITY_BELOW_FLOOR`** | $\text{NMI}_{\min} \ge 0.90$ | **$0.7311$ to $0.7738$** | **Stochastic Modularity Optimization**: Stochastic local moving in Leiden causes boundary fluctuations across seeds ($\text{VI} \approx 1.34$–$1.39$ nats). While macroscopic clustering is preserved, approximately 25% of positions experience seed-dependent assignment shifts. |
| **`*_COMMUNITY_COUNT_OUT_OF_BOUNDS`** | $N_{\text{comm}} \in [50, 500]$, $N_{\text{turn}} \in [25, 250]$ | **$K=40$: $39$–$46$ comms**; **UNF $K=25$: $23$ White comms** | **Neighbourhood Over-Aggregation**: Expanding $K$ to $40$ aggregates the network into $<50$ clusters. Both `TH07_K25` and `TH05_K25` passed all community count bounds. |

---

## 6. Architectural Recommendations & Research Disposition

Based on the empirical evidence and forensic audit:

1. **Designate `G_D10_TH07_K25` and `G_D10_TH05_K25` as Equal Provisional Research Baselines**:
   - Both configurations achieve balanced 55-community partitions ($27$/$28$ and $29$/$26$ per turn) with high modularity ($Q \approx 0.71$) and $>95\%$ mutual edges.
   - `TH_0_5` provides slightly better seed stability ($\text{VI} = 1.3410$ vs $1.3905$) and greater posting storage reduction ($-17.6\%$ vs $-13.9\%$), while `TH_0_7` retains slightly higher raw candidate recall from the earlier benchmark. Neither is certified for production.

2. **Decommission $K=40$ from Further Evaluation**:
   - $K=40$ under-partitions the corpus ($< 50$ communities) and inflates edge count to $> 73,000$ edges without improving reference agreement.

3. **Withdraw Production Serialization and Centroid-Routing Recommendations**:
   - Recommending cluster-centroid reranking is premature. This experiment was purely an offline topological study and did not evaluate retrieval recall. Inter-cluster centroid similarity is high ($0.69$–$0.77$), presenting a risk of query routing errors.

4. **Next Steps for Research**:
   - Prior to any production integration, conduct an end-to-end retrieval recall evaluation comparing direct BM25 candidate retrieval against cluster-centroid routing.

---

## 7. Artifact Verification & Checksums

| Artifact | File Path | SHA-256 Checksum | Status |
|---|---|---|---|
| **Results JSON** | `backend/src/test/resources/research/depth10_graph_validation_results.json` | `2f791ea180181b7ca450bee02cc6f13b7a30f8181bc0fa1f3bdbc506e0df07cc` | Preserved & Unaltered |
| **Completion Receipt** | `backend/src/test/resources/research/depth10_graph_validation_results.json.complete` | Verified via test assertion | Transactionally Validated (`COMPLETE_GATE_FAILURE`) |
| **Test Suite** | `backend/src/test/kotlin/com/chessecho/research/Depth10GraphValidationExperimentTest.kt` | — | 100% Green (`BUILD SUCCESSFUL`) |
| **Specification** | `docs/staging/specs/2026-11-07-depth-10-multipv-3-graph-validation.md` | Revision 1.3 | Compliant |
| **Forensic Audit** | `docs/research/issue-723-depth10-graph-validation-audit.md` | Companion Document | Documented & Linked |
