# Frontend architecture

ChessProbe's frontend is a Next.js client application. `/` owns 6 active views:
Import Games, Tactical Weaknesses (with thematic Leiden cluster discovery),
Practice Puzzles, Long Decisions, Similar Positions, and Game Analysis;
`/login` and `/register` are separate routes. The views switch dynamically
inside the home route via active tab state, URL hash, and browser store recovery.
The [README architecture overview](../../README.md#architecture) links this
guide; backend processing is covered by issue
[#425](https://github.com/NathanZK/ChessEcho/issues/425).

For server-side identity, session behavior, and shared imported account data
vs. user-scoped training history, see
[Identity and Session](identity-and-session.md).
The [API contract](../../API_CONTRACT.md) defines request and response details.

## Route, session, and account boundary

This route map leads to the focused flows below: [import and jobs](#import-games-and-job-monitoring),
[long decisions](#long-decisions),
[weaknesses and progress](#weaknesses-library-and-position-progress), and
[practice and exploration](#practice-puzzles-and-exploration).

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
  routes["Next.js routes"] --> home["/ · tabbed home"]
  routes --> login["/login"]
  routes --> register["/register"]
  cookie["HttpOnly server<br/>session cookie"] --> bootstrap["GET /api/me"]
  storage["Browser storage<br/>context only"] -.-> home
  home --> bootstrap
  bootstrap -->|"200"| accounts["GET /api/accounts"]
  bootstrap -->|"401"| guest["Guest mode"]
  bootstrap -->|"other error"| sessionError["Session error"]
  accounts --> selected["Server-listed<br/>account selection"]
  selected --> disconnect["DELETE /api/accounts/<br/>{accountId}/connection"]
  home --> signOut["Sign out"]
  signOut --> logout["POST /api/logout"]
  login --> postLogin["POST /api/login"]
  register --> postRegister["POST /api/register"]
  postLogin -->|"success"| home
  postRegister -->|"success"| home
  disconnect -->|"confirmed"| clearAccount["Clear selected account<br/>(import record kept)"]
  logout --> clearSession["Clear local account,<br/>job, and puzzle state"]
```

The session cookie supplies identity; local browser stores restore tab,
username, account, job, and preference context but do not authorize requests.
Authenticated reads use an account ID returned by `GET /api/accounts`;
guest-eligible reads use a username after bootstrap resolves.

## Routes and state ownership

| Route or view | UI and state owner | Data boundary and rendered outcome |
| --- | --- | --- |
| `/` — shared shell | `app/page.tsx` composes `Header`, `ImportGamesView`, `LongDecisionsView`, `WeaknessesList`, `SimilarPositionsView`, `GameAnalysisView`, `PositionProgressView`, `ProgressView`, `PracticePuzzlesView`, and `ExplorePositionModal`. `Header` changes the selected tab. The tab is reflected in the URL hash and browser storage. | A single page switches among the 7 analytical views (Import Games, Tactical Weaknesses, Practice Puzzles, Long Decisions, Similar Positions, Game Analysis, and Progress); opening a tab does not navigate to another route. `ExplorePositionModal` opens an interactive Stockfish exploration overlay from any view. |
| `/` — session and account context | `useAccountSession` bootstraps session state in memory, then loads connected accounts for an authenticated user. `browserStores.ts` retains selected display context. | `GET /api/me` establishes authenticated, unauthenticated, or error UI state. Only an authenticated response triggers `GET /api/accounts`; a valid empty list becomes unconnected, while a failed or malformed list becomes a retryable account-loading error. |
| `/login` | `app/login/page.tsx` owns controlled email/password fields, password visibility, submit state, and error text. | `POST /api/login`; success navigates to `/`, while invalid credentials or request errors remain on the form with an alert. |
| `/register` | `app/register/page.tsx` owns the equivalent registration form state and links to `/login`. | `POST /api/register`; success navigates to `/`, while registration or request errors remain on the form with an alert. |

The session cookie is the authentication authority, not a username, account ID,
job ID, or browser-store value. `fetchCurrentSession` maps `GET /api/me` to
`loading`, `authenticated`, `unauthenticated`, or `error` in memory. The app
waits for this check before personalized requests. An unauthenticated result is
a supported guest state: username-based guest reads and imports remain
available. A session error is distinct from guest mode.

Browser storage is display and recovery context, not proof of identity:

| Browser state | Purpose | Authority |
| --- | --- | --- |
| Active tab and URL hash | Restore and navigate among the home views. | Client display state. |
| Username and selected account summary | Reopen a guest selection or show a previously selected connected account. | The server session and `GET /api/accounts` determine authenticated identity and valid account selection. |
| Active import job snapshot | Restore job progress after a page/tab revisit. | `GET /api/jobs/{id}` supplies current status and is rechecked by the server. |
| Puzzle ID and puzzle filters | Restore the selected practice item and user-facing search preferences. | The puzzle response and current in-memory interaction determine the rendered board; persisted values do not grant access. |
| Session user marker | Detect a changed authenticated owner and clear account-scoped browser context. | The user ID from `GET /api/me`; the marker itself is not authentication. |

When bootstrap identifies a different authenticated user, or returns
unauthenticated after a previous authenticated identity, selected account,
active job, username, and in-memory puzzle data are cleared. Request generations
are invalidated so late responses cannot restore prior private state. The saved
puzzle ID remains only a preference; puzzle data must still be fetched. Explicit
sign-out clears the same live state immediately. A never-authenticated guest
retains guest context. Bootstrap runs on page entry; the frontend does not
globally revalidate the session after that. Expiry or `401` responses are handled by the active flow:
for example, a job poll clears an unauthorized job, while account, weakness,
puzzle, and progress reads show their own error/retry states. Logout updates the
UI immediately and sends `POST /api/logout` with credentials and the CSRF
header; local state is cleared even if that request fails. Guest account
context is a Chess.com username, not a connected ChessProbe account. Connecting
while signed in calls `POST /api/accounts`; the server-returned account list and
UUID select the account. `DELETE /api/accounts/{accountId}/connection` confirms a
disconnect; on failure the current selection is retained, and a 404 triggers an
account-list reload before the UI reports the final state.

After `GET /api/accounts`, `Home` keeps the saved selection only if its UUID is
still present in that server response; otherwise it uses a requested preferred
account when valid or selects the first returned account. A valid empty list
clears the selection. Selecting a newly connected account replaces the current
context, and a change of account clears the persisted active job.

Imported games, occurrences, and derived analysis are shared account data.
Authenticated puzzle events, timed-training attempts, and position progress
belong to the signed-in user and selected account. The browser's selected
account only supplies request context; server-side session and ownership rules
remain authoritative.

See [`ConnectedAccountFlow.test.tsx`](../../frontend/src/__tests__/ConnectedAccountFlow.test.tsx),
[`AccountsApi.test.ts`](../../frontend/src/__tests__/AccountsApi.test.ts),
and [`SessionLogoutExpiry.test.tsx`](../../frontend/src/__tests__/SessionLogoutExpiry.test.tsx)
for selection reconciliation, account errors, sign-out clearing, and stale
response handling.

## Import Games and job monitoring

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "diagramPadding": 120}}}%%
flowchart TB
  form["ImportGamesView"] --> guest["Guest: username"]
  form --> connect["Authenticated:<br/>POST /api/accounts"]
  connect --> account["Selected server-listed<br/>account"]
  account -->|"disconnect · 204"| disconnect["DELETE /api/accounts/<br/>{accountId}/connection"]
  disconnect --> clear["Clear selection,<br/>keep import record"]
  disconnect -->|"404"| reload["Reload GET /api/accounts"]
  guest -->|"POST /api/games/import<br/>· username"| job["Job snapshot"]
  account -->|"POST /api/games/import<br/>· accountId"| job
  job -->|"GET /api/jobs/{id}<br/>· every 2s"| status["Import + analysis<br/>status"]
  status -->|"transient error"| job
  status -->|"401 / 403 / 404"| unavailable["Clear job + explain"]
  status -->|"import or analysis<br/>completes"| refresh["Refresh weaknesses"]
```

`ImportGamesView` owns the form: game types, player colour, and the period
(shortcuts for the last 1, 3, 6 and 12 months or all time, beside a custom
month range; the last 3 months by default). A guest types a username. A signed-in
user with a connected account sees its name as text and can only change it
through Disconnect; without one they connect a username through
`POST /api/accounts`. The plain wording for periods and failures lives in
`utils/importWording.ts`.

Starting an import calls `POST /api/games/import`. The authenticated request
uses the selected `accountId`; the guest request uses platform and username. A
response marked `adopted` is a running import the page now follows, described
with its starter's period. The response seeds the record in `activeJobStore`
(`localStorage`), and the view polls `GET /api/jobs/{id}` every two seconds
while import or engine analysis is active. Failed checks back off to ten
seconds and never stop: the page shows "Reconnecting…", then after about a
minute "Can't reach ChessProbe right now" with Try again. `401`, `403`, or
`404` clears the record and explains that a new import can be started.

A finished import shows its counts and "Fetch weaknesses" (or says no games
were found, from `gamesFound`), a failed one a sentence chosen by
`failureReason` with Retry. `useSimilarityPreparation` reads
`GET /api/similarity/preparation` for the one line shown while games are being
prepared. Analysis is still started from this page until #916 moves it.

The record survives Disconnect, hidden until its account is connected again.
Sign-out, a different user, or switching to another account removes it. See
[`AccountContextAndImport.test.tsx`](../../frontend/src/__tests__/AccountContextAndImport.test.tsx)
for guest/account selection and polling transitions and
[`ImportJobStore.test.tsx`](../../frontend/src/__tests__/ImportJobStore.test.tsx)
for the restored record.

## Long Decisions

`LongDecisionsView` is available to authenticated users with a connected
Chess.com account. Filters default to Rapid time control and Critical severity,
automatically loading matching occurrences upon connection readiness and on
dropdown changes without requiring a manual Search button or numeric threshold
input. The time-control selector chooses the games to search; the severity selector
restricts occurrences by analytical duration band (Critical, Significant, Minor).
Search calls `GET /api/positions/long-decisions` with those independent values and
the selected account UUID. A result is an individual position occurrence whose
derived decision duration falls within the selected severity band. The UI displays the
duration, board/position, move, color, opponent, date, ply, and game link.
Occurrences remain individually pageable and are not grouped. Long decision
time is not presented as move quality; the list itself runs no engine
evaluation. Each occurrence's "Practice this decision" action opens a timed
(Stopwatch) practice from its returned pre-move FEN, whose elapsed time is
compared with the historical decision time; the historical move and game link
remain context and are not used as an answer or position reconstruction.
Leaving that practice (or Line Exploration entered from it) returns to this view
with its filters, results, and `<main>` scroll offset intact; starting another
practice always begins with Line Exploration reset.

The view distinguishes session/account loading, account-loading errors,
unconnected accounts, search loading, empty results, request errors, and
pagination errors. Search and pagination retries are explicit. A newer search
suppresses stale responses; results are only shown for the account used by the
current query.

Representative tests:
[`LongDecisionsApi.test.ts`](../../frontend/src/__tests__/LongDecisionsApi.test.ts)
and
[`LongDecisionsView.test.tsx`](../../frontend/src/__tests__/LongDecisionsView.test.tsx).

## Weaknesses Library and position progress

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
  context["Resolved accountId<br/>or guest username"] --> weaknesses["GET /api/positions/weaknesses<br/>(shared account data)"]
  weaknesses --> list["WeaknessesList<br/>(20 rows/page)"]
  list -->|"Practice Position"| localPuzzle["Local puzzle conversion"]
  localPuzzle --> practice["Existing / practice tab"]
  list -->|"View Progress"| selected["Selected position<br/>+ color"]
  selected -->|"authenticated"| progress["GET /api/positions/<br/>{positionId}/progress<br/>(personal history)"]
  selected -->|"guest"| signIn["Sign-in prompt"]
  progress --> view["PositionProgressView"]
```

After session bootstrap, `Home` passes the connected account UUID for an
authenticated user or the selected username for a guest to `WeaknessesList`.
The list calls `GET /api/positions/weaknesses` with color and mistake filters,
loading the first 20 rows and fetching further pages from its scroll sentinel.
Changing selector or filters invalidates in-flight requests; stale completions
cannot replace the current result.

The list distinguishes loading, no account/selector, request failure, and an
empty successful result. Initial failure offers Retry. Pagination failure
preserves already-rendered rows and requires explicit Retry instead of
auto-retrying. Cards render the returned weakness evidence, authoritative player color context (`Playing as White` / `Playing as Black`), board orientation matched to the player's perspective, FEN active turn indicators, truthful ECO opening links without manufactured URL slug names, and optional actual game results; clicking **Practice Position** converts the row to the local puzzle shape and selects it on the existing `/` practice tab without another read request.

The header's **Progress** tab (`#progress`, `ProgressView`) is shown to
everyone. It requests nothing without a signed-in user and a connected account.
For one it reads `GET /api/progress/weaknesses` and every page of
`GET /api/progress/positions`, and shows the server's order, rank and trend.
Weakness rates (evaluated occurrences, whole percents) and exact-position rates
(one decimal) are separate sections and are never compared. A weakness row opens
`GET /api/progress/weaknesses/{clusterId}`. An
exact-position row opens the per-position view at the lower bound of the row's
headline band. Both use `ProgressReportView` and `ProgressChart`.

**View Progress** selects a position and color in `Home`; it does not add a
route. `PositionProgressView` calls
`GET /api/positions/{positionId}/progress?playerColor={WHITE|BLACK}&minEvalLoss={threshold}`
only for an authenticated session. The threshold is captured from the selected
Weaknesses result and remains fixed for that Progress report. Guests see a
sign-in link; a loading or failed session check does not request private
progress. The view renders the server's assessment, historical baseline, and
the latest measured interval beside it. The assessment compares both mistake
and win rates with the baseline. The mistake rate is labelled Inaccuracy rate or
Blunder rate when the threshold is that band's lower bound. The latest summary uses the last chronological
non-empty observation and shows its mistake rate, win rate, attempts, latest
included-game date, and open/closed status. It supplements the chart without
removing any measured observations. The chart starts with the historical
baseline when one exists, followed by every measured interval in response
order; the baseline is shown exactly once. Without a historical baseline, the
first measured interval remains the first chart point and supplies the
displayed baseline summary. This chart projection does not alter the
backend-provided relative changes or assessment. Chart labels identify the
baseline or interval number, attempt count, and date, without open/closed
wording in labels or tooltips. The measured open state is conveyed by the
summary rather than a duplicate banner. While this view is selected, the app
shell fills the dynamic viewport and its shrinkable main area owns vertical
scrolling. No baseline and no measured intervals have distinct empty states;
request failure offers Retry, and a changed position/color or unmount makes an
older response inert.

Representative tests:
[`WeaknessLoadStates.test.tsx`](../../frontend/src/__tests__/WeaknessLoadStates.test.tsx),
[`WeaknessesApiContract.test.ts`](../../frontend/src/__tests__/WeaknessesApiContract.test.ts),
[`WeaknessProgressNavigation.test.tsx`](../../frontend/src/__tests__/WeaknessProgressNavigation.test.tsx),
and [`PositionProgressView.test.tsx`](../../frontend/src/__tests__/PositionProgressView.test.tsx).

## Practice puzzles and exploration

### Exploring a supplied position

The shared `Header` action **Explore a position** is available from every home
tab and is separate from the three-tab navigation. It opens a FEN/PGN form.
FEN input is validated before handoff. PGN input is parsed as one main line;
the user chooses the initial position or any ply. The selected position carries
its SAN history and PGN starting FEN into the board, including for PGNs that
start from a custom setup. Multiple games and variations are rejected rather
than silently choosing a different line.

`Home` uses context-aware position records with `source: 'puzzle' | 'weakness' | 'long-decision' | 'similar' | 'supplied'` to enter the shared Practice Puzzles and Line Exploration board shell without parallel workspace components. During non-puzzle exploration sessions, the feedback panel renders context-tailored headers and metadata:
- **Weakness Library (`weakness`):** Target Opening Weakness title, mistake rate, times reached, and attempt counters.
- **Decision Timing (`long-decision`):** Time control badge, played move, duration, critical/significant severity pill, and continuation preview card (orientation, played move, duration, baseline evaluation, with `Continue Exploration →` and `Exit` actions).
- **Similar Positions (`similar`):** Similarity score percentage and match rank badge with orientation.
- **Supplied Position (`supplied`):** Supplied Position badge, side-to-move orientation, and baseline evaluation.

Truthful statistics gating (`isWeaknessBacked`) guarantees that historical mistake rate and times reached badges are rendered exclusively when backed by actual account evidence (`weakness` or `puzzle`). They are omitted for Decision Timing occurrences, Similar Positions results, and supplied positions (preventing synthetic `0.0%` rates or `0 games`).

Return navigation captures any originating `TabType` (`weaknesses`, `long-decisions`, `similar-positions`, `import`, or `puzzles`). When exiting practice or exploration, the user is restored to the exact originating tab with search queries, filters, scroll positions, and selected occurrences preserved without redundant API refetches. If no return snapshot is active, exit safely transitions to the idle Practice Puzzles view.

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "diagramPadding": 120}}}%%
flowchart TB
  load["GET /api/puzzles"] --> board["ChessBoardArea"]
  board -->|"first puzzle move"| local["Local validation<br/>+ feedback"]
  board -->|"authenticated solved/failed result"| events["POST /api/puzzles/events<br/>(user/account history)"]
  timer["Local stopwatch/<br/>countdown"] --> attempt["POST /api/puzzles/<br/>attempt"]
  account["Authenticated<br/>accountId"] --> events
  account --> attempt
  guest["Guest"] -->|"no accountId"| attempt
```

Once filters and session state are ready, `Home` loads the first ten puzzles
with `GET /api/puzzles`, using the connected account UUID or guest username.
Filter changes start a new request generation. The selected puzzle ID and
filters are browser preferences; puzzle pages are fetched from the API. Near
the end of the current list, a next-page prefetch appends only unseen puzzle
IDs. A stale response cannot change the current board or loading state.

The practice view shows loading, retryable load failure, or an empty result
separately. `ChessBoardArea` validates the initial practice move locally from
the returned FEN, target move, acceptable moves, and historical moves; the
first submitted move does not require remote evaluation. `Home` derives feedback and
evaluation display from that response data. Undo, redo, reset, sound, and
blindfold board state are frontend interactions.

Blindfold training continues from the puzzle being studied.
`PuzzleFeedbackPanel` offers "Train Blindfold" next to the exploration
actions on the solved, wrong-move, and historical-mistake cards, and in the
Line Exploration header. A fresh puzzle shows no entry. Entry is disabled while
a move evaluation or ChessProbe continuation is pending. The session
(`useBlindfoldSession`) starts from the current board FEN, and the side to move
plays first. ChessProbe replies come from `GET /api/puzzles/continuation` in
`ENGINE` mode. The puzzle layout stays in place: `ChessBoardArea` stays mounted
but hidden, and `BlindfoldBoardWrapper` occupies the same board column. It uses
the shared presentation from `boardPresentation.ts` and the puzzle board's
orientation. `NotationExchangeUI` replaces the feedback panel until Exit, which
restores the previous puzzle and exploration state.

For authenticated users with a resolved selected account, `usePuzzleAttemptCount`
records `SOLVED` and `FAILED` initial answers through `POST /api/puzzles/events`.
Each answer carries its original account/position/color, canonical SAN, and a
fresh submission UUID independent of timing IDs. `PuzzleFeedbackPanel` displays
"Failed" and "Solved" counts before and after answers, separately from source-game statistics.
The hook reads the authoritative `{ solvedCount, failedCount }` pair through
`GET /api/puzzles/{positionId}/attempt-count`; it never fabricates zero on failure.
Activating a puzzle, timers, hints, reset/undo/redo alone, and continuation moves
do not create an answer. A new initial answer after reset/undo does.

Identified writes return a `202` receipt; manual retries reuse the immutable
payload and UUID. Network/5xx failures show uncertainty and offer retry; terminal
4xx rejection does not. Multiple pending answers remain separate across puzzle
and account navigation, hidden outside their original context, and are cleared
on logout/user change. They are not persisted across browser reload. Read
generations suppress stale responses; replacement-account puzzle loads gate
initial answers until provenance matches. Guests and unresolved identities omit
the personal counts without changing guest practice. See
[`PuzzleAttemptCountFlow.test.tsx`](../../frontend/src/__tests__/PuzzleAttemptCountFlow.test.tsx)
and [`PuzzleAttemptCount.test.tsx`](../../frontend/src/__tests__/PuzzleAttemptCount.test.tsx).
The endpoint is described in
[`API_CONTRACT.md`](../../API_CONTRACT.md), with implementation in the
[controller route](../../backend/src/main/kotlin/com/chessprobe/controller/PuzzleEventController.kt)
and [request DTO](../../backend/src/main/kotlin/com/chessprobe/dto/PuzzleEventRequest.kt).

Timed practice uses local stopwatch/countdown state and submits
`POST /api/puzzles/attempt` with attempt/puzzle IDs, mode, elapsed time,
outcome, optional allowed time, and optional account ID. The backend responds
with a receipt; the page does not render the receipt, only a separate failure
notice when the request fails. Authenticated attempts include the selected
account ID; guest attempts omit it. This route is documented in
[`API_CONTRACT.md`](../../API_CONTRACT.md); its
[route](../../backend/src/main/kotlin/com/chessprobe/controller/PuzzleController.kt)
and [request/response DTO](../../backend/src/main/kotlin/com/chessprobe/dto/TrainingAttemptRequest.kt)
define the boundary.

`StopwatchTimer` and `CountdownTimer` generate UUIDs with
`crypto.randomUUID()` (HTTPS or localhost). The production API client sends the
current attempt ID unchanged, matching the backend's UUID request field.
The routed UI shows its generic timing-submission error on a rejected request;
it does not use the response ID for correlation.

Timed Training uses the existing sound service: `move.wav` plays once when
Stopwatch or Countdown starts, and `completion.wav` plays once at Countdown
expiry. Enabling/switching mode, activating a new puzzle, or changing Countdown
duration starts an attempt. Canceled pending starts are silent; routine ticks,
rerenders, and repeated expiry observations do not replay cues. The existing
persisted global mute preference applies at each transition; unmuting does not
replay suppressed cues. Browser playback failure does not interrupt timing or
telemetry. Audio supplements the unchanged timer badge and "Time's up" text.
[`TimerSoundIntegration.test.tsx`](../../frontend/src/__tests__/TimerSoundIntegration.test.tsx)
exercises these transitions through the production page and real sound service.

Line exploration has three frontend modes:

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
  explore["Exploration position"] -->|"ChessProbe or Challenge"| continuation["GET /api/puzzles/<br/>continuation"]
  continuation --> candidates["Candidate list<br/>+ provider"]
  candidates --> board["Local candidate selection<br/>and board update"]
  explore -->|"exploration move<br/>(all modes)"| evaluate["GET /api/puzzles/<br/>evaluate-move"]
  evaluate --> outcome["Acceptable move, feedback,<br/>or evaluation error"]
  bothSides["Both Sides"] -->|"no automatic<br/>continuation"| explore
```

- **ChessProbe** is the mode exploration starts in when the entry point names
  none (e.g. "Continue Exploration" / "Explore this decision"). It requests
  candidates from `GET /api/puzzles/continuation` only when the opponent is to
  move, on entry and after each user move; the frontend selects a candidate and
  applies the move to its board state. User exploration moves are evaluated
  through `GET /api/puzzles/evaluate-move`. A reply that lands after a switch to
  another mode is discarded.
- **Both Sides** keeps both players' moves local and does not request an
  automatic continuation, but evaluates moves through the same evaluation
  endpoint.
- **Challenge** requests engine candidates from the same continuation endpoint
  and evaluates submitted legal moves through `GET /api/puzzles/evaluate-move`.

The page selects from the returned candidates. The continuation service
caches responses, and
`usePuzzleContinuation` ignores a completion for an older FEN. Successful move
evaluations are cached by FEN and move; `ChessBoardArea` ignores a completion
after the board has moved or reset.
If its evaluation returns no result, it reverts the move and shows an
evaluation-failed message. In user move evaluation across all exploration modes,
the best move is classified by `moveSan === res.bestMove` independently from centipawn loss,
and acceptable alternative moves display calculated pawn loss while naming the engine's best move.
When user-supplied positions are explored, initial moves evaluate dynamically against Stockfish:
acceptable moves set `targetMove` and acceptable candidates on the active puzzle, while inaccurate moves
(loss > 0.80 pawns) or errors roll back the board. During active Line Exploration, the root dynamic feedback
card is unmounted so continuation feedback does not compete with puzzle-level feedback.
Challenge move legality and branch visualization are
local; evaluation is server-backed. Challenge candidate submission reports a
failed per-move evaluation when no result is returned. In the separate
calculation-input branch, a null result currently falls through to the
"Not strong enough (loses 0.00)" message rather than a distinct request-failure
message.

All training attempts use `services/api.ts` for the active
`POST /api/puzzles/attempt` flow. The home
route does not fetch historical games from ChessProbe; weakness cards use
returned game URLs for external links.

Representative tests:
[`SessionBootstrap.test.tsx`](../../frontend/src/__tests__/SessionBootstrap.test.tsx),
[`PuzzleLoadErrorStates.test.tsx`](../../frontend/src/__tests__/PuzzleLoadErrorStates.test.tsx),
[`PuzzlePrefetchStates.test.tsx`](../../frontend/src/__tests__/PuzzlePrefetchStates.test.tsx),
[`ContinuationFrontend.test.ts`](../../frontend/src/__tests__/ContinuationFrontend.test.ts),
[`ContinuationIntegration.test.tsx`](../../frontend/src/__tests__/ContinuationIntegration.test.tsx),
[`ExplorationEvaluation.test.tsx`](../../frontend/src/__tests__/ExplorationEvaluation.test.tsx),
[`PuzzlesApiContract.test.ts`](../../frontend/src/__tests__/PuzzlesApiContract.test.ts),
and [`TimedTraining.test.tsx`](../../frontend/src/__tests__/TimedTraining.test.tsx).
