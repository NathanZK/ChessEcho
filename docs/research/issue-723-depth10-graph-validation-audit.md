# Forensic and Adversarial Audit: Issue #723 Depth-10 MPV3 Graph Validation Study

**Audit Date:** 2026-11-07  
**Parent Study:** GitHub Issue #723 (Dynamic Similarity Retrieval via Shallower Engine Search)  
**Subject Specification:** `docs/staging/specs/2026-11-07-depth-10-multipv-3-graph-validation.md` (Revision 1.3)  
**Subject Harness & Tests:** `backend/src/test/kotlin/com/chessecho/research/Depth10GraphValidationExperiment.kt` & `Depth10GraphValidationExperimentTest.kt`  
**Subject Artifacts:** `backend/src/test/resources/research/depth10_graph_validation_results.json` & `.complete`  
**Companion Report:** `docs/research/issue-723-depth10-graph-validation-report.md`  

---

## 1. Executive Audit Summary

A rigorous, read-only forensic and adversarial audit was conducted on the completed Depth-10 MultiPV-3 full-corpus graph validation experiment. The audit verified the mathematical outputs, reviewed the implementation and test harness against the specification, cross-referenced reported metrics against serialized artifacts, and evaluated the substantive empirical support for the study's conclusions.

### Key Audit Findings
1. **Mathematical Artifact Integrity:** The recorded results artifact (`depth10_graph_validation_results.json`) and receipt (`.complete`) are authentic, internally consistent, and fully verified by the test suite (`Depth10GraphValidationExperimentTest`). Zero execution failures occurred.
2. **Top-1 Rescue Implementation Semantics:** The harness added asymmetric Top-1 edges whenever $\text{sim}(u, v) \ge 0.65$ and $(u, v)$ was not already a mutual edge. It did not condition rescue on $u$ having degree zero.
3. **Isolate Treatment and Singleton Rates:** Zero singleton communities ($0.00\%$) is a mathematical consequence of assigning isolates ($d=0$) to `null` and filtering them out of community metrics. Between $134$ and $332$ isolates ($1.06\%$ to $3.32\%$) remained in the graph.
4. **Semantic Ratio Deconstruction:** The increase in the intra-to-random similarity ratio under score-difference filtering is driven primarily by vector sparsification reducing the background random baseline ($\bar{S}_{\text{random}}$ from $0.2619$ to $0.2393$), rather than an increase in absolute intra-community similarity ($\bar{S}_{\text{intra}}$ decreased from $0.4165$ to $0.3961$).
5. **D16 Reference Divergence:** The measured D16 reference agreement ($1.84\%$ at $K=25$) represents less than half a position ($0.46$) shared out of 25. Over $98\%$ of graph neighbours diverge from the D16 engine ranking.
6. **Non-Corpus FEN Examples:** The 8 FEN positions listed in Section 4.1 of the original report were synthetic illustrative archetypes that do not exist in `corpus_a.json`.
7. **Computational Measurement Scope:** The reported "$63\text{ ms}$" graph construction time measured only memory array slicing and edge insertion, excluding BM25 candidate retrieval and cosine reranking (~3.5 minutes).
8. **Withdrawal of Production Recommendations:** Recommending cluster-centroid reranking and index serialization is premature and unsupported, as no retrieval recall experiments were conducted on the graph partitions.

---

## 2. Report-to-Artifact Verification

### 2.1 Edge Construction Thresholds
- **Report Text:** Stated that graphs were built with $\text{sim} \ge \theta_{\text{floor}} = 0.00$.
- **Actual Harness & JSON:**
  - Mutual Top-$K$ edges require $\text{sim} \ge 0.40$.
  - Top-1 rescue edges require $\text{sim} \ge 0.65$.
  - Serialized JSON records `"floorThreshold": 0.4` and `"top1Threshold": 0.65`.
  - The $0.00$ floor applied exclusively to the offline diagnostic baseline `unthresholdedDegreeStats`.

### 2.2 Top-1 Rescue Edge Semantics
- **Report Text:** Described rescue as: *"v = Top1(u) and u has zero mutual edges"*.
- **Actual Harness (`Depth10GraphValidationExperiment.kt:666-676`):**
  - Iterates over all 10,000 nodes.
  - Adds $(u, \text{Top1}(u))$ if $\text{sim} \ge 0.65$ and the pair is not already present in `edgeSet`.
  - Does not check whether $u$ or $v$ had zero mutual edges. A node with multiple mutual edges still receives an asymmetric rescue edge if its top-1 neighbour was unreciprocated.

### 2.3 Small Community Metric Definition
- **Report Table 2.3 Header:** Labeled as `Small <= 10 (P_small)`.
- **Actual Harness (`Depth10GraphValidationExperiment.kt:995`) & Spec (§3.1):**
  - Evaluated as `clusterSizes.count { it in 2..5 }`.
  - The metric measures communities of size $2 \le |C_k| \le 5$, matching Specification Equation 334 ($|C_k| \le 5$), not $\le 10$.

### 2.4 Qualitative FEN Trace
- **Report Section 4.1:** Quoted 8 specific FEN strings as core members of Community 14, 28, and 42.
- **Corpus Verification:** An exact search of `corpus_a.json` revealed 0 matches for all 8 FENs. They were synthetic textbook illustrations rather than empirical extractions from the corpus.

---

## 3. Methodological and Semantic Analysis

### 3.1 Mechanism of the Intra-to-Random Ratio
The study reported that $\bar{S}_{\text{intra}} / \bar{S}_{\text{random}}$ rose from $1.5904\times$ (Unfiltered) to $1.6553\times$ ($\theta=0.7$) and $1.6900\times$ ($\theta=0.5$) at $K=25$.

Deconstructing the components:
- **$\bar{S}_{\text{intra}}$:** $0.4165$ (Unfiltered) $\to$ $0.3961$ ($\theta=0.7$) $\to$ $0.3930$ ($\theta=0.5$).
- **$\bar{S}_{\text{random}}$:** $0.2619$ (Unfiltered) $\to$ $0.2393$ ($\theta=0.7$) $\to$ $0.2326$ ($\theta=0.5$).

When secondary variations are pruned, vectors become sparser. Sparser vectors have lower dot products with random positions, compressing the baseline by $11.2\%$. Because intra-cluster pairs share core Rank-1 tokens, their similarity drops more slowly ($-5.6\%$). The ratio increases mechanically, not because clusters became more cohesive in absolute terms.

### 3.2 Evaluation of D16 Reference Agreement
At $K=25$, neighbour agreement with D16 is $1.81\%$ (Unfiltered), $1.84\%$ ($\theta=0.7$), and $1.86\%$ ($\theta=0.5$).
- Multiplied by $K=25$, this yields an average overlap of **$0.46$ positions**.
- At $K=10$, agreement is $1.24\%$ ($0.124$ positions).
- This demonstrates that reciprocal graph neighbours in relaxed MNN diverge almost completely from deep engine top-K rankings.

### 3.3 Giant Component (GCC) and Homogenization
Turn-subgraph GCC values reached $95.14\%$–$98.65\%$, failing the provisional $\le 85.0\%$ gate across all configurations. While relaxed MNN graphs with Top-1 rescue naturally form large connected components through shared pawn skeletons, the absence of network diameter or path-length measurements means the data cannot rule out topological hairballing.

### 3.4 Seed Stability and Granularity
- Minimum pairwise NMI across seeds is $0.7311$–$0.7738$ (failing the $0.90$ gate), with Variation of Information between $1.34$ and $2.03$ nats. Roughly $25\%$ of positions change community assignments between runs due to stochastic tie-breaking.
- In `G_D10_TH07_K25`, 20 communities have size $\le 5$ (totaling $\le 80$ positions), while the remaining $\sim 9,750$ connected positions reside in 35 macro-communities averaging $\sim 278$ positions (with the largest exceeding 400). These large macro-clusters cannot be assumed to represent narrow, uniform tactical themes.

---

## 4. Architectural and Production Disposition

1. **`G_D10_TH07_K25` as Baseline:** Maintained as a **provisional research graph baseline**, but not certified for production deployment.
2. **`G_D10_TH05_K25` as Alternative:** Promoted to **equal provisional standing** with `TH_0_7`. At the graph level, `TH_0_5` matches or exceeds `TH_0_7` in modularity ($0.7085$), reference agreement ($1.86\%$), seed stability ($\text{VI} = 1.3410$), and posting sparsity ($-17.6\%$).
3. **Decommissioning $K=40$:** **Approved.** Appropriately rejected due to under-partitioning ($<50$ clusters) and excessive edge density ($74,000$ edges).
4. **Production Centroid Reranking:** **WITHDRAWN.** Recommending cluster-centroid reranking without empirical retrieval benchmarks is unjustified. Inter-centroid similarity is high ($0.7658$), indicating substantial overlap that could cause query routing errors.

---

## 5. Summary Table of Corrections

| Domain | Original Report Statement | Corrected Finding |
|---|---|---|
| **Graph Thresholds** | $\text{sim} \ge \theta_{\text{floor}} = 0.00$ | Mutual Top-$K \ge 0.40$; Top-1 Rescue $\ge 0.65$. |
| **Rescue Condition** | Node has zero mutual edges | Asymmetric top-1 edge added if $\text{sim} \ge 0.65$, regardless of mutual degree. |
| **Small Communities** | Labeled as $\le 10$ positions | Evaluated as $2 \le |C_k| \le 5$ positions. |
| **Qualitative FENs** | Core members of Corpus A communities | Synthetic textbook archetypes; not in `corpus_a.json`. |
| **Intra/Random Ratio** | "Strictly enhances semantic cohesion" | Driven by vector sparsification reducing random baseline. |
| **D16 Agreement** | "High reference agreement (1.84%)" | Low agreement ($0.46$ shared positions out of 25). |
| **Zero Singletons** | "Rescue eliminated isolate fragmentation" | Isolates ($d=0$) were excluded from community metrics. |
| **Build Time** | "Fast construction (63 ms)" | Measures only array filtering; full pipeline is ~3.5 min. |
| **Seed Stability** | "High algorithmic stability" | Qualified; ~25% boundary shifts between seeds. |
| **Production Plan** | Serialize centroids for retrieval routing | Withdrawn pending retrieval recall validation. |
