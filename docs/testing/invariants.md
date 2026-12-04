# Cross-Cutting Invariants

This document formalizes the runtime invariants governing ChessProbe across all user journeys and interaction modes. Journey numbers (J01–J13) refer to [journey-registry.md](journey-registry.md). Each invariant names the tests that check it, as `file` — "test name"; where no test checks a part of the invariant, the entry says so.

---

### INV-01: Session Isolation
- **Statement**: Guests and authenticated users operate under distinct authorization capabilities. Guest operations are keyed by username without an `AccountConnection`; authenticated operations require an active session and connection. Private training data (attempts, scheduling events, Progress, owner-scoped jobs) is strictly scoped to `(app_user_id, chess_account_id)`.
- **Scope & Applicability**: J05, J10–J13, all authenticated API endpoints and Header components.
- **Failure Mode & Violation Impact**: Data leakage where private training history, personal Progress, or connected accounts are exposed across users or accessible without valid credentials.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/OwnerScopedAccessIntegrationTest.kt` — "shared reads are open to any principal while jobs stay owner-scoped"
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/SessionCookieAuthIntegrationTest.kt` — "a garbage session cookie fails closed"
  - `backend/src/test/kotlin/com/chessprobe/web/SessionAuthenticationFilterTest.kt` — "fails closed with no principal when the cookie does not resolve"
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/PracticeProgressIntegrationTest.kt` — "another user of the same account does not see my practice"

---

### INV-02: Evaluation Context Attribution
- **Statement**: Engine evaluations are shared across accounts keyed strictly by position identity (the first four FEN fields, `Position.hash`), but weakness ranking, mistake frequencies, and score rates are computed per account. Guest reads calculate statistics on the shared `ChessAccount` resolved by username.
- **Scope & Applicability**: J01, J04, J05, J09, `EngineAnalysisOrchestrator`, `ObjectiveWeaknessAnalyzer`.
- **Failure Mode & Violation Impact**: Inverted mistake calculations or cross-account pollution where one player's blunder profile mutates another player's weakness ranking.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/PracticalWeaknessControllerIntegrationTest.kt` — "deduplicates repeated occurrences and isolates account color position and SAN"
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/WeaknessControllerIntegrationTest.kt` — "guest requests can read weaknesses without a session"
  - `backend/src/test/kotlin/com/chessprobe/service/GameParserServiceTest.kt` — "transpositions generate the same hash", "different castling rights generate different hashes"

---

### INV-03: Practice Mode State Isolation
- **Statement**: Switching between Main Puzzle, Line Exploration (`CHESSECHO` / `BOTH_SIDES`), Challenge Mode, and Blindfold Mode must not leak event listeners, board orientation, or timers across modes; switching modes keeps the board position, and leaving a mode returns to the puzzle it was entered from. Answer secrecy before the first move is INV-11.
- **Scope & Applicability**: J02, J03, J06–J08, `PracticePuzzlesView`, `PuzzleFeedbackPanel`, `ChessBoardArea`.
- **Failure Mode & Violation Impact**: Lingering keyboard listeners or timers causing unexpected board moves; a mode switch that resets or corrupts the position.
- **Current Verification Method**:
  - `frontend/journeys/j03-line-exploration.spec.ts` — "steps 9–10: switching modes keeps the position; Previous / Next Move step over the reply pair"
  - `frontend/journeys/j03-line-exploration.spec.ts` — "step 11: Stopwatch counts up, freezes at the solve time, records it, and stays frozen in exploration"
  - `frontend/src/__tests__/BlindfoldContinuationFlow.test.tsx` — "leaves blindfold with the puzzle it was on"
  - No test checks directly that a mode's keyboard listeners are removed when it is left.

---

### INV-04: Progress Scoping
- **Statement**: Progress is derived from dated actual-game occurrences and the caller's `SOLVED` puzzle scheduling events (`PuzzleSchedulingEventRepository.findSolved`), scoped to the `(app_user_id, chess_account_id)` pair; cluster rows are computed over the members of the cluster's current snapshot. Every Progress read needs a session and an account the caller is connected to. Progress does not read `training_attempt` (see INV-07).
- **Scope & Applicability**: J13, `PracticeProgressController`, `ProgressController`, `ClusterProgressService`, `PracticedPositionProgressService`, `ProgressService`.
- **Failure Mode & Violation Impact**: Progress chart corruption where training from other users or unconnected accounts distorts progress graphs.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/PracticeProgressIntegrationTest.kt` — "another user of the same account does not see my practice", "every progress read requires a connected account"
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/ProgressControllerIntegrationTest.kt` — "authenticated history returns scoped solved intervals and excludes undated encounters"
  - `frontend/journeys/j13-progress.spec.ts` — "a guest is asked to sign in to see progress"

---

### INV-05: Double-Submit CSRF Enforcement
- **Statement**: Every state-changing endpoint (`POST`, `DELETE`: sign-in, registration, sign-out, account connection and disconnection, import, analysis starts, puzzle attempts and events, recurring discovery and cancel, and the development-only `/api/dev/session`) requires `X-XSRF-TOKEN` matching the `XSRF-TOKEN` cookie, compared in constant time (`CsrfEnforcementInterceptor`, registered in `SessionWebConfig` and `LocalAuthWebConfig`); safe reads (`GET`, `HEAD`, `OPTIONS`) are exempt.
- **Scope & Applicability**: J01–J05, J09, J11, J12.
- **Failure Mode & Violation Impact**: Cross-site request forgery triggering unauthorized game imports, analysis, account connections, or session terminations.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/OwnerScopedCsrfIntegrationTest.kt` — "account association and import reject every incomplete or mismatched csrf pair", "browser mutations for analysis, puzzles and recurring discovery require a csrf pair", "safe reads and head are not csrf protected"
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/LocalAuthIntegrationTest.kt` — "register and login reject missing CSRF before processing credentials"
  - `backend/src/test/kotlin/com/chessprobe/controller/SessionControllerTest.kt` — "POST logout without the CSRF header is rejected with 403"
  - `backend/src/test/kotlin/com/chessprobe/controller/AccountControllerTest.kt` — "DELETE account connection without CSRF token is rejected"
  - `frontend/src/__tests__/SessionCredentialsCsrf.test.ts` — "logout POSTs to /logout with credentials and the CSRF header from the cookie"

---

### INV-06: Engine Concurrency Semaphore
- **Statement**: One `SimilarityConcurrencyManager` (`chess.similarity.dynamic.max-concurrent-sessions` $\ge 1$, default 2) bounds engine work for dynamic similarity search (`PositionSimilarityService`, `DynamicQueryResolver`), analysis jobs (`AccountAnalysisQueue`, which together leave one permit free for interactive work when the pool holds two or more; with one permit they may take it), and the preparation worker (`DynamicContinuationCoordinator`, which starts a position only while no permit is held). Permits are released in a `finally` block. Move evaluation (`MoveEvaluationService`) takes no permit.
- **Scope & Applicability**: J01, J04, J05, J07, J09 (permit holders); J02, J03, J06–J08 (move evaluation, unbounded).
- **Failure Mode & Violation Impact**: Host CPU starvation under concurrent requests, analysis starving interactive search, or permanent permit leaks hanging future searches on engine anomalies.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/service/similarity/SimilarityConcurrencyManagerTest.kt` — "rejects maxConcurrentSessions less than 1 with IllegalArgumentException", "releases permit in finally block even when onPermitAcquired throws exception"
  - `backend/src/test/kotlin/com/chessprobe/concurrency/SimilarityConcurrencyManagerConcurrencyTest.kt` — "permits are strictly released under simulated engine timeouts across virtual threads"
  - `backend/src/test/kotlin/com/chessprobe/service/AccountAnalysisQueueTest.kt` — "jobs together leave one engine permit for interactive work"
  - `backend/src/test/kotlin/com/chessprobe/service/clustering/DynamicContinuationCoordinatorYieldTest.kt` — "the worker starts no position while a permit is held and starts it once released"
  - No test checks that move evaluation takes no permit; it holds because `MoveEvaluationService` has no `SimilarityConcurrencyManager` dependency.

---

### INV-07: One Source for Solved / Failed Counts
- **Statement**: The Solved and Failed counts in the practice view come only from the signed-in user's `training_attempt` rows for the position hash and colour: Solved counts solved attempts; Failed counts every other attempt except `CANCELLED` (an expired or hint-assisted solve is Failed). The page reads the counts back from the server after each answer instead of keeping its own tally. Progress (INV-04) reads `SOLVED` scheduling events, not `training_attempt`, so a typed-in position (J08), which records an attempt but no scheduling event, counts in Solved but not in Progress.
- **Scope & Applicability**: J02, J03, J06–J09; J13 reads the separate scheduling source.
- **Failure Mode & Violation Impact**: Two surfaces showing different numbers for the same practice, or counts that drift from what was stored.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/AttemptCountIntegrationTest.kt` — "solved, failed and expired attempts are counted and cancelled ones are not", "a hint-assisted solve counts as failed and sets no time", "another user's and guests' attempts are never counted"
  - `frontend/src/__tests__/PuzzleAttemptCount.test.tsx` — "counts correct and incorrect submissions without using timer identities", "counts a typed-in position by FEN and sends nothing to scheduling"

---

### INV-08: One Analysis Job per Account
- **Statement**: Engine analysis, account-wide ("Analyze my games") or per game ("Analyze"), runs through `AccountAnalysisQueue`: one job at a time per account, in order; a second start of the same job joins the running one and shares its progress; different accounts run independently. Import starts no analysis.
- **Scope & Applicability**: J01, J04, J05, J09.
- **Failure Mode & Violation Impact**: Duplicate engine work and conflicting progress for one account, or an import that silently starts analysis.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/service/AccountAnalysisQueueTest.kt` — "runs one job per account in order, and a second submit of a key joins it"
  - `backend/src/test/kotlin/com/chessprobe/integration/analysis/AccountAnalysisIntegrationTest.kt` — "two simultaneous starts share one job and its progress", "an account start waits for a running game analysis and a game start waits for the account's", "importing games starts no analysis"

---

### INV-09: Account-Only Decision Timing
- **Statement**: Decision Timing (`GET /api/positions/long-decisions`) is read only by a signed-in user connected to the account: no session is 401, an account the caller is not connected to is 403. A guest is asked to sign in and the page sends no request.
- **Scope & Applicability**: J06.
- **Failure Mode & Violation Impact**: A user's clock usage exposed to guests or other users.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/LongDecisionControllerIntegrationTest.kt` — "only the connected owner can read an account's long decisions"
  - `frontend/journeys/j06-decision-timing-practice.spec.ts` — "a signed-out visitor is offered Sign in beside Go to Import, and nothing is asked"

---

### INV-10: Sign-Out Leaves Nothing Personal
- **Statement**: Signing out revokes the session and leaves no personal data in the browser: personal `localStorage` keys, the active job, and position or search parameters in the address are cleared in every open tab, a late response from before sign-out does not repopulate the page, and the next user to sign in on the browser inherits nothing. Sound and the two count menus (Similar Positions results and My Games similar-position counts) are kept (F168, PO-DEC-17); the cited test checks that sound stays and the personal keys go, not the count menus.
- **Scope & Applicability**: J10–J12.
- **Failure Mode & Violation Impact**: The next person at a shared browser sees the previous user's positions, account or jobs.
- **Current Verification Method**:
  - `frontend/journeys/j10-j12-session-auth.spec.ts` — "F168, F181: signing out clears personal browser data and keeps only sound", "F168: signing out leaves no position or search in the address", "F168: a different user signing in on the same browser inherits nothing"
  - `frontend/journeys/j12-multi-tab-sign-out.spec.ts` — "logging out in Tab A terminates authenticated session and purges cached data in Tab B without page reload"
  - `frontend/src/__tests__/SessionLogoutExpiry.test.tsx` — "logout calls the session API, clears the active job, and drops a late puzzle response"

---

### INV-11: Answer Secrecy
- **Statement**: On a puzzle with a target move, the answer, engine continuation candidates, "Continue Exploration →" and blindfold continuation are not shown before the first move is submitted (per #638 AC2). Supplied FEN/PGN positions (J08) have no target and permit direct exploration. This holds in the UI only: the API sends the answer with the puzzle (`PuzzleResponse.targetMove` and `acceptableMoves` from `GET /api/puzzles`), so secrecy is not built at the API.
- **Scope & Applicability**: J01, J02, J06, J07, J09 (puzzles with a target move).
- **Failure Mode & Violation Impact**: Premature answer leakage exposing puzzle solutions before calculation.
- **Current Verification Method**:
  - `frontend/journeys/j02-practice-puzzles.spec.ts` — "hides the solution before solving and rejects a mistake with a clean reset"
  - `frontend/src/__tests__/BlindfoldContinuationFlow.test.tsx` — "is not offered on a fresh puzzle"
  - No test checks the API, because the API does not keep the answer secret.

---

### INV-12: Mistake-Only Dynamic Matches
- **Statement**: A dynamic similar-positions match lists only the occurrences where the move played was an inaccuracy or worse; occurrences with a smaller loss or no evaluation are left out, while `timesReached` still counts every time the position was reached.
- **Scope & Applicability**: J04, J07, `PositionSimilarityService`.
- **Failure Mode & Violation Impact**: Practice offered on positions the user played well, diluting the weakness signal.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/service/similarity/PositionSimilarityServiceDynamicTest.kt` — "dynamic matches keep only the times the move was an inaccuracy or worse"

---

### INV-13: Immutable Cluster Snapshot per Build
- **Statement**: Each Weakness Library build writes a new snapshot per cluster type; once active, a snapshot's clusters and assignments are not changed. Later builds reuse the active snapshot, a rebuild replaces it with a new one, and importing or analysing games neither changes it nor starts a build. Progress is computed over the current snapshot's members.
- **Scope & Applicability**: J01, J02, J13, `RecurringWeaknessDiscoveryService`, `PositionClusteringService`.
- **Failure Mode & Violation Impact**: Weaknesses changing under the user between rebuilds, or practice and Progress pointing at clusters that silently changed.
- **Current Verification Method**:
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/RecurringWeaknessFreshnessIntegrationTest.kt` — "discovery builds both types, reuses active snapshots and replaces them only on rebuild", "importing and analysing games keeps the clusters and starts no clustering or discovery"
  - `backend/src/test/kotlin/com/chessprobe/integration/controller/PracticeProgressIntegrationTest.kt` — "a rebuild keeps the practice and computes both periods over the new members"
  - No test checks directly that an active snapshot's rows are never updated; the closest tests above check that its id and listed weaknesses stay the same.
