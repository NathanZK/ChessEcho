# Frontend architecture

ChessProbe's frontend is a Next.js client application. `/` owns 8 views, named
in the header as `utils/tabNames.ts` spells them. Five are primary tabs: Weakness
Library, Practice Puzzles, My Games, Import Games and Progress. The "Explore /
Tools" menu holds Explore a position…, Exact-Position Analysis, Decision Timing
and Similar Positions; below 1280 px wide one navigation menu holds them all.
`/login` and `/register` are separate routes. The views switch inside the home
route via active tab state, URL hash, and browser store recovery.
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
[weaknesses and progress](#exact-position-analysis-and-position-progress),
[the Weakness Library](#weakness-library), [account analysis](#account-analysis),
[My Games](#my-games), and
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
| `/` — shared shell | `app/page.tsx` composes `Header`, `PracticePuzzlesView`, `WeaknessesList` (`WeaknessLibraryView` in library mode, `ExactPositionView` in analysis mode), `LongDecisionsView`, `SimilarPositionsView`, `GameAnalysisView`, `ProgressView` and `ImportGamesView`, and holds the one `useAccountAnalysis`. `Header` changes the selected tab and owns `ExplorePositionModal`. The tab is reflected in the URL hash and browser storage. | A single page switches among the 8 views; opening a tab does not navigate to another route. Each page opens with the shared `SectionHeader` (title and one-line description). |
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
| Puzzle ID and weakness | Restore the practised queue item after a reload. | The puzzle response and current in-memory interaction determine the rendered board; persisted values do not grant access. |
| Session user marker | Detect a changed authenticated owner and clear account-scoped browser context. | The user ID from `GET /api/me`; the marker itself is not authentication. |
| Guest analysis and discovery tokens (`sessionStorage`) | Let a guest follow the analysis or cluster build it started. | The server checks the token on each read. |

When bootstrap identifies a different authenticated user, or returns
unauthenticated after a previous authenticated identity, selected account,
active job, username, and in-memory puzzle data are cleared. Request generations
are invalidated so late responses cannot restore prior private state. The saved
puzzle ID remains only a preference; puzzle data must still be fetched. Explicit
sign-out clears the same live state immediately. A never-authenticated guest
retains guest context. Bootstrap runs on page entry; the frontend does not
globally revalidate the session after that. A sign-out in another tab reaches
this one as a `LOGOUT` broadcast; another tab's change of the stored account
(a Disconnect, a reconnect or a failed read there) makes this tab read
`GET /api/accounts` again (`useAccountSession`). Expiry or `401` responses are handled by the active flow:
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
  job -->|"GET /api/jobs/{id}<br/>· every 2s"| status["Import status"]
  status -->|"transient error"| job
  status -->|"401 / 403 / 404"| unavailable["Clear job + explain"]
  status -->|"import completes"| refresh["Refresh weaknesses"]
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
while the import is queued or running. Failed checks back off to ten
seconds and never stop: the page shows "Reconnecting…", then after about a
minute "Can't reach ChessProbe right now" with Try again. `401`, `403`, or
`404` clears the record and explains that a new import can be started.

A finished import shows its counts and "Fetch weaknesses", which opens the
Weakness Library (or says no games were found, from `gamesFound`), a failed one
a sentence chosen by `failureReason` with Retry. `useSimilarityPreparation`
reads `GET /api/similarity/preparation` for the one line shown while games are
being prepared; a partly failed preparation shows the shared
`PREPARATION_PARTLY_FAILED` sentence, as the Library and Similar Positions do.
An import runs no engine analysis; see [Account analysis](#account-analysis).

The record survives Disconnect, hidden until its account is connected again.
Sign-out, a different user, or switching to another account removes it. See
[`AccountContextAndImport.test.tsx`](../../frontend/src/__tests__/AccountContextAndImport.test.tsx)
for guest/account selection and polling transitions and
[`ImportJobStore.test.tsx`](../../frontend/src/__tests__/ImportJobStore.test.tsx)
for the restored record.

## Long Decisions

`LongDecisionsView` (the header's Decision Timing) is available to authenticated users with a connected
Chess.com account; signed out, it offers Sign in and sends no request. Speed
chips (All, Bullet, Blitz, Rapid, Classical; All on open) and a minimum severity
("Significant and above" on open) call `GET /api/positions/long-decisions` with
`minSeverity`, an optional `timeControl` and the connected account UUID. A line
under the filters gives each speed's cut-offs from `utils/severityNames.ts`.
Decisions are shown in the server's order as shared `BoardCard`s with the clock
time, band, opponent, date, "View game", "Find similar positions" and
"Practice this decision". Long decision time is not presented as move quality.
"Practice this decision" opens practice from the returned pre-move FEN; the
historical move is not used as an answer. Returning from
practice or Similar Positions keeps the filters, rows and `<main>` scroll
offset, because the view stays mounted (`useKeptList`).

Loading, failure with Retry, empty with "Clear filters", paging and the account
states come from `BoardCardGrid`. `usePagedList` drops pages of an older query.

Representative tests:
[`LongDecisionsApi.test.ts`](../../frontend/src/__tests__/LongDecisionsApi.test.ts)
and
[`LongDecisionsView.test.tsx`](../../frontend/src/__tests__/LongDecisionsView.test.tsx).

## Position input, Explore a position and Similar Positions

`components/PositionInput.tsx` (with `usePositionInput`) is the only FEN and PGN
input: sample chips, preview board and editor, side to move and the plain
messages of `utils/positionImport.ts`. `ExplorePositionModal` and
`SimilarPositionsView` both use it.

The position travels in the link: `#puzzles?fen=…&from=<tab>` for an explored
position and `#similar-positions?fen=…[&excludeGameId=…]` for a search, so a
reload restores it once the account has settled. A restored exploration's way
back opens the page, since history may hold nothing before it. Both links are
written with `history.replaceState` carrying only the entry's own mark
(`practiceKey`, `similarLink`): given Next's state, Next would not record the
address and would write the old one back. Sign-out strips them. A search from a
practice position taken from a game leaves that game out (`sourceGameId`).

`useSimilarSearch` keeps the newest answer only. A change of account clears the
results, the typed position and the link. `SimilarResults` says what happened:
engine unavailable, matches unchecked, games still being prepared
(`useSimilarityPreparation`, Dynamic only), failed or nothing found. Results are
shared `BoardCard`s, with `OccurrenceList` for "Show all n times".

## Exact-Position Analysis and position progress

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
  context["Resolved accountId<br/>or guest username"] --> weaknesses["GET /api/positions/weaknesses<br/>(color, phase, speed, thresholds)"]
  weaknesses --> list["ExactPositionView<br/>(BoardCard grid, 20 per page)"]
  list -->|"Practice"| practice["Existing / practice tab"]
  list -->|"Show all n times / View Games"| occurrences["GET /api/positions/<br/>{positionId}/occurrences"]
  list -->|"Find similar positions"| similar["#similar-positions?fen="]
```

After session bootstrap, `Home` passes the connected account UUID for an
authenticated user or the selected username for a guest to `WeaknessesList`,
which renders `ExactPositionView` outside Library mode. All filtering and
ordering is the server's. Pages load on scroll or with "Load more positions";
a changed query drops late pages of the old one.

Each `BoardCard` colours its board by `headlineBand` and shows the rate for the
chosen threshold, actual-game results and "Last played". "Show all n times" and
"View Games" read every occurrence page for the card's colour and filters; the
dialog lists each game once, good moves included, and the button's count is
`practicalEvidence.candidateGames`. Each listed time links to its game in My
Games ("Analyze" or "View analysis", `#game-analysis?game=…&ply=…`). The filters, rows and scroll
offset survive a practice or Similar Positions visit and are never stored.

The header's **Progress** tab (`#progress`, `ProgressView`) is shown to
everyone. It requests nothing without a signed-in user and a connected account.
For one it reads `GET /api/progress/weaknesses` and every page of
`GET /api/progress/positions`, and shows the server's order, rank and trend.
Weakness rates (evaluated occurrences, whole percents) and exact-position rates
(one decimal) are separate sections and are never compared. A weakness row opens
`GET /api/progress/weaknesses/{clusterId}`. An
exact-position row opens the per-position view at the lower bound of the row's
headline band. Both use `ProgressReportView` and `ProgressChart`. Each row also
has "Practise": a weakness row reads `GET /api/puzzles?clusterId=…` and opens
that queue as practice Progress started (`CLUSTER_SUPERSEDED` shows the
Library's "These clusters were rebuilt." and re-reads the rows); a position row
opens that position alone, marked `practised` so its answers keep the schedule
Progress is built from.

That per-position view, `PositionProgressView`, calls
`GET /api/positions/{positionId}/progress?playerColor={WHITE|BLACK}&minEvalLoss={threshold}`
only for an authenticated session. Guests see a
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
summary rather than a duplicate banner. No baseline and no measured intervals have distinct empty states;
request failure offers Retry, and a changed position/color or unmount makes an
older response inert.

Representative tests:
[`WeaknessLoadStates.test.tsx`](../../frontend/src/__tests__/WeaknessLoadStates.test.tsx),
[`WeaknessesApiContract.test.ts`](../../frontend/src/__tests__/WeaknessesApiContract.test.ts),
[`PositionOccurrencesApi.test.ts`](../../frontend/src/__tests__/PositionOccurrencesApi.test.ts),
and [`PositionProgressView.test.tsx`](../../frontend/src/__tests__/PositionProgressView.test.tsx).

## Weakness Library

`WeaknessLibraryView` (`#weaknesses`) lists the account's recurring weaknesses.
`useClusterLibrary` first follows a running build
(`GET /api/weaknesses/recurring/jobs/active`), then reads
`GET /api/weaknesses/recurring` and `.../freshness`; nothing starts a build but
"Build clusters", or "Rebuild clusters" when there are new games since the
build (`POST /api/weaknesses/recurring/discover`, polled through
`.../jobs/{id}`, "Cancel Discovery" through `.../jobs/{id}/cancel`). Each
`WeaknessClusterCard` offers "Practice" (the cluster's queue, see
[the practice queue](#the-practice-queue)) and "See variations", which opens
`ClusterVariationsModal`: every page of
`GET /api/weaknesses/recurring/{clusterId}/positions`, each variation with
"Practice position", "Find similar positions" and `OccurrenceList`. Guests are
asked to sign in to see variations. A rebuild that replaced the list shows
"These clusters were rebuilt."

## Account analysis

The engine analysis of an account's games is started on request, never by an
import. `app/page.tsx` holds the one `useAccountAnalysis`: it reads
`GET /api/analysis/status` (account UUID, or a guest's username and the token
its start returned) whenever the account changes, an import completes or the
Library or Exact-Position Analysis is opened, and every two seconds while the
analysis runs. `AnalyzeGamesControl` on those two pages says where it stands
and offers the one action: "Analyze my games", progress in positions,
"Continue" after a stop, or "Analyze new games"; its button calls
`POST /api/analysis/start` (409: "An analysis is already running for this
account."). The header's Import Games tab carries a badge (`utils/jobBadge.ts`)
while an import or the analysis runs.

## My Games

`GameAnalysisView` (`#game-analysis`) lists the account's games newest first
(`MyGamesList`, pages of `GET /api/games`), re-read while any analysis in them
waits or runs; each card offers "Analyze", "Continue analysis" or "View
analysis" and "View game". An open game is `GameAnalysisPage` on the shared
`PracticeWorkspace` (large board, panel with "Moves" and "Similar"), named in
the address as `#game-analysis?game=<id>&ply=<n>`. `useGameAnalysis` reads
`GET /api/games/{id}/analysis`, every two seconds while it waits or runs; only
a start (`POST /api/games/{id}/analyze`) runs the engine.
`GameAnalysisStatusBanner` shows the progress as a bar beside its words. Once
the analysis stops, the 10 costliest moves are searched for similar positions
in the background. A mistake or a similar position opens the shared practice
view, with "Back to My Games".

## Practice puzzles and exploration

### Exploring a supplied position

**Explore a position…**, the first item of the header's "Explore / Tools"
menu, is available from every tab; `Header` owns its `ExplorePositionModal`.
It opens a FEN/PGN form.
FEN input is validated before handoff. PGN input is parsed as one main line;
the user chooses the initial position or any ply. The selected position carries
its SAN history and PGN starting FEN into the board, including for PGNs that
start from a custom setup. Multiple games and variations are rejected rather
than silently choosing a different line.

### One practice view

Every entry (Practice Puzzles, Exact-Position Analysis, the Weakness Library,
Decision Timing, Similar Positions, Explore a position, My Games and Progress) opens the
same view with the same actions. `PracticePuzzlesView` owns the queue and which
position is open; each open position is its own `PracticeSession`, keyed anew
every time it is opened. A session that is off screen renders nothing but keeps
its state (board history, exploration, blindfold, clock), so there is no
snapshot to capture or restore.

The view never branches on where a position came from. It reads data on the
position: `positionId` when there is a stored row (otherwise the position is
identified by FEN and colour), `typedIn` (no timer, no scheduling), and the
extras to show beside the common actions (`longDecisionContext`, `gameUrls`,
`movesPlayed`, `eyebrow`, `prompt`). Recurrence statistics appear only when the
position has recurrence evidence (`isWeaknessBacked`).

Practice another page started has one way back, "Back to" plus that page's
header name (`utils/tabNames.ts`). Starting it adds one history entry, and the
button is the browser's own Back. "Find similar positions" sets the session
aside; going back to its history entry brings it back. Choosing a header tab
ends the practice. A dialog owns one history entry, so Back closes it: Explore a
position through `useDialogHistory`, the Library's variations dialog through its
own entry.

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "diagramPadding": 120}}}%%
flowchart TB
  load["GET /api/puzzles"] --> board["ChessBoardArea"]
  board -->|"answer"| attempt["POST /api/puzzles/<br/>attempt"]
  attempt -->|"then, stored position"| events["POST /api/puzzles/<br/>events"]
  attempt --> counts["GET .../attempt-count<br/>(by id or FEN)"]
  board -->|"after an acceptable move"| line["GET /api/puzzles/<br/>continuation"]
```

### The practice queue

Practice Puzzles is the one queue of the account's recurring weaknesses.
`GET /api/puzzles` (connected account UUID or guest username) is read whole, in
one page, so nothing is re-ranked between pages; `utils/puzzleQueue.ts` holds
the rules over that list. A weakness is a run of neighbouring items with one
cluster id. The label is "Puzzle i of n · <Type> weakness <rank> ·
<criticality>", with the item's tags under it.

- Next and Prev Puzzle never wrap. Next on a weakness's last puzzle continues
  into the next weakness; past the last one is the finish screen. Prev / Next
  Weakness jump to a weakness's first puzzle.
- A miss appends the puzzle at the end of its weakness unless a copy already
  waits there. A late verdict finds its item by identity, so it cannot change a
  queue that has since been replaced.
- The filters (type, tag, speed, side, minimum mistakes) are page state sent as
  query parameters. They survive tab switches and reset on reload, on an account
  change and when the Library opens a weakness.
- With nothing to practise the page says why: no filter match, no games
  (`GET /api/games`, or a guest username the backend has no account for), or no
  weaknesses. Showing the tab again in the last two
  states reads the queue again.
- `GET /api/weaknesses/recurring/freshness` is read with the queue and after
  every move; a new build time restarts the queue and says so.
- An account's first queue opens the saved item, or the same puzzle under
  another weakness, or the top. Any other new queue starts at the top.

"Practice" on a Library card, or "Practice position" on a variation, reads the
queue of that `clusterId` and opens it as practice another page started: no
filters, no weakness buttons, no wrap, and "Done" on its last puzzle leaves the
same way as "Back to Weakness Library". An answer that arrives after the user
left the Library or its dialog is dropped.

A stale response cannot change the current board or loading state. The view
shows loading, retryable load failure and an empty result separately.

One rule judges every move (`handleMoveAttempt`): at the starting position the
stored data judges only the moves it knows (the target, an acceptable move, or
one of the user's recorded mistakes in `movesPlayed`); every other move, later moves of a
forcing line, and positions with no target are judged by
`GET /api/puzzles/evaluate-move`, which answers from stored analysis before
running Stockfish. After each acceptable move the continuation
for the new position is read: while the line still forces the user to move, only
the reply is played and a counter shows the moves left. An evaluation with no
score for the move (`evalCp` null, a forced mate on the board) is shown as
unscored and not recorded. Once
solved the board is locked until Line Exploration or blindfold.

Blindfold ("Train Blindfold" / "Reveal board") empties the board of pieces and
nothing else. `NotationExchangeUI` is a card beside the panel; its moves and
ChessProbe's replies (`useBlindfoldSession`) are written into the board's
history, which Previous / Next Move step through.

### Attempts and counts

`usePuzzleAttemptCount` sends every answer (a solve, a miss, a countdown
expiry) as one `POST /api/puzzles/attempt` with a fresh attempt UUID, whether it
was solved, and the timer mode and elapsed time. A miss stays a miss until the
position is opened again: a solve after a wrong move, after Hint or after
"Time's up" is not solved. A move after "Time's up", and a correct retry after a
miss, are sent as `CANCELLED`, so Failed does not rise again; scheduling is told
`FAILED`, never `SOLVED`. For a stored, weakness-backed position the scheduling
event (`POST /api/puzzles/events`) follows. A retry resends only what was not
stored; network and 5xx failures are retryable, 4xx are not. "Failed", "Solved" and the
best time come from the recorded attempts: read once when the position opens,
advanced by each stored attempt, then re-read and merged so nothing is counted
twice. Guests and signed-in users with no connected account record nothing
(typed-in positions need no account).

### Timed training

The stopwatch is on by default except for a typed-in position; Countdown allows
15 to 120 seconds. `usePracticeTimer` pauses the clock while a move is
evaluated or a reply loads, while the browser tab is hidden and while the
position is off screen, and stops it at the solve. The panel shows "Solved in …"
and, once solved more than once, the best time. `move.wav` plays when a clock
starts and `completion.wav` at Countdown expiry, subject to the global mute.

### Line exploration

Line exploration has three modes:

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%
flowchart TB
  explore["Exploration position"] -->|"ChessProbe or Challenge"| continuation["GET /api/puzzles/<br/>continuation"]
  continuation --> candidates["Candidate list<br/>(moves in SAN)"]
  candidates --> board["Local candidate selection<br/>and board update"]
  explore -->|"user moves"| evaluate["GET /api/puzzles/<br/>evaluate-move"]
  evaluate --> outcome["Best, or good with<br/>pawn loss"]
```

- **vs ChessProbe** is the mode exploration starts in. ChessProbe replies when
  the opponent is to move (after "Explore this decision" the reply is played a
  moment later, so the move explored is seen first); alternatives can be picked,
  and only that move is played. A failed reply offers Retry. Previous / Next Move step over the reply
  together with the user's move.
- **Play Both Sides** requests no reply. The opponent's side must still find a
  strong move.
- **Challenge Mode** asks for up to three strong candidates, one box each, and
  evaluates them; moves stepped on the board are not judged.

Every legal move on the user's own side is played and shows its loss. The
engine's coordinate moves are converted to SAN in `fetchPuzzleContinuation`.
`usePuzzleContinuation` and `useForcingLine` ignore answers for an older FEN.

Representative tests:
[`SessionBootstrap.test.tsx`](../../frontend/src/__tests__/SessionBootstrap.test.tsx),
[`PuzzleLoadErrorStates.test.tsx`](../../frontend/src/__tests__/PuzzleLoadErrorStates.test.tsx),
[`PracticeQueue.test.tsx`](../../frontend/src/__tests__/PracticeQueue.test.tsx),
[`puzzleQueue.test.ts`](../../frontend/src/__tests__/puzzleQueue.test.ts),
[`ContinuationFrontend.test.ts`](../../frontend/src/__tests__/ContinuationFrontend.test.ts),
[`ContinuationIntegration.test.tsx`](../../frontend/src/__tests__/ContinuationIntegration.test.tsx),
[`ExplorationEvaluation.test.tsx`](../../frontend/src/__tests__/ExplorationEvaluation.test.tsx),
[`PuzzlesApiContract.test.ts`](../../frontend/src/__tests__/PuzzlesApiContract.test.ts),
and [`TimedTraining.test.tsx`](../../frontend/src/__tests__/TimedTraining.test.tsx).
