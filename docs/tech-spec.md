# ChessProbe Technical Specification

purpose:      Identify recurring chess weaknesses and individual decisions that consume significant time, then support relevant practice and exploration.

user:         Chess players analyzing imported games and practicing recurring positions.

use-case:     Import games → analyze recurring positions with Stockfish → rank weaknesses → practice with interactive puzzles.
              Search imported games by broad time control and analytical severity or absolute decision-time threshold → inspect qualifying occurrences.
              Search personal games by arbitrary FEN similarity using an inverted index and static relational BM25 → explore matching positions.

architecture:
  - **Backend**: Kotlin/Spring Boot REST API; persistence, authentication, game import and analysis, and puzzle/progress APIs.
  - **Frontend**: Next.js single-page application (`frontend/src/app/page.tsx`) composing `PracticePuzzlesView`, `WeaknessesList`, `LongDecisionsView`, `SimilarPositionsView`, and `ImportGamesView`; separate `login` and `register` routes.
  - **Frontend layers**: `app` routes, `components` UI (`PracticePuzzlesView`), `hooks` state (`useAccountSession`, `useLineExploration`), `services/api.ts` backend client, `utils` helpers; tests in `frontend/src/__tests__`. Current route, state, and API-to-UI traces: [frontend architecture](architecture/frontend.md).
  - **Persistence**: PostgreSQL stores users, accounts, games, positions, occurrences, analysis, jobs, and training events.
  - **Similarity subsystem**: Pure domain indexing and relational BM25 scoring (`com.chessprobe.similarity`); static inverted indexing (`PositionInvertedIndex`) and dynamic unigram inverted indexing baseline (`DynamicInvertedIndex`); generation-guarded in-memory caches (`PositionSimilarityCache`; capacity- and idle-TTL-bounded `DynamicSimilarityCache`), invalidated per account by `DerivedProcessingCoordinator` after each committed derived-processing batch of a game import (including recovered imports). Dynamic continuation reranking architecture: `docs/architecture/dynamic-similarity.md`.
  - **Position clustering subsystem**: Account-scoped historical chess-position clustering with decoupled structural and dynamic clustering pipelines (`ClusterType`), configurable relational subvector weighting ($\alpha \in [0.0, 1.0]$) for structural snapshots, precomputed quiescence-extended tactical continuation artifacts (`position_continuation_artifact`), candidate shortlisting via `DynamicInvertedIndex`, relaxed MNN graph construction, CWTS Leiden community detection with exact Reichardt-Bornholdt modularity parity, centroid cohesion pruning ($\tau_c = 0.38$), and independent versioned snapshot persistence. Authoritative architecture: [`docs/architecture/position-clustering.md`](architecture/position-clustering.md).
  - **Analysis flow**: imported games are replayed; positions use four-field FEN identity; qualifying positions are evaluated by Stockfish; weakness ranking is calculated per account.
  - **Backend modules**: `controller` and `dto` expose HTTP boundaries; `service` implements application behavior; `domain` models persisted concepts; `repository` uses Spring Data JPA; `config` and `web` provide framework and request/security integration.
  - **Backend architecture and endpoint traces**: See `docs/architecture/backend-architecture.md`.
  - **Codebase knowledge graph**: Interactive structural map and persistent offline visualization; see [Graphify architecture guide](architecture/graphify/README.md).
  - **Puzzle continuation**: Engine candidate collection behind a replaceable provider interface; see [puzzle continuation architecture](architecture/puzzle-continuation.md).
  - **Chess account data boundary**: Shared imported data, per-user training history, disconnect behavior, and import-job authorization are documented in `docs/architecture/identity-and-session.md` and `docs/architecture/backend-architecture.md`.

stack:
  - **Backend**: Kotlin 2.1.0, Spring Boot 3.5.14, Spring Data JPA, Flyway, PostgreSQL 16, chesslib 1.3.7, Stockfish, CWTS NetworkAnalysis 1.3.0.
  - **Frontend**: Next.js 16, React 19, TypeScript, react-chessboard, chess.js, Tailwind CSS 4.
  - **Build and runtime**: Gradle and Java 21; npm and Node.js 20; Docker Compose for PostgreSQL and the application.
  - **Tests**: JUnit 5, Mockito, H2, Testcontainers, Vitest, and Testing Library.
  - **CI**: GitHub Actions workflow at `.github/workflows/ci.yml`.

entry:
  - Backend: `cd backend && ./gradlew bootRun`; containerized runtime: `docker compose up`. Swagger UI is available at `/swagger-ui.html`.
  - Frontend: `cd frontend && npm ci && npm run dev`; the default API base is `http://localhost:8080/api`.
  - Database: `make db-up`; schema is defined in `backend/src/main/resources/db/migration/V1__baseline.sql`.
  - Backend outbound Chess.com requests use configured `CHESS_PUBAPI_USERNAME` and `CHESS_PUBAPI_CONTACT` for the required User-Agent. See `README.md`.

contract:
  - **Chess accounts**:
    - `ChessAccount` stores shared identity; `AccountConnection` links users.
    - Multiple users may connect one account; each user may have one active connection.
    - See `API_CONTRACT.md` and `docs/architecture/identity-and-session.md`.
  - **Authentication/session**: `POST /api/register`, `POST /api/login`, `GET /api/me`, and `POST /api/logout`; session cookie `CHESSPROBE_SESSION`. Login failures and registration attempts are rate-limited in-process per canonical email and client address (`429 TOO_MANY_AUTH_ATTEMPTS`; `chessprobe.auth.rate-limit.*`). See `docs/architecture/identity-and-session.md`.
  - **Header account state**: The Header distinguishes guests, signed-in users without a connected Chess.com account, and signed-in users with one.
  - **Development session**: `POST /api/dev/session` exists only under `dev`/`local` profiles with `chessprobe.auth.dev-mode.enabled=true`; otherwise it returns 404 (`DevSessionController`).
  - **Import and jobs**:
    - Authenticated imports require `accountId` for the caller's current connection.
    - Guests import by username regardless of connection state.
    - Any guest can poll any job by id; a signed-in user can poll jobs they started or jobs of an account they are connected to. Account and game analysis have their own access rules (see *Analysis on request*).
  - **Account data access**:
    - Authenticated shared-data reads select any existing account by `accountId`.
    - Guest imports and username-based reads ignore connection state.
    - Personal Progress requires the caller's current connection and scopes history to the user/account pair.
  - **Analysis and practice**:
    - `/api/positions/weaknesses` exposes weakness reads (including time-control and phase partitioned stats), ordered by average loss independently of practice history; optional `phase` and `timeControl` restrict every statistic and minimum to the matching occurrences. `/api/positions/{positionId}/occurrences` lists each time the position was reached; `/api/positions/{positionId}/progress` requires `playerColor`, a connected `accountId`, and the selected `minEvalLoss`.
    - `/api/puzzles`, `/api/puzzles/continuation`, `/api/puzzles/evaluate-move`, `/api/puzzles/attempt`, and `/api/puzzles/events` support practice. `/api/puzzles` serves the member positions of the active Structural and Dynamic clusters, grouped by weakness in recurring-weakness order, tagged `LOSS` / `DECISION_TIME` and filterable; within a weakness the caller's scheduling events up to `X-Queue-Started-At` order them. Interactive move evaluation loss delegates to `EvaluationLossPolicy.calculateEvalLoss` in $[0.0, 20.0]$ with mate-extension caps, eliminating synthetic centipawn overflows. On user-supplied positions, acceptable moves dynamically register the engine's best move or alternative, and inaccurate moves ($>0.80$ pawns loss) roll back the board. Practice shell (`PracticePuzzlesView`, `PuzzleFeedbackPanel`) provides the same practice from every entry point (Weakness Library, Practice Puzzles, Exact-Position Analysis, Decision Timing, Similar Positions, Explore a position and My Games), suppressing recurrence stats unless backed by actual account evidence (`isWeaknessBacked`). Exit Exploration returns to the solved position; leaving practice is "Back to <page>".
    - The practice view is the same from every entry. A puzzle ends when its forcing line ends (usually one move). Once feedback is `CORRECT` the board is locked (drops, clicks, Undo/Redo/Reset and arrow keys are ignored) until Line Exploration or blindfold; leaving exploration locks it again. Wrong moves are not locked, and every position offers the same "Try again" back to the decision position (the clock keeps running). Practice another page started has one "Back to <page>" button, which is the browser's Back.
    - Candidate tactical continuations: Each candidate move receives independent bounded Stockfish search and forcing-prefix PV replay.
    - Forced-mate evaluations persist root-relative mate distances (`baselineEvalMate`, `bestMoveEvalMate`, `evalMate`); evaluation loss is calculated via an 8-case piecewise function in $[0.0, 20.0]$; losing-mate defense against negative centipawns returns null (horizon effect); occurrences with null loss are skipped from mistake counts and acceptable moves.
  - **Position Progress**: Dated actual-game encounters form a separate historical baseline and one aggregate observation per interval started by a persisted `SOLVED` puzzle event. Intervals use `Game.playedAt`, remain reconstructible after late imports, and read each game's outcome stored at import (`game.white_outcome`, from `GameOutcomeNormalizer`); see `docs/architecture/backend-architecture.md`.
  - **Progress overview**: `/api/progress/positions` lists practised exact positions with the same per-position computation; `/api/progress/weaknesses` (and `/{clusterId}`) derive cluster progress at read time over the current active snapshot members, over evaluated occurrences only, so the two are not comparable.
  - **Long Decisions**: Individual occurrences expose reliable account-player decision durations derived from PGN clocks; the owner-only API filters by minimum severity (each move judged by its own speed) and/or an inclusive absolute threshold, for one broad time control or all, most severe first. The page opens on all speeds and "Significant and above", shows the server's order, and states each speed's band cut-offs. Each occurrence launches a timed "Practice this decision" session; returning from it or from Line Exploration preserves query, results, scroll position, and timer state; see `docs/architecture/frontend.md`.
  - **Board cards**: Exact-Position Analysis and Decision Timing share `BoardCard`, its grid and states; Exact-Position cards also share `OccurrenceList`. Similar Positions shares the card and list too. Links carry parameters after the tab (`#similar-positions?fen=`, `#game-analysis?game=&ply=`); My Games opens that game at that move, and starts its analysis if it was never analysed.
  - **My Games**: board cards with the stored analysis state and counts, newest first, 50 to a page, for an account or a guest's username. The analysis page is the practice workspace (`PracticeWorkspace`) with a read-only board of the move played; it reads `GET /api/games/{id}/analysis`, starts with `POST /api/games/{id}/analyze` only when asked, and polls while the job waits or runs. Similar positions of the 10 costliest moves are searched by the browser once an analysis requested in that visit stops.
  - **Account analysis**: Exact-Position Analysis and the Weakness Library share one "Analyze my games" control and one status reader; the header's "Import Games" tab badges a running import or analysis. A guest's analysis token is kept in `sessionStorage` until sign-out.
  - **Similar Positions**: `GET /api/positions/similar` retrieves personal positions for an orthodox FEN (at most 16 pieces and 8 pawns per side).
    - Structural: at most 200 candidates, static relational BM25; `includeQueryPosition` lists the searched position first.
    - Dynamic: only occurrences whose move lost at least an inaccuracy (`EvaluationLossPolicy`, 0.30 pawns).
    - Dynamic query tokens: `DynamicQueryResolver` reads the stored depth-10 continuation, else resolves and saves it on the shared `position` row; one resolver per position at a time. `queryTokensSource` is `STORED` or `ENGINE`.
    - Dynamic re-rank: up to 100 candidates, depth-16 MultiPV 1 with cache-first `EngineAnalysisRepository` lookup, BM25 on rank 1 from ply 0. Order: score, static rank, `canonicalFen`, `positionId`.
    - Permits: the live query and the candidate batch each take one. No permit or an engine failure says so in `fallbackReason`; Dynamic never becomes Structural.
    - Each match carries `timesReached`; historical results are normalized by `GameOutcomeNormalizer`; Chess.com ply URLs are `null` when unverifiable.
  - **Position input**: `PositionInput` is the one FEN/PGN input, with preview, editor and side choice, used by Explore a position and Similar Positions. The position travels in `#puzzles?fen=&from=` and `#similar-positions?fen=&excludeGameId=`.
  - **Opening replies**: the positions after 1. e4 and 1. d4 (Black to move) are left out of cluster building; their occurrences are still stored.
  - **Stored dynamic continuations**: when an import job reaches `COMPLETED`, `SimilarityPreparationService` gives the account's positions a leaseless `PENDING` `position_continuation_artifact` row and queues them on the existing `DynamicContinuationCoordinator` worker, without making the import wait; the analysis job queues none. The worker starts its next position only while no `SimilarityConcurrencyManager` permit is held, and each position has `chessprobe.continuation.precompute-timeout-ms` (default 5000 ms; part of the configuration hash) for its quiescence search and four times that for the nominal search. `GET /api/similarity/preparation` reports `READY`, `RUNNING`, `NOT_STARTED` or `PARTLY_FAILED` with prepared and total position counts; dynamic similarity responses carry the same counts and skip the index cache until the corpus has settled.
  - **Position Clustering**: `PositionClusteringService` generates account-scoped immutable snapshots (`PositionClusterSnapshot`) asynchronously. Supports active publication (`promoteToActive = true`, superseding existing `ACTIVE` snapshot) and isolated experimental runs (`promoteToActive = false`, status `EXPERIMENTAL`, leaving `ACTIVE` snapshot unchanged). Concurrency is guarded by account-level mutual exclusion. Recurring weakness discovery builds both types in one job, regenerating an empty `ACTIVE` snapshot once the account has occurrences and every targeted one when `rebuild` is requested; new snapshots are promoted together on completion, so a failed or cancelled build keeps the previous clusters. Cluster statistics are computed at read time with errors fixed at a 0.30-pawn loss, and a freshness read counts analysed games the snapshots do not include. Cancelling an already-finished discovery job is a no-op success. Downstream queries (`getActiveSnapshot`, `getClustersForSnapshot`, `getPositionsForCluster`, `getUnassignedPositions`) isolate completed snapshots (`ACTIVE`, `SUPERSEDED`, `EXPERIMENTAL`).
  - **Training attempts**: `POST /api/puzzles/attempt` stores the client `attemptId` as the attempt's identity; inserts are insert-only, so replaying one's own id returns the stored attempt unchanged, and an id owned by another user or account returns `409 PUZZLE_SUBMISSION_CONFLICT` without changing the stored row. Every attempt names its position (a position id, or a FEN with colour) and whether it was solved; the timer is optional, and a signed-in typed-in (FEN) attempt needs no connected or selected account.
  - **Puzzle attempt counts**: Solved, failed, best and last solve time per signed-in user, position hash (4-field FEN) and colour, all from `training_attempt`; typed-in positions included, guests never counted.
  - **Actual-game results display**:
    - The Weaknesses Library displays supplied W/D/L, score rate, and eligible-game count without confidence classifications or training comparisons.
    - Null scores or zero eligible games show neutral unavailable-score wording; absent practical evidence omits the block.
  - **Analysis on request**: `POST /api/analysis/start` analyses an account's eligible unanalysed positions; `POST /api/games/{id}/analyze` analyses every ply of one game. Both run in `AccountAnalysisQueue`, one job per account, held in memory (single backend instance). `GET /api/analysis/status`, `GET /api/games/{id}/analysis` and `GET /api/games` derive state from stored evaluations without running the engine. Guests read with the account's one `X-Analysis-Token`; only its hash is stored. Without it a guest sees no game status or `gameAnalysed`, and no analysis run: a guest-started account run answers 401, otherwise only the stored data's state is returned.
  - **Practical weakness priority**: Confidence-gated, account/position/color-scoped distinct-game score rates adjust recommendation priority using the enabled normal policy; objective priority is unchanged, and no listing is ordered by recommendation priority. See `README.md` and `docs/architecture/precomputed-weakness-analysis.md`.
  - **Multi-tab session synchronization**: `BroadcastChannel('chessprobe_auth')` synchronizes `LOGOUT` across open tabs without page reloads.
  - **Viewport geometry invariants**: Document root maintains zero vertical scrollbars at 1440x900 (`scrollHeight <= clientHeight`), navigation collapses into mobile drawer at 375x667, board-to-sidebar gap $\le 24\text{px}$, and sidebar width $\ge 340\text{px}$.
  - **Errors and security**: API errors use structured responses; state-changing requests require the session's double-submit CSRF token. See `API_CONTRACT.md`.

flow:
  - import: guest submits a username or authenticated user selects a current connection → async job fetches and replays shared Chess.com games → store position occurrences.
  - analysis: requested by `POST /api/analysis/start`, never started by import → positions reached ≥5 times (`EngineAnalysisOrchestrator`) → positions whose stored evaluations already cover every historical move at the requested MultiPV are skipped → Stockfish depth 16 (`EngineAnalysisService`) → stored position and move evaluations.
  - weakness: weakness request → account-derived aggregation → paginated weaknesses ordered by average loss; puzzle request → active cluster members, ordered by weakness cost and then the caller's account-scoped scheduling history → paginated puzzles.
  - practice: puzzle move → evaluate/continue/attempt/event endpoints → feedback and recorded training events.
  - long decisions: authenticated account, optional time control, and minimum severity or absolute seconds threshold → query eligible occurrences → display each position, move, duration, and game context.
  - Import and ingestion details: `README.md` and `API_CONTRACT.md`.

invariant:
  - Position identity includes piece placement, side to move, castling rights, and en-passant availability.
  - Partitioned statistics (time control and phase) are calculated in-memory. Without a `phase` or `timeControl` request parameter they are breakdowns only and do not alter candidate discovery thresholds or totals; with either, every statistic, the minimum times reached and mistake count, and the order cover only the matching occurrences.
  - Phase classification follows a 4-rule precedence: (1) corrupt FEN fallback (< 8 ranks) defaults to `OPENING`; (2) reduced-piece endgame (`mmCount <= 6`) evaluates to `ENDGAME`; (3) middlegame conditions (`mmCount <= 10 || backrankSparse || moveNumber > 14`) evaluate to `MIDDLEGAME` (< 4 pieces on White rank 1 or Black rank 8; `moveNumber = (plyNumber + 1) / 2`); (4) default to `OPENING`.
  - Occurrence counts are scoped by account and player color.
  - Engine analysis is stored per position and shared across accounts; weakness ranking is computed per account.
  - Every Stockfish command that embeds a position uses a FEN validated by `FenPositionValidator` and re-serialized by chesslib inside `StockfishService`; an unparseable FEN, one containing `\r`/`\n`, or an engine-unsafe position (not exactly one king per side, back-rank pawns, castling rights without home-square king and rook, side not to move in check) throws `IllegalArgumentException` (HTTP 400) before any engine process starts.
  - `userId`, usernames, account UUIDs, and job UUIDs are never bearer credentials (`API_CONTRACT.md`).
  - Authenticated shared reads select an existing account by UUID; personal history is scoped to `(app_user_id, chess_account_id)`.
  - The Header shows “No Chess.com account connected” only after account loading confirms the user has no connections; authenticated users always retain Sign out.
  - Each user has at most one active connection; multiple users may connect a shared Chess.com identity.
  - Authenticated imports require the explicit current connection; authenticated status reads require the initiator or a connection to the job's account.
  - Guest username reads/imports ignore connection state. A start request for an account with an active job adopts that job (`adopted: true`) instead of failing. A new guest account name and `POST /api/accounts` are first confirmed with Chess.com (404 `PLAYER_NOT_FOUND`, 503 `CHESS_COM_UNAVAILABLE`).
  - Position Progress uses the selected weakness threshold and requires an explicit currently connected account.
  - Decision-time results require complete usable account-player clock data for a game; an ineligible game contributes no decision durations, and move quality does not affect qualification.
  - Inverted index candidate generation filters to $\le 200$ positions and guarantees $\ge 90\%$ recall of top-20 exhaustive candidates.
  - Core similarity interfaces in `com.chessprobe.similarity` have zero dependencies on Spring Data, JPA, or web annotations.
  - Dynamic similarity evaluates continuations starting at ply 0 using rank 1 PV exclusively.
  - Engine-evaluated candidates are strictly bounded to 100 and pre-filtered to matching player turn and verified personal occurrences.
  - Dynamic similarity concurrency is guarded by a configured semaphore (`chess.similarity.dynamic.max-concurrent-sessions` >= 1) with try-finally permit release.
  - Cache invalidation triggers per account after each committed derived-processing batch of an import (after the surrounding transaction commits, if any) with monotonic generation guards; concurrent rebuilds never commit partial or stale indexes.
  - `AsyncJob` rejects updates that change its persisted import configuration, including account, date range, time controls, and player color.
  - Centipawn and forced-mate evaluation columns are mutually exclusive and reject `mate = 0`.
  - Game and BFS traversal PGN parsing operates in-memory with zero temporary disk file generation.
  - Before deployment, schema evolution updates the V1 baseline rather than adding synthetic Flyway versions. See `docs/engineering/repository-conventions.md`.

constraint:
  - Stockfish runs as a subprocess; analysis can take several minutes for large histories.
  - Weaknesses are exact recurring positions and clusters of similar positions; no named strategic pattern is inferred.
  - Engine evaluation loss can produce false positives and does not necessarily indicate a practical weakness.
  - Practical ranking uses tested initial calibration values that are not empirically optimized; `CHESS_WEAKNESS_PRACTICAL_RANKING_ENABLED=false` disables its contribution to the reported recommendation priority. See `README.md`.
  - Import jobs accept only `CHESS_COM` (`AsyncJob` validation); Lichess is not implemented.

convention:
  - **Quality checks**: backend `./gradlew ktlintCheck`, `./gradlew detektMain detektTest`, and `./gradlew test` from `backend/`; frontend `npm run lint`, `npx tsc --noEmit`, `npm run test`, and `npm run build` from `frontend/`.
  - **Error handling**: exceptions map to structured JSON errors with codes in `GlobalExceptionHandler`; codes are listed in `API_CONTRACT.md`.
  - **Security**: server-side sessions, double-submit CSRF on state changes, and connection checks for authenticated imports and Progress.
  - **Access control**: job status is readable by any guest, and by the initiator or a connected user; personal state is scoped per user. See `docs/architecture/identity-and-session.md` and `docs/architecture/backend-architecture.md`.
  - **Tests**: backend tests under `src/test/kotlin/com/chessprobe/{controller,service,repository,integration,...}`; integration tests use Testcontainers PostgreSQL.
  - **Mutation testing**: opt-in PIT audits per `docs/engineering/mutation-testing.md`; verified audit records indexed in `docs/engineering/audit/index.md`.
  - **CI**: `.github/workflows/ci.yml` runs backend ktlint, Detekt, and tests (Java 21) and frontend lint, typecheck, Vitest, and build (Node 20). `.github/workflows/journey-tests.yml` executes journey tests with `retries: 0` against the pre-built Next.js production server (`npx next start -p 3000`).
  - **Persistence**: follow the pre-deployment baseline-first migration convention in `docs/engineering/repository-conventions.md`.
  - **Workflow**: keep changes issue-focused and target pull requests at `main`; follow the repository conventions in `AGENTS.md`.
