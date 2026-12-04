# Test Coverage Gap Audit

This risk-based audit identifies critical verification gaps across the thirteen registered user journeys and core invariants.

A **non-mocked gap** denotes a registered journey or invariant lacking automated verification against real backend services, persistence, or real browser execution (i.e. possessing only Tier 1 unit or Tier 2 mocked-API test coverage, with zero Tier 3 or Tier 4 coverage).

| Gap ID | Journey / Invariant | Current Coverage | Missing Evidence Tier | Risk & Failure Scenario | Tracked by |
|---|---|---|---|---|---|
| **GAP-01** | J10, J11, J12 (Full-stack auth & session lifecycle) | Tier 2 (`SessionBootstrap.test.tsx`), Tier 3 (`LocalAuthIntegrationTest.kt`) | Tier 4 (Full-stack browser + cookie persistence) | Browser cookie handling discrepancies (`SameSite`, `Secure`), CSRF token mismatch on client form submit, or silent session expiration. | Sign-in and registration are exercised through the real API by every real-backend run (`journeys/support/journeyEnv.ts`), but no browser journey for J10–J12 runs against the real backend: by decision (F176) Tier 4 is the four header tabs only; #717 |
| **GAP-02** | J07 (Dynamic similarity reranking pipeline) | Tier 2 (`SimilarPositionsView.test.tsx`), Tier 3 (`SimilarPositionsControllerIntegrationTest.kt`) | Tier 4 (Full-stack browser + Stockfish subprocess) | Client timeout on long engine continuation batches (100 candidates), UI lockup on subprocess crash, or dynamic token parsing divergence. | #717 |
| **GAP-03** | J05 (Game import & analysis polling) | Tier 2 (`ImportJobStore.test.tsx`), Tier 3 (`GameImportServiceBaseIntegrationTest.kt`) | Tier 4 (Full-stack browser polling to analysis) | Polling race conditions, premature polling termination on network jitter, or unhandled UI state when analysis finishes in background. | Covered by the J05 happy path (connect, import, finish) on the real backend, `journeys/happy/walks.ts`; failure paths stay in the mocked journeys by decision (F176); #717 |
| **GAP-04** | INV-03 (Interactive mode isolation & boundary leaks) | Tier 2 (`PuzzlesFeaturesAndFixes.test.tsx`, `BlindfoldContinuationFlow.test.tsx`) | Tier 4 (interaction sequences against the real stack) | Rapid mode switching between Challenge, Blindfold, and Line Exploration leaves lingering keyboard event listeners or corrupted board orientation. | Mocked mode-switching checks in `j03-line-exploration.spec.ts`; full-stack in #717 |
| **GAP-05** | J01, J05, INV-04 (Progress interval derivation) | Tier 1 (`ProgressServiceTest.kt`), Tier 2 (`PositionProgressView.test.tsx`), Tier 3 (`ProgressControllerIntegrationTest.kt`) | Tier 4 (Full-stack end-to-end progress timeline) | Disconnect / reconnect of Chess.com account fails to refresh personal Progress interval baseline in running UI without page reload. | #717 |

## Agreed end-to-end scope (F176; issue [#911](https://github.com/NathanZK/ChessEcho/issues/911))

Tier 4 is kept small and strict: **happy paths only, checking that the frontend and the real backend agree.** Wording, layout, error states and every decided rule stay in the mocked journeys (Tier 2).

| Tab | Journey | The happy path | What is checked between frontend and backend |
|---|---|---|---|
| Import Games | J05 | Register, connect `e2e_player`, import | The request carries the account id, not a typed username; the polled job reaches completed; the games the backend lists equal what the page reports |
| My Games | J04 | List, analyse one game | The list and total equal the backend's; the mistakes shown equal the stored analysis; View game uses the stored URL; a reload keeps the state |
| Weakness Library | J01 | Build clusters, open one | The job completes; the cards equal the backend's ranked list in count and order; the variations equal the backend's positions; Practice sends the cluster id |
| Practice Puzzles | J02 | Open the queue, solve a puzzle | The first puzzle is the backend's first for that weakness; the move is accepted; the backend's solved count goes from 0 to 1; a reload returns to the same puzzle |

- **A happy path is populated.** Every step first asserts the result is not empty, then compares it with the backend. Both cluster types must come back populated: a Structural list that returns empty fails the test, it is never a pass. The same holds for the games list, the practice queue and an analysis (at least one mistake).
- **One shared database, one test at a time.** Each walk prepares its own state through the real API (register, connect, import, analyse, build) and finds the data an earlier walk left; they run in file order j01, j02, j04, j05. `PlaywrightConfig.test.ts` pins the scope: exactly four `@real` tests.
- **Expected values come from the backend** (intercepted or read through the API), never typed into the test.
- **A small test double, just enough:** a generated Chess.com archive of 10 games (`scripts/test-double/generate-e2e-archive.js`, committed with its JSON and checked in CI), two opening families of five games identical up to a deliberate blunder, so the backend analyses that position (it needs 5 occurrences) and a build gives Structural and Dynamic clusters with real mistakes. The engine is the bundled Stockfish capped at depth 10 on one thread (`bounded-stockfish.sh`), the depth the backend needs for its stored continuations. Measured: about 2 s import, 3 s analysis, 40 s stored continuations, 1 s build, 27 s for the four tests.
- **Out of Tier 4:** Exact-Position Analysis, Decision Timing, Similar Positions, Progress, the Explore dialog, and the old failure and sign-in entry-point tests. They stay in the mocked journeys.
- **Unbuilt steps** are written for the decided design and wrapped in `pending(...)`, which must fail until the step is built. `test.fail()` is not used in this suite.
- **CI:** the real-backend walks live in their own workflow, `fullstack-e2e.yml`, which runs on request (`workflow_dispatch`) and weekly, not on every pull request (about ten minutes). The same journeys run mocked on every pull request. Run them locally with `npm run test:e2e:docker`.
- **Same journeys, two backends.** The happy path of each of J05, J04, J01 and J02 is written once (`journeys/happy/walks.ts`) and runs on the mocked API by default or on the real backend with `JOURNEY_BACKEND=real` (`npm run test:e2e:docker`), so the mock contract cannot drift from the real one. Each walk compares the page with what the page received and checks every list is populated.
- **Status:** all four walks are built, with no `pending(...)` step, and pass locally on the real stack (issue #911). Passing on a GitHub runner is still to be shown.

