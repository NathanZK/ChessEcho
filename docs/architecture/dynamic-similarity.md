# Dynamic FEN Similarity Architecture

## Overview

The dynamic FEN similarity subsystem extends arbitrary-FEN similarity retrieval (`GET /api/positions/similar`) by combining static relational BM25 retrieval with engine-generated tactical continuations.

## Query Tokens

`DynamicQueryResolver` builds the query the way the corpus is built, so a position scores the same as a query and as a candidate.

- A `position_continuation_artifact` that is `COMPLETED` and fully resolved under the current configuration hash is read as it is; no engine and no permit.
- Anything else is resolved live (depth-10 nominal search plus forcing continuation) under the row's lease and saved to the shared `position` row, created for a FEN never seen (4-field canonical FEN plus `0 1`).
- A second search for the same position waits for the lease holder, holding no permit.
- The user-search claim ignores the retry limit, does not change the retry count and never downgrades a `COMPLETED` row.
- A line that stays incomplete gives no tokens and is resolved again by the next search.

## Two-Stage Retrieval Pipeline

1. **Stage 1: Inverted Index Retrieval & Pre-Qualification**
   - Retrieves candidates from the user's personal game corpus using `PositionInvertedIndex` and static BM25 scoring.
   - Filters candidate positions to ensure `playerColor == activeTurn`.
   - Requires personal occurrences whose played move lost at least an inaccuracy (0.30 pawns).
   - Clamps the pre-qualified shortlist to at most 100 candidates.

2. **Stage 2: Stockfish Batch Session & Dynamic BM25 Scoring**
   - Resolves candidates cache-first via `EngineAnalysisRepository.findByPositionIdInWithMoveEvaluations`; candidates already evaluated at depth $\ge 16$ with non-blank best move bypass engine batch analysis.
   - For remaining uncached candidates, acquires a concurrency permit via `SimilarityConcurrencyManager`.
   - Starts a bounded Stockfish batch session targeting Depth 16 MultiPV 1 (`DYNAMIC_TARGET_DEPTH = 16`).
   - Tracks MultiPV variations across iterative-deepening lines, recording `achievedDepth` per rank.
   - Evaluates continuations at ply 0 using `DynamicTacticalScorer` and BM25 token matching on rank 1 PV.
   - Reranks candidates deterministically: dynamic score descending, static rank ascending, `canonicalFen` ascending, and `positionId` ascending.
   - On batch timeout, engine failure, or capacity exhaustion, falls back cleanly to Stage-1 candidates directly.

## Concurrency Control

- `SimilarityConcurrencyManager` manages engine session capacity with an in-memory `Semaphore`.
- Configuration: `chess.similarity.dynamic.max-concurrent-sessions` (default 2, must be >= 1).
- Permit acquisition and release is managed strictly inside `try ... finally` in `withPermitOrFallback()`.
- The live query and the candidate batch each take their own permit.
- Without a permit, a query that needs the engine returns nothing with `CAPACITY_EXCEEDED`; an unchecked candidate list is returned with the same reason. Dynamic never becomes structural.

## Watchdog & Recovery Lifecycle

- Search limit: depth-driven (`go depth <depth>`, range 4..12, default 8).
- Per-position watchdog: 500ms timeout per search.
- When watchdog triggers:
  1. Issues UCI `stop` to Stockfish.
  2. Waits up to 200ms to drain `bestmove`.
  3. If `bestmove` received, marks candidate as `INTERRUPTED` with dynamic score 0.0, retaining static rank.
  4. If drain times out or engine hangs, terminates subprocess and spawns at most 1 replacement process per batch.
  5. If replacement fails or query analysis fails/interrupts, gracefully falls back to static ranking.
- Subprocess is guaranteed destroyed upon batch completion in a `finally` block.

## API Contracts

- `GET /api/positions/similar`:
  - `depth`: integer in `4..12` (default 8).
  - `multiPv`: integer in `1..5` (default 1).
- Response exposes:
  - `queryTokensSource` (`STORED`, `ENGINE` or `null`).
  - `candidatesEvaluated`, `shortlistedCandidatesCount`, `engineCompletedCount`.
  - `dynamicSimilarityApplied`, `fallbackReason`.
  - `queryStatus`, `queryAchievedDepth`, `queryPrincipalVariations`.
  - Per-position `status`, `achievedDepth`, `principalVariations`.
