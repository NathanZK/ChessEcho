# ChessProbe Puzzle Continuation Architecture

## Purpose
ChessProbe allows continuing a puzzle position after the user executes a move or requests the continuation of a line.
Continuation moves come from engine calculation behind a `MoveProvider` interface, so the continuation source is decoupled and replaceable via a provider pattern.

## Architecture Diagram

```
                 ┌──────────────────┐
                 │ PuzzleController │
                 └────────┬─────────┘
                          │ (ContinuationMode)
                          ▼
              ┌──────────────────────┐
              │ ContinuationService  │ (Orchestrator)
              └──────────┬───────────┘
                         │
                         ▼
              ┌──────────────────────┐
              │     MoveProvider     │ (Interface Contract)
              └──────────┬───────────┘
                         │
                         ▼
              ┌──────────────────────┐
              │  EngineMoveProvider  │
              │ (Stockfish MultiPV>1)│
              └──────────────────────┘
```

---

## Candidate Collection Architecture

A `MoveProvider` does **NOT** return a single move or force rank 1 selection. Instead, it returns a **collection of continuation candidates** (`List<ContinuationCandidate>`):
- **`EngineMoveProvider`**: Uses a depth-16 Stockfish MultiPV search (at least 2 lines, default 5) and filters candidates using a continuation quality threshold (`max-eval-loss: 0.50`). Only moves within `0.50` pawns of rank 1 are returned. Each kept move carries its forcing-PV continuation (empty if that fails); when the MultiPV search yields nothing, the single best move of a baseline analysis is returned.
- **`ContinuationService`**: Orchestrates provider invocation without collapsing or arbitrarily reducing the candidate list to a single move. Downstream consumers/puzzles choose how to use candidate collections.

---

## Explicit Provider Tracking (`requestedMode` vs `effectiveProvider`)

The continuation response explicitly distinguishes between the mode requested by the caller and the provider that actually produced the candidate moves:
- **`requestedMode`**: The continuation mode requested (`ENGINE`).
- **`effectiveProvider`**: The provider that generated the returned candidate list (`"ENGINE"`).

### Mode Selection
- Caller requests `mode = ENGINE` (the default and only `ContinuationMode` value).
- `ContinuationService` delegates directly to `EngineMoveProvider`.
- Response: `requestedMode: "ENGINE"`, `effectiveProvider: "ENGINE"`.

---

## Engine Configuration & Threshold Separation

ChessProbe explicitly separates candidate discovery for engine responses from user move evaluation during interactive line exploration. Both mechanisms use independent, configurable thresholds:

```yaml
engine:
  continuation:
    multi-pv: ${ENGINE_CONTINUATION_MULTI_PV:5}
    max-eval-loss: ${ENGINE_CONTINUATION_MAX_EVAL_LOSS:0.50}
  exploration:
    max-eval-loss: ${ENGINE_EXPLORATION_MAX_EVAL_LOSS:0.80}
```

### 1. Continuation Candidate Discovery (`continuation.max-eval-loss: 0.50`)
> **Question Answered**: *"Which moves may ChessProbe play?"*
- Uses Stockfish MultiPV search (default `multi-pv: 5`).
- Filters engine response candidate moves relative to rank 1 using `max-eval-loss: 0.50`.
- Returns a list of plausible moves for ChessProbe to respond with.

### 2. User Move Evaluation (`exploration.max-eval-loss: 0.80`)
> **Question Answered**: *"How much evaluation did the user's move lose, and is that loss acceptable?"*
- Evaluates the **exact** move attempted by the user from an exploration position FEN via `GET /api/puzzles/evaluate-move`.
- Stored analysis first: when the position (by canonical four-field FEN) has stored engine analysis with a best move and a stored loss for the move, that result is returned without starting Stockfish.
- Otherwise Stockfish searches at depth 16. **The user's move does not need to be in MultiPV=5**: if it is rank 6, 10, etc., Stockfish performs a targeted single-move evaluation for that exact move.
- Eval loss is computed by `EvaluationLossPolicy.calculateEvalLoss` from the best move's and the user's move's scores (centipawn and mate cases, clamped to 0..20 pawns) and rounded to two decimals.
- When the move cannot be compared (for example an inconclusive defence against a forced mate), `evalCp` is `null`, the loss is reported as 0.0, and the practice view shows the move as unscored and records nothing.
- If `evalLoss <= 0.80` (using `<=` comparison), the move is accepted.
- If `evalLoss > 0.80`, the move is rejected and feedback is displayed; in practice a rejected first move is a miss and the board returns to the starting position. No continuation is requested.

### Threshold Independence & Server Configuration
- `continuation.max-eval-loss` (0.50) controls which candidate moves ChessProbe may play as an opponent.
- `exploration.max-eval-loss` (0.80) controls how much evaluation loss we allow from the user during interactive exploration.
- The user exploration threshold is server-configured (`engine.exploration.max-eval-loss`) and intentionally **not** accepted as a query parameter so clients cannot override evaluation policy.
- The evaluation response explicitly returns `maxEvalLoss` (the configured threshold applied) alongside `evalLoss` and `acceptable` for full client transparency.

---

## Component Responsibilities & Separation of Concerns

- **`ContinuationService`**: Orchestrates continuation request handling, tracks `requestedMode` vs `effectiveProvider`, and preserves candidate collections.
- **`MoveEvaluationService`**: Evaluates arbitrary user moves against position FENs, from stored analysis when it has the move and otherwise from Stockfish, computes evaluation loss relative to the best move, and determines user move acceptability against `exploration.max-eval-loss`.
- **`EngineMoveProvider`**: Encapsulates engine-based MultiPV candidate discovery and applies continuation-specific quality filtering (`continuation.max-eval-loss`).
- **`StockfishService`**: The single, unified Stockfish engine integration for both MultiPV candidate discovery and single-move analysis.
- **Frontend & API (`ContinuationMode`)**: Exposes domain enum `ContinuationMode` (`ENGINE`), `requestedMode`, `effectiveProvider`, and candidate collections via REST endpoints (`GET /api/puzzles/continuation`).

---

## Explicitly Out of Scope
- **Opponent-Response Mechanic**: Built on top of this architecture in the frontend: in practice and Line Exploration ("vs ChessProbe") the reply is chosen from the returned candidates and their forcing continuations (see [Frontend architecture](frontend.md#line-exploration)); the backend still only returns candidates.
- **PR #49 Acceptable-Move / MultiPV Behavior**: The existing engine weakness analysis pipeline and MultiPV candidate scoring remain untouched.
