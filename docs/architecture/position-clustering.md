# Historical Position Clustering & Recurring Weakness Discovery Architecture

## 1. Overview

ChessProbe provides account-scoped offline position clustering to identify cohesive thematic position families from an account's historical games. It discovers recurring patterns across openings and middle-game structures where players repeatedly face tactical and positional challenges.

The subsystem operates through three primary components:
1. **`PositionClusteringService`**: Decoupled graph construction, CWTS Leiden community detection, and centroid cohesion pruning supporting both `ClusterType.STRUCTURAL` and `ClusterType.DYNAMIC` clustering pipelines.
2. **`RecurringWeaknessDiscoveryService`**: An asynchronous job coordinator that generates cluster snapshots in the background, with cooperative cancellation, and promotes them.
3. **`RecurringWeaknessQueryService`**: Reads listed weaknesses, member positions and freshness from the `ACTIVE` snapshots and the account's current occurrences. Nothing is cached, so results survive restarts and imports.

---

## 2. Clustering Pipeline Architecture

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TD
    Account["ChessAccount<br/>& Parameters"] --> CandidateRetrieval["Candidate Corpus<br/>Retrieval"]
    CandidateRetrieval --> PipelineChoice{ClusterType}
    
    PipelineChoice -->|STRUCTURAL| Subvectors["Relational Subvector<br/>Block Normalization"]
    Subvectors --> Cosine["Cosine Similarity<br/>Matrix"]
    
    PipelineChoice -->|DYNAMIC| DynamicIndex["DynamicInvertedIndex<br/>& Stockfish PV Unigrams"]
    DynamicIndex --> DynamicScoring["Dynamic BM25<br/>Similarity Matrix"]
    
    Cosine --> MNN["Relaxed MNN<br/>Graph Construction"]
    DynamicScoring --> MNN
    
    MNN --> Leiden["CWTS Leiden<br/>Community Detection"]
    Leiden --> Modularity["Reichardt-Bornholdt<br/>Modularity Equivalence<br/>(gamma=1.25)"]
    Modularity --> Centroid["Centroid Vector<br/>Evaluation & Pruning"]
    Centroid --> Eviction{"sim(u, C) >= 0.38"}
    
    Eviction -->|Yes| ClusterAssignment[Assigned to Cluster]
    Eviction -->|No| OutlierEviction["OUTLIER_EVICTED<br/>cluster_id=null"]
    
    ClusterAssignment --> Snapshot["PositionClusterSnapshot<br/>Persistence"]
    OutlierEviction --> Snapshot
```

The candidate corpus is the account's personal positions (`PersonalPositionCorpusProvider` for structural, `PersonalDynamicCorpusProvider` for dynamic), minus Black to move after 1. e4 or 1. d4: book replies that would otherwise pile up as an opening "weakness" (`OPENING_REPLY_PLACEMENTS` in `PositionClusteringService`).

### 2.1 Decoupled Clustering Modes (`ClusterType`)
- **`ClusterType.STRUCTURAL`**: Uses static relational BM25 token representation partitioned into pawn-structure and piece-placement subvectors. A configurable internal weighting parameter $\alpha \in [0.0, 1.0]$ (default $\alpha = 0.60$) balances structural pawn tokens ($v_P$) and piece placement tokens ($v_{Pc}$):
  $$v(p) = [\sqrt{\alpha}\hat{v}_{\text{pawn}}, \sqrt{1-\alpha}\hat{v}_{\text{piece}}]$$
  Vectors use true cosine similarity with explicit zero-norm guards for boundary states.
- **`ClusterType.DYNAMIC`**: Uses precomputed quiescence-extended tactical continuations stored in `position_continuation_artifact`. The engine contract enforces a nominal depth-10 search (single-threaded, 16MB Hash, `Ponder=false`) preserving all MultiPV-1 moves, followed by a bounded quiescence extension (depth 8, at most 10 plies, 5,000 node cap, 5,000 ms timeout). `SimilarityPreparationService` seeds a `PENDING` artifact for each of the account's positions after every completed import, and `DynamicContinuationCoordinator` resolves them in the background; a build starts none of this. Only positions resolving cleanly (`RESOLVED_QUIET` via `QUIET_STOP` or `RESOLVED_TERMINAL` via checkmate/stalemate) are eligible for clustering tokens. Incomplete lines (`INCOMPLETE_LIMIT` from `PLY_LIMIT`, `NODE_LIMIT`, or `PV_EXHAUSTED`) and unanalyzed positions are excluded from vector generation and assigned `ISOLATE` with explicit `isolation_reason` metadata, tracked alongside `analyzed_position_count` and `eligible_position_count` on `PositionClusterSnapshot`.

### 2.2 Relaxed Mutual Nearest Neighbors (MNN) Graph Construction
To construct robust thematic similarity graphs while avoiding disconnected components:
1. **Symmetric $k$-NN**: Positions are connected if both nodes consider each other in their top-$k$ neighbors ($k = 30$, $\tau_{\text{floor}} = 0.40$).
2. **Asymmetric Top-1 Exception**: If position $u$ has an exceptionally strong top-1 match with $v$ ($\tau_{\text{top1}} = 0.65$), an edge is established even if reciprocity is not satisfied.
3. Deterministic tie-breaking is enforced by sorting candidate positions by `canonicalFen` ascending.
4. If the graph contains zero qualifying edges ($2m = 0.0$), community detection is bypassed and all positions are classified as `ISOLATE`.

### 2.3 CWTS Leiden Community Detection & Modularity Equivalence
The clustering engine integrates `nl.cwts:networkanalysis:1.3.0`:
- Node weights are set to total edge weights ($n_i = k_i$).
- The constant Potts model (CPM) resolution parameter is rescaled against total graph edge weight:
  $$\gamma_{\text{CWTS}} = \frac{\gamma_{\text{RB}}}{2m} \quad (\gamma_{\text{RB}} = 1.25)$$
- This rescaling produces mathematical equivalence with Reichardt-Bornholdt modularity:
  $$\text{calcQuality}_{\text{CWTS}} = Q_{\text{RB}}$$
- The Leiden algorithm is run with quality optimization to guarantee connected, cohesive community clusters.

### 2.4 Centroid Cohesion Pruning
To prevent loose cluster sprawl:
1. Member position vectors are averaged into a cluster centroid:
   $$C = \frac{1}{|K|} \sum_{u \in K} v(u)$$
2. Positions with cosine cohesion below threshold ($\tau_c = 0.38$) are evicted as `OUTLIER_EVICTED` with `cluster_id = null`.
3. Clusters where all members are evicted or that fall below minimum size thresholds are dropped.

---

## 3. Asynchronous Job Lifecycle & Discovery Service

```mermaid
%%{init: {"htmlLabels": false, "stateDiagram": {"htmlLabels": false}}}%%
stateDiagram-v2
    [*] --> QUEUED: POST /api/weaknesses/recurring/discover
    QUEUED --> PROCESSING: Executor thread starts
    PROCESSING --> COMPLETED: Snapshots promoted

    QUEUED --> CANCELLED: POST .../cancel
    PROCESSING --> CANCELLED: POST .../cancel (cooperative)
    PROCESSING --> FAILED: No type generated or reused, or promotion failed

    COMPLETED --> [*]
    CANCELLED --> [*]
    FAILED --> [*]
```

### 3.1 Job Concurrency, Rebuild & Cancellation
- `RecurringWeaknessDiscoveryService` maintains jobs in memory via `ConcurrentHashMap<UUID, DiscoveryJobState>`; after a restart no job is reported running.
- Only one active job is permitted per `ChessAccount` at a time. A concurrent duplicate request returns `409 DISCOVERY_JOB_CONFLICT`. `GET /jobs/active` returns the running job to a caller allowed to see it.
- One job builds both cluster types unless `clusterType` is given. It reuses an `ACTIVE` snapshot unless `rebuild` is true, except an empty one (`totalPositions == 0`) once the account has occurrences.
- Snapshots are generated unpromoted (`EXPERIMENTAL`) and promoted together, in one transaction, when the job completes. Until then, and after a failed or cancelled job, the previous snapshots stay served. A type whose generation fails is listed in `failedClusterTypes` and keeps its previous clusters.
- Cancelling a job that has already finished is a no-op success: it returns `200` with the job's unchanged terminal state.
- A cancelled or pre-empted job's generation runs to its end holding the per-account, per-type lock. A job started meanwhile waits for that lock, and stops waiting if it is cancelled. Unpromoted snapshots are not pruned.

### 3.2 Freshness
Each snapshot records the games that were analysed when its generation started (`position_cluster_snapshot_game`). A game is analysed when it has an occurrence and every position of it that qualifies for the engine (`chess.analysis.min-occurrences`) has an engine analysis. `GET /freshness` reports per type whether an `ACTIVE` snapshot exists and when it completed; once both exist, `newAnalyzedGames` counts analysed games the older one did not record. Imports and analyses never start clustering.

### 3.3 Community Weakness Profiling (`CommunityWeaknessService`)
Clusters of at least 10 positions seen in two or more games are listed. An **error** is an evaluated occurrence losing 0.30 pawns or more. Per cluster:
1. **Rates**: inaccuracy, mistake and blunder shares of evaluated occurrences, and the four-band shares including good moves; both null when nothing is evaluated.
2. **Cost**: `meanMistakeLoss` over errors and its band, `criticality`. Both types are ranked in one list by that loss (clusters without an error last), then total occurrences, then cluster id.
3. **Decision time**: average per time control, classified by `DecisionTimingPolicy`.
4. **Results**: wins, draws, losses and score rate over the distinct games, from the account's side (`GameOutcomeNormalizer`).
5. **Positions**: how many member positions have an engine best move; the positions endpoint returns one row per position with every occurrence. A superseded cluster returns `404 CLUSTER_SUPERSEDED`.

---

## 4. Persistence Model

The clustering subsystem persists entities to PostgreSQL across five tables in `V1__baseline.sql`:

```mermaid
%%{init: {"htmlLabels": false, "erDiagram": {"htmlLabels": false}}}%%
erDiagram
    CHESS_ACCOUNT ||--o{ POSITION_CLUSTER_SNAPSHOT : owns
    POSITION_CLUSTER_SNAPSHOT ||--o{ POSITION_CLUSTER : contains
    POSITION_CLUSTER_SNAPSHOT ||--o{ POSITION_CLUSTER_SNAPSHOT_GAME : records
    POSITION_CLUSTER ||--o{ POSITION_CLUSTER_ASSIGNMENT : assigns
    POSITION ||--o{ POSITION_CLUSTER_ASSIGNMENT : references
    POSITION ||--o{ POSITION_CONTINUATION_ARTIFACT : generates

    POSITION_CLUSTER_SNAPSHOT {
        uuid id PK
        uuid account_id FK
        int snapshot_version
        string cluster_type
        string status
        double alpha
        int total_positions
        int cluster_count
        int unassigned_count
        int analyzed_position_count
        int eligible_position_count
        timestamp created_at
        timestamp completed_at
    }

    POSITION_CLUSTER_SNAPSHOT_GAME {
        uuid snapshot_id PK_FK
        uuid game_id PK_FK
    }

    POSITION_CLUSTER {
        uuid id PK
        uuid snapshot_id FK
        int cluster_index
        int size
        string centroid_vector
        timestamp created_at
    }

    POSITION_CLUSTER_ASSIGNMENT {
        uuid snapshot_id PK_FK
        uuid position_id PK_FK
        uuid cluster_id FK
        string assignment_status
        string isolation_reason
        double centroid_similarity
    }

    POSITION_CONTINUATION_ARTIFACT {
        uuid id PK
        uuid position_id FK
        string config_hash
        string status
        string resolution_status
        int achieved_depth
        string nominal_moves
        string continuation_moves
        string resolved_moves
        string terminal_fen
        string termination_reason
        string lease_token
        timestamp lease_expires_at
        int retry_count
        timestamp created_at
        timestamp updated_at
    }
```

- **`position_cluster_snapshot`**: Holds the versioned snapshot metadata, status (`GENERATING`, `ACTIVE`, `SUPERSEDED`, `EXPERIMENTAL`, `FAILED`), coverage telemetry (`analyzed_position_count`, `eligible_position_count`, `total_positions`), and configuration parameters.
- **`position_cluster_snapshot_game`**: The games analysed when the snapshot's generation started; the baseline for freshness.
- **`position_cluster`**: Represents an individual cohesive cluster with its JSON centroid vector and size metrics.
- **`position_cluster_assignment`**: Maps individual `Position` records to clusters, recording centroid similarity, assignment status (`ASSIGNED`, `OUTLIER_EVICTED`, `ISOLATE`), and explicit `isolation_reason` (`ZERO_TOKENS`, `OUTLIER_EVICTION`, `INCOMPLETE_RESOLUTION`, `UNANALYZED`, `PENDING`, `FAILED`, `GRAPH_ISOLATE`).
- **`position_continuation_artifact`**: Persists decoupled, precomputed nominal depth-10 MultiPV-1 principal variations and quiescence extensions. It supports atomic claiming, lease renewal, fenced completion, and bounded retries. Multiple configurations coexist safely under compound unique key `(position_id, config_hash)`.

---

## 5. End-to-End Reproducible Worked Example

The following trace demonstrates how two distinct historical positions sharing a tactical motif (the Greek Gift bishop sacrifice sequence on h7) are grouped into the same cluster.

### 5.1 Positions & Inputs
- **Position A (French Defense Structure)**:
  `r1bq1rk1/ppp2ppp/2n1pn2/3p4/3P4/2NBPN2/PPP2PPP/R1BQK2R w KQ - 0 7`
- **Position B (Queen's Gambit / Caro-Kann Structure)**:
  `r2q1rk1/pp1n1ppp/2p1pn2/8/1b1P4/2NBPN2/PPP2PPP/R1BQK2R w KQ - 2 9`

### 5.2 Nominal Search & PV Replay
1. **Nominal Engine Search (Stockfish depth 10, MultiPV 1)**:
   - Position A nominal PV: `d3h7 g8h7` (Bxh7+ Kxh7)
   - Position B nominal PV: `d3h7 g8h7` (Bxh7+ Kxh7)
2. **Replay to Search Horizon $B_k$**:
   Both positions replay the 2-ply nominal PV legally without reaching a terminal condition.
3. **Horizon Quietness Evaluation**:
   At $B_k$, the White bishop has been captured on h7 and Black's king is exposed on h7. The position remains forcing (unresolved tactical tension). Quiescence extension (`resolveForcingPvContinuation`) is triggered directly on $B_k$.

### 5.3 Quiescence Extension & Termination
- **Quiescence Options**: `maxDepth = 8, maxNodes = 5000L, timeoutMs = 5000L, maxPlies = 10` (`DynamicContinuationCoordinator.defaultQuiescenceOptions`).
- **Returned Continuation Moves**:
  - Position A: `f3g5 h7g8` (Ng5+ Kg8) $\to$ `TerminationReason.QUIET_STOP`
  - Position B: `f3g5 h7g6` (Ng5+ Kg6) $\to$ `TerminationReason.QUIET_STOP`
- **Complete Resolved Sequences**:
  - Position A: `d3h7 g8h7 f3g5 h7g8`
  - Position B: `d3h7 g8h7 f3g5 h7g6`

### 5.4 Feature Extraction & Clustering
1. **Dynamic Tactical Tokens (`DynamicTacticalScorer`)**:
   Both positions generate shared multi-ply tactical tokens:
   - `!SB` (Bishop sacrifice deliverer)
   - `?S` (Tactical sacrifice flag)
   - `!B>K`, `!N>K` (Created attacks against enemy King)
   - `!-BK`, `!-KN`, `!-NK` (Consecutive piece move pairs)
   - `!xPB` (Consecutive capture sequence)
   - `?px`, `?ox`, `?+` (Player capture, opponent capture, check)
2. **Dynamic TF-IDF Vector Construction**:
   Unpartitioned dynamic vectors with unit Euclidean $L_2$ norm ($|v|_2 = 1.0$).
3. **Candidate Shortlisting (`DynamicInvertedIndex`)**:
   Position B is retrieved as a top candidate for Position A.
4. **Cosine Similarity & Graph Edge**:
   Pairwise cosine similarity exceeds the floor threshold $\tau_{\text{floor}} = 0.40$, creating a mutual edge in `RelaxedMnnGraphBuilder`.
5. **Leiden Community Detection**:
   CWTS Leiden community detection ($\gamma_{\text{RB}} = 1.25$) groups Position A and Position B into the same tactical community cluster.
6. **Empirical Verification**:
   This exact sequence is verified end-to-end by running:
   ```bash
   ./gradlew test --tests 'com.chessprobe.similarity.clustering.DynamicClusteringWorkedExampleTest'
   ```
