# Backend architecture

This guide is the implementation-oriented entry point for ChessProbe's backend.
It covers the controller-backed HTTP surface and the boundaries behind it; the
frontend-to-API/UI path is tracked separately by [#424](https://github.com/NathanZK/ChessEcho/issues/424).
The [API contract](../../API_CONTRACT.md) describes external behavior, while
the linked subsystem documents below retain deeper domain detail.

## Boundaries

| Boundary | Responsibility and data |
|---|---|
| HTTP | Spring MVC controllers bind query/path/body inputs to domain values or request DTOs. Responses are DTOs, pages, or empty status responses. |
| Request identity | `SessionAuthenticationFilter` resolves an opaque session cookie into an optional request principal and seeds the readable CSRF cookie. The principal argument resolver rejects only handlers that require a principal. The CSRF interceptor is registered for a finite set of paths. |
| Application behavior | Services coordinate identity/session lifecycle, account association and ownership, imports, analysis, recommendation, training, and progress. Some controllers intentionally call repositories directly; those cases are shown below. |
| Persistence | Spring Data repositories persist users, identities, sessions, accounts, jobs, games, positions, occurrences, engine evaluations, and training attempts/events in PostgreSQL. Flyway applies the pre-deployment baseline at `backend/src/main/resources/db/migration/V1__baseline.sql`; database constraints and triggers enforce invariants in addition to service checks. |
| External/process | `ChessComClient` calls the Chess.com PubAPI. `StockfishService` manages the Stockfish subprocess for analysis and move evaluation. |

The endpoint diagrams and tables below cover 38 method mappings across all 17
current controllers, including routes behind profile/property conditions.

### Decoupled Processing Lifecycles

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "diagramPadding": 120}}}%%
flowchart TB
    subgraph External ["External Services & Subprocesses"]
        PubAPI["Chess.com PubAPI"]
        Stockfish["Stockfish Engine<br/>(Subprocess)"]
    end

    subgraph DataStore ["Shared PostgreSQL Persistence"]
        DB_Core[("Accounts, Games, Positions,<br/>Occurrences, Engine Analysis")]
        DB_Clusters[("Cluster Snapshots,<br/>Clusters, Assignments")]
        DB_User[("Users, Sessions, Credentials,<br/>Training Attempts & Events")]
    end

    subgraph Workflows ["Decoupled Processing Lifecycles"]
        W1["1. Game Ingestion Pipeline<br/>Async Job: Archives to Replay,<br/>Occurrences (no engine analysis)"]
        W2["2. Weakness & Practice Derivation<br/>Read-Time Join: Occurrences,<br/>Evaluations, Recency Decay"]
        W3["3. Thematic Clustering & Discovery<br/>Async Snapshot Job:<br/>Relaxed MNN + CWTS Leiden"]
        W4["4. Dynamic Similarity Retrieval<br/>Online Query: DynamicInvertedIndex<br/>+ Stockfish Rerank"]
        W5["5. On-Request Engine Analysis<br/>AccountAnalysisQueue: account positions<br/>or one game's plies (429 Throttled)"]
        W6["6. Interactive Move Evaluation<br/>Online Query: stored analysis first,<br/>else Stockfish (MoveEvaluationService)"]
    end

    PubAPI -.-> W1
    W1 --> DB_Core

    DB_Core --> W2
    DB_User --> W2
    DB_Clusters --> W2

    DB_Core --> W3
    W3 --> DB_Clusters

    DB_Core --> W4
    W4 -.-> Stockfish

    DB_Core --> W5
    W5 -.-> Stockfish
    W5 --> DB_Core

    DB_Core --> W6
    W6 -.-> Stockfish
```

## Request identity, account scope, and errors

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
    Client[HTTP client] --> Filter[SessionAuthenticationFilter]
    Filter -->|"principal or absent;<br/>seed XSRF cookie"| MVC[Spring MVC]
    MVC --> CSRF{"Registered CSRF path<br/>and mutating method?"}
    CSRF -->|"yes: compare cookie<br/>and header"| Handler[Controller]
    CSRF -->|no: continue| Handler
    Handler --> Resolver{Principal parameter}
    Resolver -->|"required & absent: 401"| Errors[Exception mapping]
    Resolver -->|"optional or not requested"| Logic["Service or direct<br/>controller logic"]
    Logic --> Errors
    Errors --> Response[HTTP response]
```

`SessionAuthenticationFilter` never rejects a request; an invalid, expired, or
absent session simply yields no principal. A required `AuthenticatedPrincipal`
is then rejected by `AuthenticatedPrincipalArgumentResolver` with 401. Optional
principal parameters opt into guest-capable routes. The session filter does not
by itself authorize access to an account or job.

The CSRF interceptor checks non-safe methods only when the path matches one of
these registrations: `/api/logout`, `/api/dev/session`, `/api/accounts`,
`/api/accounts/*/connection`, `/api/games/import`, `/api/games/*/analyze`,
`/api/analysis/start`, `/api/puzzles/attempt`, `/api/puzzles/events`,
`/api/weaknesses/recurring/discover`, and `/api/weaknesses/recurring/jobs/*/cancel`
(`SessionWebConfig`), plus `/api/register` and `/api/login` (`LocalAuthWebConfig`).
For those handlers it compares `X-XSRF-TOKEN` with the
`XSRF-TOKEN` cookie in constant time. GET, HEAD, OPTIONS, and CORS preflight are
exempt. Other POST/DELETE routes do not acquire CSRF protection merely by using
the same controller package.

`AccountOwnershipService` is the application boundary for account connections
and account-backed access. `ChessAccount` holds shared identity and
`AccountConnection` links users to accounts; many users may connect one account,
but each user may have only one current connection. Guest username-based
reads/imports ignore connection state. Authenticated imports and personal
Progress require the caller's explicit current connection. Authenticated
shared-data reads by account UUID require a principal and an existing account,
not a current connection. Personal history is separately scoped by user and
account. A username, account UUID, or job UUID is not an authentication
credential.

`GlobalExceptionHandler` maps authentication and CSRF failures to 401
`UNAUTHENTICATED` and 403 `CSRF_FAILED`; account absence/denial to 404/403;
request validation to 400 `VALIDATION_ERROR`; and resource absence to 404
`NOT_FOUND`, using structured `ErrorResponse` bodies. It also maps duplicate
registration, a lost active-import insert race (a start normally adopts the
active job), and an analysis already running for a guest without its token to 409. Endpoint tables call out
additional route-specific responses.

See [identity and session](identity-and-session.md) and
[API contract](../../API_CONTRACT.md) for lifecycle
and ownership invariants.

## Identity and connected accounts

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "diagramPadding": 120}}}%%
flowchart TB
    Register[POST /api/register] --> Local["LocalCredentialService<br/>and session persistence"]
    Login[POST /api/login] --> Local
    Me[GET /api/me] --> Principal[Required principal resolver]
    Principal --> MeResponse[CurrentUserResponse]
    Logout[POST /api/logout] --> Revoke["IdentitySessionService<br/>revokes optional cookie"]
    Revoke --> Clear[Clear session cookie]
    Dev[POST /api/dev/session] --> DevIdentity["Conditional<br/>DevIdentityProvider"]
    DevIdentity --> Session["IdentitySessionService<br/>and session cookie"]
    List[GET /api/accounts] --> Accounts[AccountOwnershipService]
    Associate[POST /api/accounts] --> Accounts
    Disconnect["DELETE /api/accounts/<br/>{accountId}/connection"] --> Accounts
    Accounts --> AccountRows[("AccountConnectionRepository<br/>and ChessAccountRepository")]
```

The dev-session route exists only under the `{dev, local}` profile allowlist
and when `chessprobe.auth.dev-mode.enabled=true`; otherwise its controller is
absent. The table records the response and access boundary for each route.

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `POST /api/register` | `AuthController`; `RegistrationRequest` JSON → `LocalCredentialService` → identity/session persistence; writes the session cookie. | 201 `AuthResponse`. | CSRF; no pre-existing session required. Duplicate canonical email maps to 409. |
| `POST /api/login` | `AuthController`; `LoginRequest` JSON → `LocalCredentialService` → identity/session persistence; writes the session cookie. | 200 `AuthResponse`. | CSRF; no pre-existing session required. Unknown email and wrong password share 401 `INVALID_CREDENTIALS`. |
| `GET /api/me` | `SessionController`; required `AuthenticatedPrincipal` → `CurrentUserResponse`. | 200 `CurrentUserResponse`. | Required session; absent/expired session is 401. |
| `POST /api/logout` | `SessionController`; optional configured session-cookie value → `IdentitySessionService.revokeSession` when present → cookie clear. | 204, idempotent. | CSRF; no principal required. |
| `POST /api/dev/session` | `DevSessionController`; servlet request → `DevIdentityProvider.claims` → `IdentitySessionService.establishSession` → session cookie and `CurrentUserResponse`. | 200 `CurrentUserResponse`. | CSRF; conditional profile/property route, otherwise 404. |
| `GET /api/accounts` | `AccountController`; required principal → `AccountOwnershipService.listOwnedAccounts` → `AccountConnectionRepository` and `ChessAccountRepository`. | 200 zero-or-one `ChessAccountResponse` list. | Required session; returns the caller's current connection. |
| `POST /api/accounts` | `AccountController`; principal and `AccountAssociationRequest` JSON → `AccountOwnershipService` → locked user row, shared account lookup/create, and connection insert. | 201 when the shared account is new; 200 when already present or idempotently connected. | Required session and CSRF. A different second connection returns `409 ACCOUNT_CONNECTION_LIMIT_REACHED`. A name with no shared account is confirmed with Chess.com first: `404 PLAYER_NOT_FOUND` or `503 CHESS_COM_UNAVAILABLE`. |
| `DELETE /api/accounts/{accountId}/connection` | `AccountController`; UUID path value and principal → `AccountOwnershipService.disconnect` → locked user row and connection deletion. | 204. | Required session and CSRF; removes only the caller's connection. |

## Imports and game reads

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
    Start[POST /api/games/import] --> Own["Resolve guest username<br/>or connected account ID"]
    Own --> Job[(Persist immutable AsyncJob)]
    Job --> Accepted[202 ImportJobResponse]
    Job --> Worker["@Async worker claims job<br/>and reloads snapshot"]
    Worker --> PubAPI["Chess.com archives<br/>and monthly games"]
    PubAPI --> Parse["Parse PGN and<br/>replay positions"]
    Parse --> UserData[("Game, Position,<br/>PositionOccurrence")]
    UserData --> Prepare["Queue similarity preparation<br/>(no engine analysis)"]
    Worker --> Poll["GET /api/jobs/{id}"]
    Poll --> Status[JobStatusResponse]
    Games[GET /api/games] --> GameService["GameService and<br/>account resolution"]
    GameService --> GameRows[("ChessAccount and<br/>GameRepository")]
    GameRows --> GamePage[Page of GameDto]
```

The import controller creates a job (or adopts the account's active one) and
submits a new job's ID to `GameImportService.executeImportJob`; the worker is
asynchronous. The worker
reconstructs its command from the persisted immutable account/date/time-control/
color snapshot, not a later request. Transactions wrap database work rather
than outbound Chess.com calls. The job tracks import status (derived-processing
status is read from `ArchiveDerivedProcessing`), uses worker tokens and leases, records progress, and can fail on
invalid persisted configuration or failed work. A database constraint prevents
overlapping active imports for one account. A scheduled sweep recovers
`PROCESSING` jobs whose lease lapsed and `QUEUED` jobs older than
`chessprobe.import.stale-queued-job-threshold-ms` (default 5 minutes) whose task
never started; it re-submits them through the `@Async` proxy, so recovered
imports run on the import executor, never on the scheduler thread. Claiming is
idempotent, so a re-submitted job that is already running is a no-op. After each
committed derived-processing batch, `DerivedProcessingCoordinator` invalidates the
account's `PositionSimilarityCache` and `DynamicSimilarityCache` entries.

Import runs no engine analysis. A completed job queues similarity preparation
(`SimilarityPreparationService.prepare`, which only writes pending rows and
queues ids); `GET /api/similarity/preparation` reports its progress. Engine
analysis is started on request (`POST /api/analysis/start`,
`POST /api/games/{id}/analyze`) and runs on the in-memory `AccountAnalysisQueue`,
one job per account at a time. An account start queues only positions reached
at least `chess.analysis.min-occurrences` times that have no stored engine
analysis yet and that one account (this one or another sharing the position)
has reached that often with one colour (`GameRepository.PENDING_POSITION_IDS`), so a position analysed
once is not queued again by an account start, even when new moves were played
there; a game's own analysis evaluates every ply of that game.

Analysis is global per position. `EngineAnalysisOrchestrator` selects positions
reached at least `chess.analysis.min-occurrences` times; `EngineAnalysisService` evaluates missing candidates without holding
a database transaction around Stockfish. Unique position/move constraints
provide conflict-safe recovery. Evaluations persist root-relative centipawn
and mate scores (`baselineEvalMate`, `bestMoveEvalMate`, `evalMate`), which are
mutually exclusive and disallow zero mate. Evaluation loss (`EvaluationLossPolicy`)
uses an 8-case piecewise function bounded in [0.0, 20.0]; losing mate against negative centipawns
returns null (horizon effect), causing downstream ranking and progress to skip
null-loss occurrences.

`GameParserService` replays PGN into account/game/color-scoped occurrences. Its
position key hashes the first four FEN fields; `EngineAnalysis` and its move
evaluations are shared by position, while weakness ranking is recalculated for
the selected account. The analysis occurrence threshold is five by default.

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `POST /api/games/import` | `GameImportController`; optional principal and validated `ImportGamesRequest` JSON → `GameImportService.startImportJob` → connection check, then the account's active job (adopted) or a persisted immutable `AsyncJob`; submits a new job's ID to `@Async executeImportJob`. | 202 `ImportJobResponse` (`adopted` true for an active job); 404 `PLAYER_NOT_FOUND` / 503 `CHESS_COM_UNAVAILABLE` when a guest's new player cannot be confirmed. | Optional session and CSRF. Guests select by username regardless of connection state; authenticated requests require an explicit currently connected account UUID. |
| `GET /api/jobs/{id}` | `GameImportController`; UUID and optional principal → `ImportJobStatusService` (`AsyncJobRepository` load plus `ArchiveDerivedProcessingRepository` derived-status lookup) → `AccountOwnershipService.authorizeJobRead` → `JobStatusResponse`. | 200 `JobStatusResponse`. | Optional session; any guest may poll a job by id, and authenticated callers jobs they initiated or of an account they are connected to. Missing or unresolved jobs map to 404. |
| `GET /api/games` | `GameController`; optional query inputs `username`, `platform` (default `CHESS_COM`), `accountId`, Spring `Pageable`; optional principal → `GameService` → `AccountOwnershipService` and `GameRepository` → `Page<GameDto>`. | 200 page of `GameDto`. | Optional session. Authenticated reads select any existing account UUID; username-based guest reads ignore connection state. |
| `POST /api/games/{id}/analyze` | `GameAnalysisController` → `GameAnalysisService.start` → `AccountAnalysisQueue` job analysing the game's unevaluated plies. | 202 `GameAnalysisResponseDto`, or 429 with `Retry-After: 5` when no capacity is free. | Optional session and CSRF; guests name the game's username. |
| `GET /api/games/{id}/analysis` | `GameAnalysisController` → `GameAnalysisService.read` → `GameReviewReader`; never runs the engine. | 200 `GameAnalysisResponseDto`. | Any signed-in user, or a guest with the account's analysis token. |
| `GET /api/analysis/status`, `POST /api/analysis/start` | `AnalysisController` → `AccountAnalysisService` → `AccountAnalysisQueue` and `EngineAnalysisOrchestrator`. | `AccountAnalysisResponse`; start answers 202, or 200 with nothing to analyse. | Connected account, or guest username; a guest needs the analysis token to read a guest's run and never sees a signed-in user's. CSRF on start. |

## Weaknesses and puzzles

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "diagramPadding": 120}}}%%
flowchart TB
    WeaknessRoute["GET /api/positions/<br/>weaknesses"] --> Weakness[WeaknessCalculationService]
    PuzzleRoute[GET /api/puzzles] --> Queue[ClusterPuzzleService]
    Clusters[("Active cluster<br/>snapshots")] --> Recurring[RecurringWeaknessQueryService]
    Occurrences --> Recurring
    Evaluations --> Recurring
    Recurring --> Queue
    Occurrences[("PositionOccurrence<br/>and Game")] --> Weakness
    Evaluations[("EngineAnalysis<br/>and MoveEvaluation")] --> Weakness
    Events[("User-scoped<br/>scheduling events")] --> Schedule["Adaptive scheduling<br/>(puzzles only)"]
    Schedule --> Queue
    Weakness --> WeaknessResponse["200 WeaknessResponse<br/>list"]
    Queue --> PuzzleResponse["200 PuzzleResponse<br/>list"]
```

Weaknesses and puzzles are read-time interpretations of occurrences and engine
evaluations. `WeaknessCalculationService` combines objective move loss with
optional account-scoped practical outcome evidence. The weakness list is ordered
by cost, independently of practice history. `ClusterPuzzleService` builds puzzles from the recurring-weakness rows and
schedules positions within each. These read routes do not invoke Stockfish or persist
a weakness materialization; the reserved `UserPositionWeakness` model is not
the active read path. See [precomputed weakness analysis](precomputed-weakness-analysis.md)
and [practical weakness prioritization](practical-weakness-prioritization.md).

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `GET /api/positions/weaknesses` | `WeaknessController`; optional `platform`, `username`, `accountId`, `minEvalLoss` (default 0.8), `minMistakeCount` (default 3), `page` (default 0), `size` (default 20), `phase`, `timeControl`; required `playerColor`; optional principal → `WeaknessCalculationService` → occurrence/game (filtered by phase and speed), engine/move-evaluation and practical-evidence reads → cost order (average loss, times reached, position, color) → page slice. | 200 list of `WeaknessResponse`. | Optional session; authenticated shared reads select any existing account ID, while guest username reads ignore connection state. GET is CSRF-exempt. |
| `GET /api/positions/{positionId}/occurrences` | `WeaknessController`; account selection as the weakness route; required `playerColor` (`WHITE`/`BLACK`); optional `phase`, `timeControl`, `page` (default 0), `size` (default 50) → `PositionOccurrenceService` → occurrence/game and engine/move-evaluation reads → newest-first page slice; `gameAnalysed` per occurrence from `GameReviewReader.analysedGameIds`. | 200 `PositionOccurrencesResponse`. | Same as the weakness route. GET is CSRF-exempt. |
| `GET /api/puzzles` | `PuzzleController`; optional `platform`, `username`, `accountId`, `playerColor`, `clusterId`, `clusterType`, `tag` (repeatable), `timeControl`, `minMistakeCount` (default 0), `limit` (default 5), `page` (default 0), `queueStartedAt`; optional principal → `ClusterPuzzleService` (one `REPEATABLE_READ` transaction, a fixed number of queries) → recurring-weakness read → per-weakness adaptive scheduling for a signed-in caller → page slice. | 200 list of `PuzzleResponse` with `X-Queue-Started-At`; 404 `CLUSTER_SUPERSEDED`. | Optional session; authenticated shared reads select any existing account ID, while guest username reads ignore connection state. GET is CSRF-exempt. |

## Continuation and move evaluation

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
    ContinuationRoute["GET /api/puzzles/<br/>continuation"] --> Continuation[ContinuationService]
    Continuation --> Engine["EngineMoveProvider<br/>and Stockfish"]
    Engine --> Candidates["ContinuationResponse<br/>or 404"]
    EvalRoute["GET /api/puzzles/<br/>evaluate-move"] --> EvalService[MoveEvaluationService]
    EvalService --> Stored[("Position and<br/>EngineAnalysis")]
    Stored --> EvalResponse[MoveEvaluationResponse]
    EvalService -->|"no stored loss<br/>for the move"| Stockfish[Stockfish subprocess]
    Stockfish --> EvalResponse
```

`ContinuationService` returns `EngineMoveProvider` candidates from Stockfish
for the only `ContinuationMode`, `ENGINE`. Move evaluation validates FEN and move
legality, then returns the stored analysis of the position (`PositionRepository`
by four-field hash, `EngineAnalysisRepository`) when it has a best move and a
stored loss for the move; otherwise it searches with Stockfish. Nothing is
persisted. `evalCp` is null when the loss cannot be computed (the loss is then
reported as 0.0).

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `GET /api/puzzles/continuation` | `PuzzleController`; required `fen`; optional `mode` (default and only value `ENGINE`) → `ContinuationService` → `EngineMoveProvider`/Stockfish. | 200 `ContinuationResponse`, or 404 when no candidates exist. | No principal; GET is CSRF-exempt. |
| `GET /api/puzzles/evaluate-move` | `PuzzleController`; required `fen` and `move` → `MoveEvaluationService` validates position/move, reads stored analysis, else calls Stockfish. | 200 `MoveEvaluationResponse`; invalid FEN/move maps to 400. | No principal; GET is CSRF-exempt. |

See [puzzle continuation architecture](puzzle-continuation.md) for the
provider pattern and candidate collection.

## Training and progress

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "diagramPadding": 120}}}%%
flowchart TB
    AttemptRoute["POST /api/puzzles/<br/>attempt"] --> AttemptService[TrainingAttemptService]
    AttemptService --> AttemptRepo[(TrainingAttemptRepository)]
    AttemptRepo --> AttemptResponse[TrainingAttemptResponse]
    EventRoute["POST /api/puzzles/<br/>events"] --> EventService[PuzzleSubmissionService]
    EventService --> EventRepos[("AccountOwnership, occurrence,<br/>user, event repositories")]
    EventRepos --> EventResponse["202, 404 or 409"]
    ProgressRoute["GET /api/positions/<br/>{positionId}/progress"] --> Progress[ProgressService]
    PositionsRoute["GET /api/progress/<br/>positions"] --> Practiced[PracticedPositionProgressService]
    Practiced --> Progress
    ClusterRoute["GET /api/progress/<br/>weaknesses"] --> ClusterProgress[ClusterProgressService]
    ClusterProgress --> ProgressRepos
    Progress --> ProgressRepos[("Selected connection, occurrences,<br/>user SOLVED events,<br/>engine analysis")]
    ProgressRepos --> ProgressResponse[ProgressResponse]
```

A training attempt is saved through `TrainingAttemptService`; a scheduling
event is written by `PuzzleSubmissionService` after resolving the account and
matching occurrence (an identified `SOLVED`/`FAILED` submission is idempotent per
`submissionId`).
`ProgressService` reconstructs baseline and SOLVED-gated intervals deterministically
in memory on each read from the explicitly selected current connection's
occurrences, their `Game.playedAt` timestamps, and the authenticated user's SOLVED
events for that account. A game's outcome is read from `game.white_outcome`, stored at
import and reversed for Black. The practised-positions list runs the same interval computation over a slim occurrence
projection; cluster progress is derived over the current active snapshot members. Checkpoint UUIDs serve as stable observation identities.
Late-imported games integrate deterministically upon read without summary invalidation
or persisted progress rows.

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `POST /api/puzzles/attempt` | `TrainingAttemptRequest` JSON and optional principal → `TrainingAttemptService` validates timing, outcome, `solved` and the position (`PositionRepository` for `positionId`, `FenPositionValidator` for `fen`), optionally resolves `accountId`, then inserts through `TrainingAttemptRepository`. | 200 `TrainingAttemptResponse`; 404 for an unknown `positionId`. | Optional session; authenticated attempts on a `positionId` must select an account (a typed-in `fen` need not), and account UUIDs require a session. CSRF required. |
| `POST /api/puzzles/events` | `PuzzleEventController`; `PuzzleEventRequest` JSON and required principal → `PuzzleSubmissionService`: `AccountOwnershipService.resolveSharedAccount`, `PositionOccurrenceRepository` lookup, then a `PuzzleSchedulingEventRepository` insert (idempotent with `submissionId` and `submittedMove`). | 202 with a `PuzzleSubmissionReceipt`, or empty for a plain event; 404 if no matching occurrence; 409 `PUZZLE_SUBMISSION_CONFLICT` for a reused `submissionId`. | Required session. CSRF required. |
| `GET /api/puzzles/{positionId}/attempt-count`, `GET /api/puzzles/attempt-count` | `PuzzleEventController`; `accountId` and `playerColor` for a stored position, or `fen` and `playerColor` → `PuzzleSubmissionService` reads the user's `training_attempt` rows for that position hash and colour. | 200 `PuzzleAttemptCountResponse`. | Required session. GET is CSRF-exempt. |
| `GET /api/positions/{positionId}/progress` | `ProgressController`; UUID path value, required `playerColor`, current connected `accountId`, positive finite `minEvalLoss`, and principal → `ProgressService` verifies the connection and reads that account's occurrences plus the user's SOLVED events and engine evaluation; classifies mistakes using the selected Weaknesses threshold and computes baseline/intervals in memory. | 200 `ProgressResponse`; 400 for missing selection or invalid threshold; 404 for unknown/unconnected account. | Required session and current connection. No derived progress row is written. |
| `GET /api/progress/positions` | `PracticeProgressController`; `accountId`, `page` (0), `size` (50, max 100), principal → `PracticedPositionProgressService` computes every practised position and colour with a fixed number of queries, then pages. | 200 `PracticedPositionsResponse`. | Required session and current connection. |
| `GET /api/progress/weaknesses`, `/{clusterId}` | `PracticeProgressController`; `accountId`, principal → `ClusterProgressService`, ranks from `RecurringWeaknessQueryService`. No progress row is written. | 200 `ClusterProgressRow[]` or `ClusterProgressResponse`; 404 for a cluster outside the active snapshots. | Required session and current connection. |

## Long decisions

Isolates critical board positions where the player spent an unusually long time thinking before moving.

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `GET /api/positions/long-decisions` | `LongDecisionController`; `accountId`, optional `timeControl` (omitted = all speeds), `minSeverity`, `minDurationSeconds`, `thresholdSeconds`, `page` (default 0), `size` (default 20), required `AuthenticatedPrincipal` → `LongDecisionService.findLongDecisions` → one paged `PositionOccurrence`/`Game` query that ranks each move by the `DecisionTimingPolicy` bands of its own speed; ordered by severity, share of the Critical threshold, id. | 200 `LongDecisionPageResponse`; 400 without a filter or for a rejected value. | Required session connected to the account (403 otherwise, 404 unknown). |

## Thematic recurring weaknesses

Discovers thematic weakness clusters across account positions using graph community detection (CWTS Leiden modularity optimization over a Relaxed Mutual Nearest Neighbor graph). Operates as an independent offline asynchronous job lifecycle.

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `POST /api/weaknesses/recurring/discover` | `RecurringWeaknessController`; `RecurringDiscoveryRequest` JSON (`accountId` or `username`, optional `clusterType`, `rebuild`) and optional principal → `RecurringWeaknessDiscoveryService.triggerDiscovery` → in-memory job that generates snapshots and promotes them on completion. | 202 `RecurringDiscoveryJobResponse` (with `failedClusterTypes`). | Optional session; CSRF required. |
| `GET /api/weaknesses/recurring/jobs/{jobId}` | `RecurringWeaknessController`; job UUID, optional `X-Discovery-Job-Token` and principal → `getAuthorizedJob`. | 200 `RecurringDiscoveryJobResponse`. | Guest token, initiator, or connected user for guest jobs. |
| `GET /api/weaknesses/recurring/jobs/active` | `RecurringWeaknessController`; `accountId`/`username`, optional token and principal → `findActiveJob`. | 200 `RecurringDiscoveryJobResponse`; 204 when none is running or visible. | Account selection as the list; job visibility as above. |
| `POST /api/weaknesses/recurring/jobs/{jobId}/cancel` | `RecurringWeaknessController`; job UUID, optional token and principal → `cancelAuthorizedJob` → transitions job to CANCELLED. | 200 `RecurringDiscoveryJobResponse`. | As job status; CSRF required. |
| `GET /api/weaknesses/recurring` | `RecurringWeaknessController`; `accountId`/`username`, optional `clusterType` and principal → `RecurringWeaknessQueryService.getRecurringWeaknesses` → statistics computed from the active snapshots, both types ranked by mean mistake loss. | 200 list of `RecurringWeaknessResponse`. | Optional session. |
| `GET /api/weaknesses/recurring/freshness` | `RecurringWeaknessController`; account selection as the list → `RecurringWeaknessQueryService.getFreshness`. | 200 `ClusterFreshnessResponse`. | Optional session. |
| `GET /api/weaknesses/recurring/{clusterId}/positions` | `RecurringWeaknessController`; cluster UUID, `page`, `size`, `playableOnly`, optional `accountId` → `RecurringWeaknessQueryService.getClusterPositions` → one row per member position with its occurrences, paged by position; each `ClusterOccurrenceDto.gameAnalysed` comes from `GameReviewReader.analysedGameIds` for the page's games. | 200 `ClusterMemberPositionsResponse`; 404, or 404 `CLUSTER_SUPERSEDED` after a rebuild. | Required session connected to the account. |

## Tactical position similarity

Retrieves structurally or dynamically similar positions across historical games matching an input orthodox FEN.

| Method and path | Controller inputs and execution/data path | Response | Access boundary |
|---|---|---|---|
| `GET /api/positions/similar` | `PositionSimilarityController`; `fen`, optional `accountId`/`username`, `limit` (default 20), `depth` (default 8), `multiPv` (default 1), `mode` (`STRUCTURAL` or `DYNAMIC`), optional principal → `PositionSimilarityService`. Mode `STRUCTURAL` uses an in-memory inverted index on pawn and piece placement subvectors; mode `DYNAMIC` uses `DynamicInvertedIndex` with Stockfish candidate reranking (depth raised to at least 16, one line; `multiPv` is unused) under `SimilarityConcurrencyManager`. | 200 `SimilarPositionsResponse`; 400 for invalid FEN or parameters. | Optional session. GET is CSRF-exempt. |
| `GET /api/similarity/preparation` | `PreparationController`; `accountId`, or guest `username` with `platform` (default `CHESS_COM`), optional principal → `SimilarityPreparationService.progress`; read-only, never starts work. | 200 `PreparationProgressResponse` (state, prepared and total positions). | Signed-in callers name an account they are connected to (403/404); guests name a username (401 with `accountId`). GET is CSRF-exempt. |

## Stockfish Subprocess Lifecycle and Concurrency Model

Stockfish execution in ChessProbe is decoupled across five distinct lifecycles:
1. **Position Analysis** (`EngineAnalysisService`): Run by the on-request account analysis jobs (item 5), never by import, on positions reached $\ge 5$ times. Executes depth-16 MultiPV-5 analysis sequentially with global deduplication across users.
2. **Dynamic Similarity Evaluation** (`PositionSimilarityService`, `DynamicQueryResolver`): Evaluates candidate positions for query-time similarity matching using `DynamicInvertedIndex` tokens. Guarded by `SimilarityConcurrencyManager`. The preparation worker queued after import (`DynamicContinuationCoordinator`) starts its next position only while no permit is held.
3. **Interactive Move Evaluation** (`MoveEvaluationService`): Judges every practice move that the position's stored data does not know (from every entry, since #956, as well as exploration moves), from stored analysis when it covers the move, otherwise with a live search.
4. **Continuation Opponent Moves** (`EngineMoveProvider`): Generates candidate continuation lines for puzzle practice.
5. **On-Request Analysis Jobs** (`AccountAnalysisService`, `GameAnalysisService`): Analyse an account's eligible positions or every ply of one game in the background. `AccountAnalysisQueue` runs one job per account at a time; its state is in memory (single backend instance), and finished or interrupted work is derived from stored evaluations, the `account_analysis` row and `game.analysis_requested_at`.

### Process Execution & Recycling
- **Subprocess Spawning**: Spawns the Stockfish executable declared in `chess.stockfish.path` via `ProcessBuilder`.
- **UCI Protocol**: Interacts using standard UCI commands (`uci`, `isready`, `position fen <fen>`, `go depth <d> multipv <m>`).
- **Watchdog Timeout**: Enforces a strict timeout on every engine invocation. If Stockfish fails to respond within the allotted window or produces malformed UCI output, the process is forcefully destroyed (`destroyForcibly()`) and recycled.

### Concurrency Control & Throttling
- **`SimilarityConcurrencyManager`**: Implements a bounded counting semaphore (configured via `chess.similarity.dynamic.max-concurrent-sessions`, default 2) protecting host CPU resources against thread saturation.
- **Dynamic Retrieval Fallback**: When all permits are in use during a `GET /api/positions/similar?mode=DYNAMIC` request, `PositionSimilarityService` returns a clean response with `fallbackReason: "CAPACITY_EXCEEDED"` without blocking the HTTP worker thread.
- **Analysis Job Throttling**: Each position of an analysis job holds one permit. Jobs of all accounts take turns on one permit fewer than the pool holds (at least one), so interactive searches keep one; a job waits up to `chessprobe.analysis.capacity-wait-ms` (default 60 s) before the job stops. `POST /api/games/{id}/analyze` returns **`429 Too Many Requests`** with **`Retry-After: 5`** when the account has no job and no permit is free. Move evaluation and continuation take no permit.

## Configuration and operational dependencies

| Concern | Current source/configuration |
|---|---|
| Database/schema | `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME`, and `SPRING_DATASOURCE_PASSWORD` (required outside the `dev` and `local` profiles; the `DatasourcePasswordStartupGuard` environment post-processor refuses to start without it); Hibernate validates the schema and Flyway loads `V1__baseline.sql`. |
| Chess.com PubAPI | `CHESS_PUBAPI_USERNAME` and `CHESS_PUBAPI_CONTACT` are required to build the User-Agent. `CHESS_PUBAPI_DELAY_MS`, `CHESS_PUBAPI_MAX_RETRIES`, `CHESS_PUBAPI_INITIAL_BACKOFF_MS`, and `CHESS_PUBAPI_MAX_BACKOFF_MS` control pacing/retries; `Retry-After` is capped by the max backoff. `CHESS_PUBAPI_CONNECT_TIMEOUT_MS` (5000), `CHESS_PUBAPI_READ_TIMEOUT_MS` (30000) bound each request, and `CHESS_PUBAPI_LOCK_WAIT_MS` (60000) bounds the wait for the global serialization lock, which is held per HTTP attempt so retry backoff never blocks other requests. Requests are globally serialized; 429 and selected transient 5xx responses are retried. |
| Stockfish | `STOCKFISH_PATH` selects the executable. Account analysis uses depth 16 and an occurrence threshold of 5 by default (`chess.analysis.min-occurrences`); `chessprobe.analysis.capacity-wait-ms` (60000) bounds its wait for a permit; `ENGINE_ANALYSIS_MULTI_PV` sets candidate breadth. Continuation uses `ENGINE_CONTINUATION_MULTI_PV` and `ENGINE_CONTINUATION_MAX_EVAL_LOSS`; move exploration uses `ENGINE_EXPLORATION_MAX_EVAL_LOSS`. |
| Sessions/CSRF | `CHESSPROBE_AUTH_COOKIE_SECURE`, `CHESSPROBE_AUTH_COOKIE_SAME_SITE`, `CHESSPROBE_AUTH_SESSION_IDLE_TIMEOUT`, `CHESSPROBE_AUTH_SESSION_ABSOLUTE_TIMEOUT`, and `CHESSPROBE_AUTH_DEV_MODE_ENABLED`; defaults are documented in `application.yml`. |
| Practical ranking | `CHESS_WEAKNESS_PRACTICAL_*` settings control enablement, sample floor, comparator/confidence policy, observation window, and policy version. See [practical weakness prioritization](practical-weakness-prioritization.md). |
| CORS | `AppConfig` allows credentialed requests from `http://localhost:3000` and `http://127.0.0.1:3000` with the configured API methods and headers. |

Springdoc's generated Swagger UI/OpenAPI endpoints, including `/swagger-ui.html`
and `/v3/api-docs`, are framework-generated rather than controller mappings and
are outside the endpoint tables. Exact configuration defaults are in
[`application.yml`](../../backend/src/main/resources/application.yml); operator setup
and required PubAPI User-Agent values are in the [README](../../README.md).
The high-level product model and package responsibilities are in
[`docs/tech-spec.md`](../tech-spec.md).
