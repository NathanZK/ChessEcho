# Dynamic FEN Similarity Architecture

## Overview

The dynamic mode of arbitrary-FEN similarity retrieval (`GET /api/positions/similar?mode=DYNAMIC`, `PositionSimilarityService`) retrieves positions by BM25 over tokens of engine-resolved tactical continuations, then reranks them by a fresh engine search of each candidate. It never falls back to structural retrieval.

## Query Tokens

`DynamicQueryResolver` builds the query the way the corpus is built, so a position scores the same as a query and as a candidate.

- A `position_continuation_artifact` that is `COMPLETED` and fully resolved under the current configuration hash is read as it is; no engine and no permit.
- Anything else is resolved live (depth-10 nominal search plus forcing continuation) under the row's lease and saved to the shared `position` row, created for a FEN never seen (4-field canonical FEN plus `0 1`).
- A second search for the same position waits for the lease holder, holding no permit.
- The user-search claim ignores the retry limit, does not change the retry count and never downgrades a `COMPLETED` row.
- A line that stays incomplete gives no tokens and is resolved again by the next search.
- The corpus side comes from the same artifacts: after each completed import `SimilarityPreparationService` seeds a `PENDING` row for every position of the account and queues them on `DynamicContinuationCoordinator`, whose recovery sweep retries failures. While that preparation runs, each search rebuilds the index from the prepared positions only (it is cached once preparation has settled), and the response carries the progress.

## Two-Stage Retrieval Pipeline

1. **Stage 1: Inverted Index Retrieval & Pre-Qualification**
   - Retrieves candidates from the user's personal game corpus using `DynamicInvertedIndex` (built by `PersonalDynamicCorpusProvider`) and BM25 over the query's dynamic tokens, for the side to move, at most `chess.similarity.dynamic.candidate-budget` (default 100).
   - Keeps a candidate only with an occurrence of that colour whose played move lost at least an inaccuracy (0.30 pawns), leaving out `excludeGameId`.

2. **Stage 2: Stockfish Batch Session & Dynamic BM25 Scoring**
   - Resolves candidates cache-first via `EngineAnalysisRepository.findByPositionIdInWithMoveEvaluations`; candidates already evaluated at depth $\ge 16$ with non-blank best move bypass engine batch analysis.
   - For remaining uncached candidates, acquires a concurrency permit via `SimilarityConcurrencyManager`.
   - Starts a bounded Stockfish batch session targeting Depth 16 MultiPV 1 (`DYNAMIC_TARGET_DEPTH = 16`).
   - Tracks MultiPV variations across iterative-deepening lines, recording `achievedDepth` per rank.
   - Evaluates continuations at ply 0 using `DynamicTacticalScorer` and BM25 token matching on rank 1 PV.
   - Reranks candidates deterministically: dynamic score descending, then `canonicalFen` and `positionId` ascending (no static rank is carried into dynamic mode).
   - On engine failure or capacity exhaustion for the batch, returns the qualified Stage-1 candidates unchecked, in Stage-1 order, with `fallbackReason`.

## Concurrency Control

- `SimilarityConcurrencyManager` manages engine session capacity with an in-memory `Semaphore`.
- Configuration: `chess.similarity.dynamic.max-concurrent-sessions` (default 2, must be >= 1).
- Permit acquisition and release is managed strictly inside `try ... finally` in `withPermitOrFallback()`.
- The live query and the candidate batch each take their own permit.
- Without a permit, a query that needs the engine returns nothing with `CAPACITY_EXCEEDED`; an unchecked candidate list is returned with the same reason. Dynamic never becomes structural.

## Watchdog & Recovery Lifecycle

- Search limit: depth-driven (`go depth`); the requested `depth` (4..12) is raised to `DYNAMIC_TARGET_DEPTH` = 16, so dynamic searches run at depth 16.
- Per-position watchdog: `BATCH_WATCHDOG_TIMEOUT_MS` = 5,000 ms per search (the `DynamicAnalysisOptions` default of 500 ms is not used here).
- When watchdog triggers:
  1. Issues UCI `stop` to Stockfish.
  2. Waits up to 200ms to drain `bestmove`.
  3. If `bestmove` received, marks candidate as `INTERRUPTED`; only `COMPLETED` searches are scored, so it scores 0.0 and is ordered by the tie-breaks.
  4. If drain times out or engine hangs, terminates subprocess and spawns at most 1 replacement process per batch.
  5. If the replacement fails too, the batch stops with `ENGINE_UNRESPONSIVE` and the qualified Stage-1 candidates are returned unchecked. A query whose tokens cannot be resolved returns nothing (`ENGINE_FAILED`, `NO_QUERY_PV` or `NO_DYNAMIC_TOKENS`).
- Subprocess is guaranteed destroyed upon batch completion in a `finally` block.

## API Contracts

- `GET /api/positions/similar`:
  - `mode`: `STRUCTURAL` (default) or `DYNAMIC`.
  - `depth`: integer in `4..12` (default 8); dynamic mode raises it to 16.
  - `multiPv`: integer in `1..5` (default 1); validated but unused, dynamic mode always searches one line.
- Response exposes:
  - `queryTokensSource` (`STORED`, `ENGINE` or `null`).
  - `candidatesEvaluated`, `shortlistedCandidatesCount`, `engineCompletedCount`.
  - `mode`, `dynamicSimilarityApplied`, `fallbackReason`.
  - `preparationState`, `preparedPositions`, `totalPositions` (dynamic searches that read the stored corpus).
  - `queryStatus`, `queryAchievedDepth`, `queryPrincipalVariations`.
  - Per-position `status`, `achievedDepth`, `principalVariations`.
