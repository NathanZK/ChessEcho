# ChessProbe API Contract

This document outlines the API contract for all REST endpoints available in ChessProbe.

---

## 1. Connected Chess.com Accounts

Chess.com identity and imported data are shared. Multiple users may connect the
same account, while each user may have at most one active connection. A user
must disconnect before connecting a different account. `userId`, a username,
an account UUID stored in the browser, and a job UUID are never bearer
credentials.

### `GET /api/accounts`

Requires a live `CHESSPROBE_SESSION` and returns the caller's zero-or-one active
connections:

```json
[
  {"id": "account-uuid", "platform": "CHESS_COM", "username": "Hikaru"}
]
```

### `POST /api/accounts`

Requires the session and a matching `X-XSRF-TOKEN`/`XSRF-TOKEN` pair. Platform
and username are trimmed before validation; account identity is unique by
case-insensitive `(platform, username)`.

```json
{"platform": "chess_com", "username": " Hikaru "}
```

`201 Created` creates the shared account and first connection; `200 OK` links
an existing account or repeats the caller's existing connection. A second,
different connection returns `409 ACCOUNT_CONNECTION_LIMIT_REACHED`; disconnect
the current account before connecting another. `401 UNAUTHENTICATED` means no
live session; `403 CSRF_FAILED` means the double-submit pair is missing or
mismatched.

A name with no shared account yet is first confirmed with Chess.com. `404
PLAYER_NOT_FOUND` means Chess.com has no such player; `503
CHESS_COM_UNAVAILABLE` means Chess.com could not be reached, or still answered
429 or 5xx after the client's retries. Neither creates an account or a
connection. A name that already has a shared account (matched case-insensitively;
the stored spelling is kept) needs no lookup.

### `DELETE /api/accounts/{accountId}/connection`

Requires a live session and a matching CSRF token. Returns `204 No Content` and
removes only the caller's connection; shared imported data and the user's
training history remain stored and become available again after reconnection.
If the caller has no matching connection, the endpoint returns `404
ACCOUNT_NOT_FOUND`.

---

## 2. Start Import Job
Initiates an asynchronous game import job from Chess.com.

- **Endpoint:** `POST /api/games/import`
- **Content-Type:** `application/json`

### Request Body
```json
{
  "accountId": "UUID (authenticated form)",
  "platform": "CHESS_COM (optional snapshot in authenticated form)",
  "username": "string (optional snapshot in authenticated form)",
  "timeControls": ["RAPID", "BLITZ", "BULLET", "CLASSICAL"],
  "playerColor": "WHITE | BLACK | BOTH (required)",
  "fromDate": "YYYY-MM (optional)",
  "toDate": "YYYY-MM (optional)"
}
```

There are two mutually exclusive selector forms:

* **Authenticated:** `accountId` is the sole selector. Optional `platform` and
  `username` values are metadata snapshots and must match the selected account
  when supplied.
* **Guest:** omit `accountId` (or send JSON `null`) and supply both `platform`
  and `username`. The server creates or reuses the shared account, regardless
  of whether any user has connected it.

A valid session plus a guest-shaped body never falls back to the guest
username selector: it returns `400 ACCOUNT_SELECTION_REQUIRED`. A selected account with
an inconsistent snapshot returns `400 ACCOUNT_SELECTION_MISMATCH`. Both forms
require CSRF, including a guest request with no session cookie.

Authenticated import creation requires that the caller currently connects the
selected account. It requires an explicit `accountId`, even when the caller has
only one connection. Missing selection returns `400 ACCOUNT_SELECTION_REQUIRED`;
an unknown ID returns `404 ACCOUNT_NOT_FOUND`; a known but unconnected ID
returns `403 FORBIDDEN`. The created job records its initiating user
independently of later disconnect or reconnect operations.

### Curl Example
```bash
curl -X POST http://localhost:8080/api/games/import \
  -H "Content-Type: application/json" \
  -d '{
    "username": "magnuscarlsen",
    "platform": "CHESS_COM",
    "timeControls": ["RAPID"],
    "playerColor": "WHITE"
  }'
```

### Responses
#### `202 Accepted`
Job queued, or an already active job adopted.
```json
{
  "jobId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "status": "QUEUED",
  "adopted": false
}
```

If the account already has an active job (`QUEUED`, or `PROCESSING` with a live
lease), no new job is created: the response is that job, with the `fromDate`,
`toDate`, `timeControls` and `playerColor` of whoever started it (not this
request's), and `adopted: true`. `adopted` describes the request and is not part
of `GET /api/jobs/{id}`. A `PROCESSING` job whose lease expired is marked
`FAILED` (`INTERRUPTED`) and replaced by a new job.

#### `404 Not Found` / `503 Service Unavailable`
Guest request for a name with no shared account yet: `PLAYER_NOT_FOUND` when
Chess.com has no such player, `CHESS_COM_UNAVAILABLE` when Chess.com cannot be
reached or still answers 429 or 5xx after retries. Nothing is created.

#### `400 Bad Request`
Validation failed (e.g. invalid time controls, missing fields).
```json
{
  "error": "VALIDATION_ERROR",
  "details": [
    "username: username must not be blank",
    "playerColor: playerColor must be one of: white, black, both"
  ]
}
```

#### Account-selection and authorization errors

Authenticated requests without `accountId` return `400 ACCOUNT_SELECTION_REQUIRED`.
Unknown account IDs return `404 ACCOUNT_NOT_FOUND`; known accounts not currently
connected to the caller return `403 FORBIDDEN`.

---

## 3. Poll Job Status
Fetches the status and metrics of a running or completed import job.

- **Endpoint:** `GET /api/jobs/{id}`

### Path Parameters
- `id` (UUID, required): The job ID returned when creating the import job.

### Curl Example
```bash
curl http://localhost:8080/api/jobs/3fa85f64-5717-4562-b3fc-2c963f66afa6
```

### Responses
#### `200 OK`
```json
{
  "jobId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "status": "QUEUED | PROCESSING | COMPLETED | FAILED",
  "gamesImported": 120,
  "gamesSkipped": 5,
  "gamesProcessed": 150,
  "gamesFound": 125,
  "errorMessage": null,
  "failureReason": "CHESS_COM_UNREACHABLE | CHESS_COM_BUSY | PLAYER_NOT_FOUND | INTERRUPTED | INTERNAL (only when FAILED)",
  "analysisStatus": "NOT_STARTED | ANALYZING | COMPLETED | FAILED",
  "accountId": "account-uuid",
  "configurationState": "READY"
}
```

The response also includes the persisted platform, username, date bounds,
canonical sorted time controls, and player color when the job is resolved.
`READY` jobs are immutable commands. `UNRESOLVED` or malformed jobs fail closed.
Any guest can poll any job by id (an unguessable UUID; the response holds only
counts, dates and a public username). An authenticated caller can poll a job they
started, or any job of an account they are connected to (including a guest's);
otherwise `403 FORBIDDEN`. Starting analysis (section 3a) keeps the stricter
rule: guests only for guest jobs, users only for their own jobs.
There is at most one `QUEUED`/`PROCESSING` job per account.

`gamesFound` is the number of games Chess.com returned for the chosen time
controls and period, whether newly imported or already stored; `0` means there
was nothing in the period. `errorMessage` is always `null`: a failed job carries
`failureReason` instead, never exception text.

`status` tracks game ingestion only; import never runs Stockfish.
Progress counters are updated after each archive. `gamesProcessed` counts every game examined,
including imported, skipped, and games excluded by import criteria. `analysisStatus` stays `NOT_STARTED`
after import and tracks the independent analysis lifecycle once analysis is started with
`POST /api/analysis/trigger` (section 3a); an analysis failure does not change a completed import status.

#### `404 Not Found`
```json
{
  "error": "NOT_FOUND",
  "details": [
    "Job not found: 3fa85f64-5717-4562-b3fc-2c963f66afa6"
  ]
}
```

---

## 3a. Trigger Engine Analysis

Starts Stockfish analysis for the positions of a completed import job's account. Runs asynchronously;
poll `GET /api/jobs/{id}` until `analysisStatus` is `COMPLETED` or `FAILED`. Allowed when the import
`status` is `COMPLETED` and analysis is `NOT_STARTED`, `COMPLETED` or `FAILED` (re-run / retry).

- **Endpoint:** `POST /api/analysis/trigger`
- **Body:** `{ "jobId": "3fa85f64-5717-4562-b3fc-2c963f66afa6" }`

### Responses
#### `202 Accepted`
```json
{ "jobId": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "status": "COMPLETED", "analysisStatus": "ANALYZING" }
```
#### `409 Conflict`
`{"error": "ANALYSIS_NOT_TRIGGERABLE", ...}` when the import has not completed or analysis is already
running (a run still ANALYZING 30 minutes after it was triggered is treated as abandoned and may be re-triggered).
#### `400` / `401` / `403` / `404`
Missing `jobId`; or the same ownership and lookup rules as `GET /api/jobs/{id}`.

---

## 3b. Account Analysis

Starts and reports engine analysis of an account's eligible unanalysed positions, without an import job id. A position
is eligible when some account reached it with one colour at least `chess.analysis.min-occurrences` times (default 5).
Import never starts it. An account runs one engine job at a time (account or game analysis); a second one waits. Jobs
live in memory, so a restart leaves an unfinished one `STOPPED`.

**Account selection** is that of section 15: signed-in callers send an `accountId` they are connected to, guests a
`username` (and optionally `platform`).

### Guest access token
A guest's start returns `accessToken`, sent back in the `X-Analysis-Token` header. An account has one token at a time.
A start with it joins the account's jobs and returns it again; a start without it replaces it, or gets
`409 ANALYSIS_ALREADY_RUNNING` while a job is queued. Signed-in callers need none.

### `GET /api/analysis/status?accountId=` | `?username=`
```json
{ "state": "RUNNING", "positionsAnalysed": 120, "positionsTotal": 300 }
```
| `state` | Meaning |
|---|---|
| `NO_GAMES` | no imported game |
| `NOT_ANALYSED` | no eligible position analysed |
| `RUNNING` | a job is running or waiting |
| `STOPPED` | a job ended unfinished (engine failure or restart) |
| `PARTLY_ANALYSED` | no engine capacity came free within `chessprobe.analysis.capacity-wait-ms` (default 60000, per position) |
| `ANALYSED` | otherwise |

`positionsAnalysed` and `positionsTotal` accompany `RUNNING`, `STOPPED` and `PARTLY_ANALYSED`.
`newGamesSinceAnalysis`, in every state but `RUNNING`, counts games holding an eligible position without analysis.
Without the token, a guest gets `401` when a guest started the account's last analysis. Otherwise the guest sees the
state of the stored data only (`NO_GAMES`, `NOT_ANALYSED` or `ANALYSED`, with `newGamesSinceAnalysis`): nothing of a
signed-in user's analysis, running or finished.

### `POST /api/analysis/start`
Requires the CSRF header. Body `{"accountId": "UUID"}` or `{"username": "string"}`. `202` with `RUNNING` when it starts
or joins a job; `200` with the current state when nothing is left to analyse. Continuing a stopped analysis is the same
call: only missing positions are analysed.

---

## 4. Get Imported Games
Retrieves a paginated list of imported games for a specified player and platform.

- **Endpoint:** `GET /api/games`

### Query Parameters
- `accountId` (UUID, authenticated form): Selects an existing account for shared
  imported-game reads; the caller need not currently own the connection.
- `username` and `platform` (guest form): Select a shared account together;
  connection state does not restrict guest username reads.
- `page` (int, optional, default: 0): Zero-indexed page number.
- `size` (int, optional, default: 50): Page size limit.
- `sort` (string, optional): Sorting specification.

### Curl Example
```bash
curl "http://localhost:8080/api/games?username=magnuscarlsen&platform=CHESS_COM&page=0&size=20"
```

### Responses
#### `200 OK`
```json
{
  "content": [
    {
      "id": "game-uuid-1",
      "platformGameId": "12345678",
      "timeControl": "600",
      "playedAt": "2026-08-01T12:00:00Z",
      "result": "WIN",
      "whiteUsername": "player1",
      "blackUsername": "player2",
      "pgn": "1. e4 e5 2. Nf3 Nc3...",
      "analysisStatus": "ANALYZED",
      "movesAnalysed": null,
      "movesTotal": null,
      "mistakeCount": 2,
      "blunderCount": 1,
      "openingName": "Ruy Lopez Opening",
      "eco": "C65",
      "moveCount": 40
    }
  ],
  "pageable": {
    "pageNumber": 0,
    "pageSize": 50
  },
  "totalPages": 1,
  "totalElements": 1
}
```

- Games are ordered by `playedAt`, newest first.
- `result` is the account's own: `WIN`, `LOSS`, `DRAW`, or `null` when it cannot be determined.
- `analysisStatus` is `NOT_ANALYZED` (never requested, or nothing evaluated), `WAITING`, `IN_PROGRESS`,
  `PARTLY_ANALYZED` or `ANALYZED`. `movesAnalysed` and `movesTotal` (plies, both sides) accompany `IN_PROGRESS` and
  `PARTLY_ANALYZED`.
- `mistakeCount` (the account's moves losing 0.80 to under 1.50 pawns) and `blunderCount` (1.50 or more) accompany
  `ANALYZED` and `PARTLY_ANALYZED`, computed from the evaluations stored at the time of the request.
- `moveCount` is the game's length in plies; `openingName` is the last segment of the PGN's `ECOUrl` with hyphens as
  spaces; `eco` is its `ECO` tag. Each is `null` when unavailable.
- A guest sees `NOT_ANALYZED` with no progress or counts unless `X-Analysis-Token` holds the account's token
  (section 3b).

---

## 5. Get Position Weaknesses
Retrieves calculated chess weaknesses based on position evaluations and recurring player mistakes.

- **Endpoint:** `GET /api/positions/weaknesses`

### Query Parameters
- `accountId` (UUID, authenticated form), or normalized `platform` + `username`
  in guest mode.
- `playerColor` (PlayerColor enum, required): `WHITE`, `BLACK`, or `BOTH`.
- `minEvalLoss` (double, optional, default: `0.8`): Minimum engine evaluation loss, in pawns, required for a move to be classified as a mistake. A lower value means a stricter definition of a mistake.
- `minMistakeCount` (int, optional, default: `3`): Minimum number of mistakes required to qualify as a weakness.
- `phase` (optional): `OPENING`, `MIDDLEGAME`, or `ENDGAME`, classified per occurrence.
- `timeControl` (optional): `BULLET`, `BLITZ`, `RAPID`, or `CLASSICAL`. Daily games never match.
- `page` (int, optional, default: `0`): Zero-indexed page number.
- `size` (int, optional, default: `20`): Page size limit.

With `phase`, `timeControl`, or both, every statistic of every position (including
`movesPlayed`, `lastSeenAt`, the results, `phaseStats`, `timeControlStats` and
`priority`) covers only the occurrences matching all that are given, and the
minimum of 5 times reached, `minMistakeCount` and the order use those numbers.
An invalid value returns `400`. `practicalEvidence.cohort` still reads
`STANDARD_ALL_IMPORTED_TIME_CONTROLS` under a `timeControl` filter.

### Order and fields
- Highest `averageLoss` first, then `timesReached`, `positionId`, and
  `playerColor`. Practice history and sign-in do not change the order.
- `timesReached` counts every occurrence, including moves not yet evaluated.
- `lastSeenAt` is the newest played date, or `null` when no game is dated.
- `headlineBand` is the most severe band over the counted occurrences
  (`INACCURACY`, `MISTAKE`, `BLUNDER`), or `null` when none reaches `INACCURACY`.

### Curl Example
```bash
curl "http://localhost:8080/api/positions/weaknesses?platform=CHESS_COM&username=magnuscarlsen&playerColor=WHITE&minEvalLoss=0.8&page=0&size=20"
```

### Responses
#### `200 OK`
```json
[
  {
    "positionId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "fen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    "timesReached": 10,
    "mistakeCount": 4,
    "mistakeRate": 0.4,
    "averageLoss": 1.2,
    "timeControlStats": {
      "BLITZ": {
        "timesReached": 6,
        "mistakeCount": 2,
        "mistakeRate": 0.333,
        "averageLoss": 0.9
      },
      "RAPID": {
        "timesReached": 4,
        "mistakeCount": 2,
        "mistakeRate": 0.5,
        "averageLoss": 1.5
      }
    },
    "priority": 4.8,
    "bestMove": "Bb5",
    "acceptableMoves": [
      {
        "move": "Bc4",
        "evalLoss": 0.1
      }
    ],
    "movesPlayed": [
      {
        "move": "d3",
        "timesPlayed": 4,
        "averageLoss": 1.2
      }
    ],
    "gameUrls": [
      "https://chess.com/game/live/12345"
    ],
    "evalCp": 35
  }
]
```

### Position Occurrences

Every time the account reached one position, good moves included.

- **Endpoint:** `GET /api/positions/{positionId}/occurrences?playerColor={WHITE|BLACK}`
- **Account selection and errors:** the same as `GET /api/positions/weaknesses`.
- **Query parameters:** `playerColor` (`WHITE` or `BLACK`; `BOTH` is `400`),
  `page` (default `0`), `size` (default `50`, `1`–`100`), and optional `phase`
  and `timeControl`, which narrow the list exactly as they narrow the weakness
  statistics. Out-of-range or invalid values return `400`.
- **Order:** `playedAt` newest first; undated occurrences last; ties by
  `gameId`, then `plyNumber`.
- An unknown or never-reached `positionId` returns `200` with an empty page.
- `evalLoss` is in pawns and `null` when the move is not evaluated, with
  `severity` `UNEVALUATED`. `timeControl` is the game's stored value.
  `gameAnalysed` is true when the game's `analysisStatus` is `ANALYZED`
  (section 4). A guest without the account's `X-Analysis-Token` (section 3b) gets `false`.

```json
{
  "page": 0,
  "size": 50,
  "totalElements": 1,
  "totalPages": 1,
  "hasNext": false,
  "occurrences": [
    {
      "gameId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "platformGameId": "12345",
      "plyNumber": 9,
      "playedAt": "2025-12-20T18:00:00Z",
      "movePlayed": "d3",
      "evalLoss": 1.2,
      "severity": "MISTAKE",
      "phase": "OPENING",
      "timeControl": "blitz",
      "gameAnalysed": true
    }
  ]
}
```

### Long Decisions

Returns individual imported position occurrences where the account player
spent a long time on the move. See [13. Long Decisions](#13-long-decisions)
for the endpoint contract.

### Position Progress

Returns the authenticated user's actual-game performance for an exact position and player color, divided into a historical baseline and intervals that start at successful puzzle decisions.

- **Endpoint:** `GET /api/positions/{positionId}/progress?playerColor={WHITE|BLACK}&accountId={UUID}&minEvalLoss={value}`
- **Query parameters:** `accountId` must identify the caller's current connection. `minEvalLoss` is required, finite, and positive; A row opened from the Weaknesses list uses the threshold of the successful request that produced it; a row opened from the Progress tab uses the lower bound of its `headlineBand` (0.30, 0.80 or 1.50). The frontend snapshots it with the selection; later global filter changes do not alter the request. Missing, malformed, zero, negative, NaN, or infinite values return HTTP 400 with the existing structured `VALIDATION_ERROR` body. Invalid requests never fall back to a fixed threshold.
- **Authentication:** Requires the existing authenticated session. The service scopes occurrences and training events to that user, selected account, exact position, and color; it never falls back to another account.
- **Selection errors:** Missing `accountId` returns `400 ACCOUNT_SELECTION_REQUIRED`. Unknown or unconnected account IDs return `404 ACCOUNT_NOT_FOUND`.
- **Response fields:** `positionId` is a UUID; `playerColor` is `WHITE` or `BLACK`; `baseline` is null or an object with ISO-8601 `occurredAt`, 0–100 rates, and positive `sourceEncounterCount`.
- Each point has a UUID `checkpointId`, ISO-8601 `occurredAt`, 0–100 rates, positive `attempts`, and boolean `open`. Changes are finite numbers or null; `assessment` is a string.
- `currentIntervalState` is `NO_CHECKPOINT`, `OPEN_AWAITING_EVIDENCE`, or `MEASURED_OPEN`; `excludedUndatedEncounters` is a non-negative integer.
- Only persisted `SOLVED` puzzle scheduling events are checkpoints. `FAILED`, game-scheduling events, and timed-attempt telemetry are not checkpoints.
- The baseline includes dated encounters before the first checkpoint. Each point represents one non-empty interval beginning at a checkpoint and ending immediately before the next checkpoint; the final interval is open. A game on a checkpoint boundary belongs to the new interval.
- Rates are independently aggregated as normalized wins or mistakes divided by dated source encounters, multiplied by 100. Draws and unknown results remain attempts but are not wins. Mistake loss calculation and fallback evaluation follow Weaknesses; an encounter is a mistake when its loss is greater than or equal to the request's `minEvalLoss`. A dated encounter with no usable direct or fallback evaluation remains an attempt but is not a mistake.
- `occurredAt` is the latest included game's `playedAt` for both the baseline and each measured point. It is not the checkpoint time. `playedAt` is the available game-completion-time proxy; undated encounters are excluded rather than assigned import or persistence timestamps.
- Empty intervals have no point. A later game updates its historically matching interval and does not create a checkpoint. Point `checkpointId` remains stable when late imports alter its rates or timestamp.
- `currentIntervalState` describes the latest interval: `NO_CHECKPOINT`, `OPEN_AWAITING_EVIDENCE`, or `MEASURED_OPEN`. Older measured points may be closed while the latest interval awaits evidence.
- Rate changes compare the baseline with the latest non-empty interval in checkpoint order: `(intervalRate - baselineRate) / baselineRate * 100`. Missing baseline/measurement or a zero baseline rate produces `null`.
- The backend assessment describes both rate directions relative to baseline when both comparisons exist. It compares rate values even when a relative change is null because the baseline rate is zero.
- The assessment calls the rate "inaccuracy" when `minEvalLoss` is 0.3, "blunder" when it is 1.5, and "mistake" otherwise.
- Unchanged rates are named explicitly. Use “and” for opposing movement or any unchanged rate; use “but” for same-direction movement. When a comparison is unavailable, the assessment requests more played encounters.
- `excludedUndatedEncounters` counts only otherwise scoped source occurrences with no `playedAt`.

#### `200 OK`

```json
{
  "positionId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "playerColor": "WHITE",
  "baseline": {
    "occurredAt": "2025-12-20T18:00:00Z",
    "mistakeRate": 35.0,
    "winRate": 45.0,
    "sourceEncounterCount": 20
  },
  "points": [
    {
      "checkpointId": "d2719a55-2e1e-4ea2-b551-b6d6bce7c2a4",
      "occurredAt": "2026-01-05T18:00:00Z",
      "mistakeRate": 20.0,
      "winRate": 70.0,
      "attempts": 10,
      "open": true
    }
  ],
  "currentIntervalState": "MEASURED_OPEN",
  "excludedUndatedEncounters": 0,
  "mistakeRateChange": -42.857142857142854,
  "winRateChange": 55.55555555555556,
  "assessment": "You are making fewer mistakes at this position, and your win rate has increased."
}
```

---

### Progress Overview

The Progress tab's reads. All require a session (`401` for guests) and a connected `accountId`: missing returns
`400 ACCOUNT_SELECTION_REQUIRED`, unknown or unconnected returns `404`. Only the caller's own `SOLVED` events count as
practice. Rates are percentages (0-100), unrounded; `change` is the relative percent change of the headline rate, null
without both rates or with a zero rate before. `trend` is `INSUFFICIENT_DATA` when `change` is null or `gamesBefore` or
`gamesAfter` is below 5, `STEADY` for a change within 10 percent, otherwise `IMPROVING` (down) or `WORSE` (up).
`headlineBand` is the most severe band reached by any dated evaluated occurrence: `BLUNDER`, else `MISTAKE`, else
`INACCURACY`. Both lists are ordered by the size of `change`, largest first, nulls last.

**The two lists are not comparable:** exact positions count an unevaluated occurrence as not a mistake; clusters leave it
out of the rates.

- `GET /api/progress/positions?accountId=&page=0&size=50` returns `{page, size, totalElements, totalPages, hasNext,
  positions[]}`: one row per practised position and colour with `positionId`, `playerColor`, `fen`, `headlineBand`,
  `rateBefore`, `rateNow`, `change`, `trend`, `gamesBefore`, `gamesAfter`, `undatedExcluded`. Figures equal
  `GET /api/positions/{positionId}/progress` at the band's lower bound. Ties order by `positionId`, then `playerColor`.
  `400` for a negative `page` or a `size` outside 1..100.
- `GET /api/progress/weaknesses?accountId=` returns an array, one row per cluster of the active
  snapshots that has a solved member: `clusterId`, `clusterType`, `rank` (per type: a cluster listed by
  `GET /api/weaknesses/recurring` keeps its position in that list; unlisted ones, below 10 positions or seen in one
  game, are numbered after them in the same cost order), `headlineBand`, `rateBefore`, `rateNow`, `change`, `trend`, `gamesBefore`, `gamesAfter`,
  `evaluatedOccurrences`, `unevaluatedOccurrences`, `undatedExcluded`. Ties order by `clusterType`, then `rank`.
  Occurrence counts cover dated games. With nothing evaluated, `headlineBand` and the rates are null.
- `GET /api/progress/weaknesses/{clusterId}?accountId=` returns `{clusterId, baseline, points[], currentIntervalState,
  undatedExcluded}`. The baseline and each point have `startedAt`, `inaccuracyRate`, `mistakeRate`, `blunderRate`,
  `playedWellRate` (exclusive shares of evaluated occurrences, null when none), `evaluatedOccurrences` and `games`.
  `404` for a cluster that is not in the account's active snapshots.

Practice and progress belong to exact positions and colours; nothing is stored against a cluster id, so cluster figures
are derived over the current members on every read.

---

## 6. Get Puzzles
The practice queue: the member positions of the account's active Structural and Dynamic clusters that have an engine
best move, grouped by cluster. Exact-position weaknesses are not served here. With nothing built the list is empty.

- **Endpoint:** `GET /api/puzzles`

### Query Parameters
- `accountId` (UUID, authenticated form), or normalized `platform` + `username` in guest mode. A signed-in caller may
  name any existing account.
- `clusterId` (UUID): only that cluster. `404 CLUSTER_SUPERSEDED` when a rebuild replaced it, `404` when it is not a
  cluster of the account, `[]` when the recurring-weakness list does not include it.
- `clusterType`: `STRUCTURAL` or `DYNAMIC`.
- `tag` (repeatable): `LOSS`, `DECISION_TIME`. A puzzle must carry every one given.
- `timeControl`: positions reached at least once in that speed.
- `playerColor`: `WHITE`, `BLACK` or `BOTH`; absent means both.
- `minMistakeCount` (default `0`): minimum number of the user's moves there losing 0.30 pawns or more.
- `limit` (default `5`), `page` (default `0`).
- `queueStartedAt` (ISO-8601 instant): page the queue started then.

Filters apply together. An invalid value returns `400`.

### Order, paging and scheduling
Weaknesses follow `GET /api/weaknesses/recurring` (mean mistake loss, then occurrences, then `clusterId`). Within one,
a signed-in user's puzzles follow their scheduling events (mean loss of their mistakes at the position as the
baseline, ties by position id); guests get the baseline order and no events are read for them.

Every `200` carries `X-Queue-Started-At` (exposed through CORS). Sending it back as `queueStartedAt` uses only events
up to that instant, so recording attempts while stepping through never repeats or skips a puzzle. Without it a new
queue reflects every event. An import, analysis or rebuild between pages can still change the queue.

### Curl Example
```bash
curl "http://localhost:8080/api/puzzles?platform=CHESS_COM&username=magnuscarlsen&clusterType=DYNAMIC&tag=LOSS&limit=5&page=0"
```

### Responses
#### `200 OK`
```json
[
  {
    "puzzleId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "fen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    "playerColor": "WHITE",
    "targetMove": "Bb5",
    "acceptableMoves": [{ "move": "Bc4", "evalLoss": 0.1 }],
    "movesPlayed": [{ "move": "d3", "timesPlayed": 4, "averageLoss": 1.6 }],
    "priority": 1.6,
    "timesReached": 10,
    "mistakeCount": 4,
    "mistakeRate": 40.0,
    "evalCp": 35,
    "gameUrls": [],
    "weakness": {
      "clusterId": "8c1f0c2e-1111-4562-b3fc-2c963f66afa6",
      "clusterType": "DYNAMIC",
      "rank": 1,
      "criticality": "BLUNDER",
      "puzzleCount": 3,
      "indexInWeakness": 1
    },
    "tags": ["LOSS", "DECISION_TIME"]
  }
]
```

- `puzzleId` is the position id. A queue slot is (`weakness.clusterId`, `puzzleId`): a position in a Structural and a
  Dynamic cluster appears in both, with one attempt history.
- `weakness.rank` is the cluster's place among its type in the unfiltered recurring-weakness list; filters do not
  renumber it. `puzzleCount` and `indexInWeakness` count after filters.
- `LOSS`: some move there lost 1.50 pawns or more. `DECISION_TIME`: some evaluated move there took a significant or
  critical think for that game's speed.
- `acceptableMoves` lose at most 0.80 pawns and exclude every move the user made there as a mistake.

---

## 7. Record Puzzle Scheduling Events
Records a retained puzzle decision for an authenticated user and an existing
Chess.com account.

- **Endpoint:** `POST /api/puzzles/events`
- **Content-Type:** `application/json`
- **Authentication:** Requires a live `CHESSPROBE_SESSION`.

### Request Body
```json
{
  "positionId": "position-uuid",
  "playerColor": "WHITE",
  "eventType": "SOLVED",
  "accountId": "account-uuid"
}
```

- `positionId` (UUID, required): Position to which the event applies.
- `playerColor` (string, required): `WHITE` or `BLACK`; the position occurrence
  must match this color.
- `eventType` (required): `SOLVED`, `FAILED`, `GAME_REENCOUNTERED`,
  `GAME_MISTAKE`, or `GAME_HANDLED_SUCCESSFULLY`. The frontend emits only
  `SOLVED` and `FAILED` for puzzle outcomes; game event values retain their
  existing backend behavior.
- `accountId` (UUID, required by this route): An existing account used to find
  the matching position occurrence. The account lookup requires a session but
  does not require that the caller owns the account; the saved event is
  attributed to the authenticated user.

`PRESENTED`, `STARTED`, and `SKIPPED` are no longer accepted event types.

### Responses
#### `202 Accepted`
The event was saved. Legacy requests have an empty response body.

For a replay-safe initial answer, supply both `submissionId` (UUID) and
`submittedMove` (nonblank canonical SAN without surrounding whitespace).
Identified answers must use `SOLVED` or `FAILED` and `WHITE` or `BLACK`.
The response is `{ "submissionId": "submitted-uuid" }`.
A fresh answer has a fresh identity, independent of timer IDs; retries reuse
the exact identity and payload. Concurrent or repeated matching deliveries
persist one event. Reusing the identity for another account, position, color,
outcome, or move returns `409 PUZZLE_SUBMISSION_CONFLICT`.
Omitted and null optional fields are equivalent; supplying only one field
returns `400 VALIDATION_ERROR`.

### Attempt counts

`GET /api/puzzles/{positionId}/attempt-count?accountId=UUID&playerColor=WHITE|BLACK` and
`GET /api/puzzles/attempt-count?fen=FEN&playerColor=WHITE|BLACK` require a session and return
`{ "solvedCount": 4, "failedCount": 3, "bestSolvedMs": 12000, "lastSolvedMs": 20000 }`.

All four come from the caller's attempts (`POST /api/puzzles/attempt`) on that position and colour, across their
accounts; scheduling events are not counted. `solvedCount` counts solved attempts, `failedCount` unsolved ones with
outcome `SUBMITTED` or `EXPIRED`. `bestSolvedMs` is the fastest solved attempt and `lastSolvedMs` the newest solved
attempt with a time; both are `null` when no solve was timed. A position is identified by the first four FEN fields,
so a typed-in FEN matches the stored position and the move counters do not matter. Guests' and other users' attempts
are never counted.

Guest reads return `401 UNAUTHENTICATED`. Invalid or missing parameters, including an invalid FEN, return
`400 VALIDATION_ERROR`. The `{positionId}` form returns `404 ACCOUNT_NOT_FOUND` for an unknown account and
`404 NOT_FOUND` when the position does not occur in it for that colour. Identified event writes also use structured
`404 NOT_FOUND` for a missing occurrence; legacy writes retain their empty 404 response.

#### `400 Bad Request`
Missing `accountId` returns `ACCOUNT_SELECTION_REQUIRED`. A removed or unknown
`eventType` returns `VALIDATION_ERROR` before the controller writes an event.

#### `401 Unauthorized`
No live authenticated session is present.

#### `404 Not Found`
An unknown account returns `ACCOUNT_NOT_FOUND`. If the account exists but has
no occurrence for the supplied position and player color, the route returns
404 with an empty body and does not save an event.

---

## 8. Get Puzzle Continuation
Retrieves continuation candidate moves and resulting board states for a given position.

- **Endpoint:** `GET /api/puzzles/continuation`

### Query Parameters
- `fen` (string, required): Baseline position in FEN notation. A FEN that does not parse, contains a line break (`\r`, `\n`), or describes a position the engine cannot safely search (not exactly one king per side, a pawn on the first or last rank, a castling right without its king and rook on their home squares, or the side not to move in check) returns `400 VALIDATION_ERROR` before any engine process starts; the engine only ever receives the parsed, re-serialized FEN.
- `mode` (ContinuationMode enum, optional, default: `ENGINE`): Continuation mode. `ENGINE` is the only value.

### Provider Behavior
- `requestedMode`: Refers to the continuation mode requested by the caller (`ENGINE`).
- `effectiveProvider`: Identifies the provider implementation that produced the returned candidates (`"ENGINE"`).
- `mode=ENGINE`: Uses `EngineMoveProvider` (Stockfish MultiPV filtered by `max-eval-loss: 0.50`) to return top engine continuation candidates. Response contains `requestedMode: "ENGINE"`, `effectiveProvider: "ENGINE"`.
- **Candidates Collection**: The endpoint returns a collection of candidate moves (`candidates`) rather than forcing rank 1.

### Curl Example
```bash
curl "http://localhost:8080/api/puzzles/continuation?fen=r1bqkbnr%2Fpppp1ppp%2F2n5%2F4p3%2F4P3%2F5N2%2FPPPP1PPP%2FRNBQKB1R%20w%20KQkq%20-%202%203&mode=ENGINE"
```

### Responses
#### `200 OK` (ENGINE mode example)
```json
{
  "fen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
  "requestedMode": "ENGINE",
  "effectiveProvider": "ENGINE",
  "candidates": [
    {
      "move": "Bb5",
      "resultingFen": "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
      "providerType": "ENGINE",
      "evalCp": 40,
      "evalLoss": 0.0,
      "continuationMoves": ["a7a6"],
      "continuationSanMoves": ["a6"],
      "terminalFen": "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4",
      "pliesResolved": 1,
      "isTerminal": false,
      "terminationReason": "QUIET_STOP"
    },
    {
      "move": "Bc4",
      "resultingFen": "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
      "providerType": "ENGINE",
      "evalCp": 35,
      "evalLoss": 0.05,
      "continuationMoves": [],
      "continuationSanMoves": [],
      "terminalFen": "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
      "pliesResolved": 0,
      "isTerminal": false,
      "terminationReason": "QUIET_STOP"
    }
  ]
}
```

#### `404 Not Found`
No continuation moves available for the given position.
```json
{
  "error": "NOT_FOUND",
  "details": [
    "No continuation move available"
  ]
}
```

---

## 9. Evaluate User Exploration Move
Evaluates an arbitrary legal move played from an arbitrary position (FEN) during interactive line exploration against the engine baseline and determines whether its evaluation loss is within the configured user exploration threshold (`0.80` pawns).

- **Endpoint:** `GET /api/puzzles/evaluate-move`

### Query Parameters
- `fen` (string, required): Baseline position in FEN notation.
- `move` (string, required): Exact move attempted by the user in SAN notation (e.g. `Nf3`, `Ba4`, `Bxc6`).

### Behavior & Separation of Concerns
- **Distinct from Continuation Discovery**: Continuation candidates (`/api/puzzles/continuation`) answer *"Which moves may ChessProbe play?"* (`max-eval-loss: 0.50`). Move evaluation (`/api/puzzles/evaluate-move`) answers *"How much evaluation did the user's move lose, and is that loss acceptable?"* (`max-eval-loss: 0.80`).
- **Server Configured Threshold**: The threshold is configured server-side (`engine.exploration.max-eval-loss: 0.80`) and intentionally **not** accepted as a query parameter. The response explicitly returns `maxEvalLoss` for transparency.
- **Does NOT Require MultiPV=5**: If the user's move is rank 6+, Stockfish evaluates that specific move independently.
- **Threshold Rule**: Evaluation loss is computed relative to the position's best move: `evalLoss = max(0.0, (bestEvalCp - userEvalCp) / 100.0)`. The move is `acceptable = true` if `evalLoss <= maxEvalLoss`.

### Curl Example
```bash
curl "http://localhost:8080/api/puzzles/evaluate-move?fen=r1bqkbnr%2F1ppp1ppp%2Fp1n5%2F1B2p3%2F4P3%2F5N2%2FPPPP1PPP%2FRNBQK2R%20w%20KQkq%20-%200%204&move=Ba4"
```

### Responses
#### `200 OK`
```json
{
  "fen": "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4",
  "move": "Ba4",
  "bestMove": "Ba4",
  "bestEvalCp": 80,
  "evalCp": 80,
  "evalLoss": 0.0,
  "maxEvalLoss": 0.80,
  "threshold": 0.80,
  "acceptable": true
}
```

#### `400 Bad Request`
Returned when the specified position FEN is invalid (including any FEN containing `\r` or `\n`) or the attempted move is illegal. No engine process starts for a rejected request.
```json
{
  "error": "VALIDATION_ERROR",
  "details": [
    "Illegal or unparseable move 'e8' for FEN 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3'"
  ]
}
```
---

## 10. Find Similar Personal Positions (Issue #91)

Searches personal-game positions similar to an arbitrary orthodox FEN input using an in-memory inverted index and static relational BM25 scoring. Candidates are filtered to at most 200 positions before scoring, achieving $\ge 90\%$ recall of top-20 exhaustive candidates and p95 latency $< 500\text{ms}$. Exact query positions are excluded from results, and ties are broken deterministically by `canonicalFen` ascending.

### `GET /api/positions/similar`

#### Query Parameters
- `fen` (string, required): Arbitrary FEN position to compare against personal games. Must be a valid orthodox loadable chess position; the same engine-safety rules as `GET /api/puzzles/continuation` apply (one king per side, at most 16 pieces and 8 pawns per side, no back-rank pawns, castling rights backed by home-square king and rook, side not to move not in check).
- `accountId` (UUID, optional): ID of the connected `ChessAccount`. Required for authenticated callers; forbidden for unauthenticated guest callers.
- `username` (string, optional): Chess.com username. Required for unauthenticated guest callers; forbidden for authenticated callers.
- `minScore` (double, optional, default `0.0`): Minimum BM25 similarity score required for inclusion. Must be $\ge 0.0$.
- `limit` (integer, optional, default `20`): Maximum number of results to return. Coerced into range `1..100`.
- `depth` (integer, optional, default `8`): Stockfish search depth for dynamic analysis. Coerced into range `4..12`.
- `multiPv` (integer, optional, default `1`): Number of principal variations computed per position. Coerced into range `1..5`.
- `mode` (string, optional, default `STRUCTURAL`): Similarity retrieval mode. `STRUCTURAL` uses an in-memory inverted index over pawn structure and piece placement subvectors; `DYNAMIC` uses `DynamicInvertedIndex` over continuation tokens. The query position's tokens come from its stored depth-10 continuation, the one the account's positions are scored with; when none can be used it is resolved the same way and saved. Engine work (that resolution, and the check of the matches) is limited by a shared permit pool. `DYNAMIC` returns only times the played move lost at least an inaccuracy (0.30 pawns); a move that was never evaluated does not count, so an account whose games were never analyzed gets no matches.
- `excludeGameId` (UUID, optional): A game whose moves are left out of the results.
- `includeQueryPosition` (boolean, optional, default `false`): in `STRUCTURAL` mode, lists the searched position itself as the first result when the account has played it with the searched side. Structural scoring never returns it otherwise. `DYNAMIC` ranks it like any other position.

#### Authorization and Isolation
- Authenticated callers must supply `accountId` matching their connected account (403 `FORBIDDEN` if accessing another user's account). Passing `username` returns 400 `ACCOUNT_SELECTION_REQUIRED` to prevent ownership bypass.
- Unauthenticated guest callers must supply `username`. Supplying `accountId` returns 401 `UNAUTHENTICATED`.
- If neither `accountId` nor `username` is provided, returns 400 `VALIDATION_ERROR`.
- Non-existent accounts return 404 `ACCOUNT_NOT_FOUND`.

#### `200 OK`
```json
{
  "queryFen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 3",
  "candidatesEvaluated": 100,
  "shortlistedCandidatesCount": 100,
  "engineCompletedCount": 100,
  "dynamicSimilarityApplied": true,
  "fallbackReason": null,
  "queryStatus": "COMPLETED",
  "queryAchievedDepth": 8,
  "queryPrincipalVariations": [
    {
      "rank": 1,
      "moves": ["Nf3", "Nf6", "d4", "exd4"],
      "achievedDepth": 8
    }
  ],
  "results": [
    {
      "rank": 1,
      "score": 18.75,
      "positionId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "fen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
      "canonicalFen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -",
      "status": "COMPLETED",
      "achievedDepth": 8,
      "timesReached": 3,
      "principalVariations": [
        {
          "rank": 1,
          "moves": ["d4", "exd4", "Nxd4", "Nf6"],
          "achievedDepth": 8
        }
      ],
      "occurrences": [
        {
          "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
          "platformGameId": "https://www.chess.com/game/live/123456789",
          "playedMove": "Nf3",
          "plyNumber": 4,
          "playerColor": "WHITE",
          "playedAt": "2026-02-15T10:00:00Z",
          "opponentUsername": "rival_grandmaster",
          "timeControl": "600",
          "gameResult": "win",
          "chessComUrl": "https://www.chess.com/game/live/123456789?move=4"
        }
      ]
    }
  ],
  "mode": "DYNAMIC",
  "preparationState": "RUNNING",
  "preparedPositions": 120,
  "totalPositions": 300,
  "queryTokensSource": "STORED"
}
```
`queryTokensSource` is `STORED` (no engine call for the query) or `ENGINE` for `DYNAMIC` searches, also when the line turned out to give no tokens, and `null` for `STRUCTURAL` searches and when the engine was needed and did not answer. `queryPrincipalVariations` is the query's resolved line.

An empty `DYNAMIC` response says why in `fallbackReason`: `CAPACITY_EXCEEDED` (no permit for the query), `ENGINE_FAILED`, `NO_QUERY_PV` (no line, including a checkmate or stalemate position) or `NO_DYNAMIC_TOKENS` (the line did not resolve within its limits). It is `null` when nothing qualified. When only the check of the matches failed, the results are returned unchecked with `fallbackReason` set. A `DYNAMIC` request is never answered with the structural ranking.

Each result's `timesReached` counts every time the account reached that position with that colour; `occurrences` lists only the times that qualified.

`mode`, and the three preparation fields, are part of every response. `preparationState` (`NOT_STARTED`, `RUNNING`, `READY` or `PARTLY_FAILED`), `preparedPositions` and `totalPositions` are set for `DYNAMIC` searches that read the stored corpus and are `null` for `STRUCTURAL` searches and when there was no permit for the query. While `RUNNING` the results come from the already prepared positions only, and the index is rebuilt on each search instead of being cached.

#### `400 Bad Request`
Returned when FEN is invalid, `minScore` is negative, neither account selector is provided, or an authenticated user supplies `username`.
```json
{
  "error": "VALIDATION_ERROR",
  "details": [
    "Invalid FEN position: invalid-fen (expected at least 4 fields)"
  ]
}
```

#### `401 Unauthorized`
Returned when an unauthenticated guest attempts to supply `accountId`.
```json
{
  "error": "UNAUTHENTICATED",
  "details": [
    "Authentication required to access account by accountId"
  ]
}
```

#### `403 Forbidden`
Returned when an authenticated caller accesses another user's connected `accountId`.
```json
{
  "error": "FORBIDDEN",
  "details": [
    "The authenticated principal does not own this account"
  ]
}
```

#### `404 Not Found`
Returned when the specified `accountId` or guest `username` does not exist.
```json
{
  "error": "ACCOUNT_NOT_FOUND",
  "details": [
    "Account not found: 3fa85f64-5717-4562-b3fc-2c963f66afa6"
  ]
}
```

---

### `GET /api/similarity/preparation`

Reports how far the background preparation of an account's stored dynamic continuations has got. Dynamic similarity search, the similar sections in My Games and Dynamic clusters all read these continuations. They are prepared in the background once an import job has reached `COMPLETED` (the job does not wait for it), and no longer by the analysis job. Read-only: it never starts any work.

#### Query Parameters
- `accountId` (UUID, optional): Required for authenticated callers; forbidden for guests (401).
- `username` (string, optional): Chess.com username. Required for guests; forbidden for authenticated callers (400 `ACCOUNT_SELECTION_REQUIRED`).
- `platform` (string, optional, default `CHESS_COM`): Platform of `username`; an unknown value returns 400.

Authorization is the same as `GET /api/positions/similar`: 403 for an account the signed-in user is not connected to, 404 for an unknown account, 400 `VALIDATION_ERROR` when neither selector is given.

#### `200 OK`
```json
{ "state": "RUNNING", "preparedPositions": 120, "totalPositions": 300 }
```
- `totalPositions`: the account's distinct positions.
- `preparedPositions`: positions with a completed stored continuation under the current configuration (any resolution status). Pending positions, and positions that failed (for example on a search timeout), are not counted.
- `state`: `READY` when every position is prepared (also for an account with no positions, 0 of 0); `PARTLY_FAILED` when every position is prepared or failed for good (retries used up); `NOT_STARTED` when positions exist and none has been queued; `RUNNING` otherwise.

The search allowance per position is `chessprobe.continuation.precompute-timeout-ms` (default 5000 ms, must stay below 10000 so a position's work, plus engine start-up, fits its 60 s lease). It is part of the configuration hash, so changing it makes earlier continuations count as not prepared until the next import queues them again.

## 11. Submit Puzzle Training Attempt

Records an attempt at any position, stored or typed in. It writes no scheduling event.

### `POST /api/puzzles/attempt`

#### Request Body
```json
{
  "attemptId": "UUID (required)",
  "puzzleId": "string (required)",
  "positionId": "UUID (this, or fen with playerColor)",
  "fen": "FEN (this, or positionId)",
  "playerColor": "WHITE | BLACK (required with fen)",
  "solved": true,
  "hintUsed": false,
  "mode": "STOPWATCH | COUNTDOWN | OFF",
  "elapsedMs": 4200,
  "allowedMs": 10000,
  "outcome": "SUBMITTED | EXPIRED | CANCELLED",
  "accountId": "UUID (required when signed in with positionId; optional with fen)"
}
```

- Give exactly one of `positionId` or `fen`; both or neither is `400`, an unknown `positionId` `404`. With
  `positionId` the colour is the position's side to move, and a different `playerColor` is `400`.
- `solved` is required. The attempt is stored as solved only when it is `true`, `outcome` is `SUBMITTED` and
  `hintUsed` is not `true`.
- `elapsedMs` is optional; negative is `400`, and more than 3 600 000 is stored as 3 600 000.

#### Authorization & Access
- Optional session and CSRF required.
- If authenticated, attempts are privately linked to the caller's active user session.
- If guest, attempt is recorded anonymously and never counted.
- `attemptId` is the stored attempt's identity. Resubmitting an `attemptId` owned by the same user/account pair (or, for guests, an ownerless one) is idempotent and returns the stored attempt unchanged (later field values are ignored); an `attemptId` owned by a different user or account returns `409 PUZZLE_SUBMISSION_CONFLICT` and leaves the stored attempt unchanged.

#### `200 OK`
```json
{
  "attemptId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "puzzleId": "puz-12345",
  "mode": "STOPWATCH",
  "elapsedMs": 4200,
  "allowedMs": 10000,
  "outcome": "SUBMITTED",
  "recordedAt": "2026-11-11T20:00:00Z",
  "solved": true,
  "hintUsed": false
}
```

---

## 12. Position Training Progress

Retrieves historical training attempt intervals and baseline progress metrics for a specific position and player color.

### `GET /api/positions/{positionId}/progress`

#### Query Parameters
- `positionId` (UUID, path parameter, required): The target position UUID.
- `accountId` (UUID, query parameter, required): The connected Chess.com account UUID.
- `playerColor` (string, required): `WHITE` or `BLACK`.
- `minEvalLoss` (double, required): Minimum evaluation loss threshold in pawns (e.g. `1.0`).

#### Authorization
- **Requires active authenticated session** (`AuthenticatedPrincipal`). Guests are not permitted (`401 UNAUTHENTICATED`).
- Caller must own/connect the specified `accountId` (`403 FORBIDDEN` if accessing an unowned account). Missing `accountId` returns `400 ACCOUNT_SELECTION_REQUIRED`.

#### `200 OK`
```json
{
  "positionId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "baseline": {
    "historicalOccurrences": 12,
    "historicalMistakes": 8,
    "historicalScoreRate": 0.33,
    "averageEvalLoss": 1.45
  },
  "intervals": [
    {
      "intervalIndex": 0,
      "startDate": "2026-01-01T00:00:00Z",
      "endDate": "2026-01-31T23:59:59Z",
      "attempts": 5,
      "successCount": 4,
      "successRate": 0.80
    }
  ],
  "netScoreDelta": 0.47
}
```

---

## 13. Long Decisions

Lists the account player's individual moves with a long decision time. This is decision time, not move quality;
occurrences are not grouped by position, and only moves with a recorded clock time are included.

### `GET /api/positions/long-decisions`

#### Query Parameters
- `accountId` (UUID, required): The connected account.
- `timeControl` (string, optional): `BULLET`, `BLITZ`, `RAPID` or `CLASSICAL`. Omitted means all four. Daily and unrecognised time classes are never returned.
- `minSeverity` (string, optional): `MINOR`, `SIGNIFICANT` or `CRITICAL`. Returns that band and worse, judged by each decision's own speed.
- `minDurationSeconds` (integer, optional, `>= 0`): Minimum decision time; wins over `thresholdSeconds`.
- `thresholdSeconds` (integer, optional, `> 0`): Same minimum, used when `minDurationSeconds` is absent.
- `page` (integer, optional, default `0`), `size` (integer, optional, default `20`, bounded to `1`-`100`).

At least one of `minSeverity`, `minDurationSeconds` or `thresholdSeconds` is required. A duration and `minSeverity` both apply.

#### Bands (Minor / Significant / Critical from, in seconds)
Bullet 5 / 10 / 20, Blitz 15 / 30 / 60, Rapid 30 / 60 / 120, Classical 60 / 180 / 300 (`DecisionTimingPolicy`).

#### Order
Severity (`CRITICAL`, `SIGNIFICANT`, `MINOR`, then `NO_CONCERN`), then decision time divided by that speed's Critical threshold (largest first), then occurrence id ascending.

#### Authorization
Only the user connected to `accountId`: `401` without a session, `403` for an account the user is not connected to, `404` for an unknown account.

#### `200 OK`
```json
{
  "content": [
    {
      "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "positionId": "4ba95f64-5717-4562-b3fc-2c963f66afa7",
      "gameId": "5ca95f64-5717-4562-b3fc-2c963f66afa8",
      "fen": "r1bqkb1r/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R w KQkq - 1 5",
      "playerColor": "WHITE",
      "plyNumber": 9,
      "movePlayed": "d4",
      "decisionTimeMs": 125000,
      "timeControl": "RAPID",
      "platformGameId": "https://www.chess.com/game/live/123456789",
      "playedAt": "2026-02-15T10:00:00Z",
      "opponentUsername": "opponent",
      "chessComUrl": "https://www.chess.com/game/live/123456789?move=9",
      "severity": "CRITICAL"
    }
  ],
  "page": 0,
  "size": 20,
  "totalElements": 1,
  "totalPages": 1,
  "hasNext": false
}
```

#### Errors
`400 VALIDATION_ERROR` for a missing filter, an unparseable `timeControl` or `minSeverity`, `minSeverity=NO_CONCERN` or `UNKNOWN`, an out-of-range duration or a negative `page`.

---

## 14. Analyze Individual Game

Analyses every ply of an imported game, both sides, as a background job, and reads what is stored.

### `POST /api/games/{id}/analyze`
Starts or joins the game's job and returns `202` at once. Requires the CSRF header. Another game or account analysis of
the same account runs first (`WAITING`). Only plies without an evaluation are analysed.

- Signed-in callers: no body; any existing game.
- Guests: body `{"username": "string"}`. A game of another account is `404`, a missing username `400`, and the token
  rules of section 3b apply; the response carries `accessToken`.
- `429 Too Many Requests` with `Retry-After: 5` when the account has no job and no engine capacity is free. The body
  is the stored analysis the caller may read (for a guest without the token, `NOT_ANALYZED` with no plies); nothing is
  recorded or started.

### `GET /api/games/{id}/analysis`
Returns the stored analysis without running the engine. Guests need `X-Analysis-Token` (`404` without it, and for
another account's game).

### Response body (both)
```json
{
  "gameId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "whiteUsername": "player1",
  "blackUsername": "player2",
  "timeControl": "RAPID",
  "playedAt": "2026-02-15T10:00:00Z",
  "result": "WIN",
  "analysisStatus": "IN_PROGRESS",
  "movesAnalysed": 1,
  "movesTotal": 40,
  "plies": [
    {
      "plyNumber": 1,
      "movePlayed": "e4",
      "playerColor": "WHITE",
      "preMoveFen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      "decisionTimeMs": 1200,
      "decisionSeverity": "NO_CONCERN",
      "bestMove": "e4",
      "bestEvalCp": 25,
      "evalCp": 25,
      "evalLoss": 0.0,
      "weaknessSeverity": "NO_CONCERN"
    }
  ]
}
```
- `plies` holds the evaluated plies in move order; it is empty when `NOT_ANALYZED`. `decisionTimeMs` and
  `decisionSeverity` are `null` on the opponent's plies.
- A job that fails, runs out of capacity or is lost in a restart leaves `PARTLY_ANALYZED`, or `NOT_ANALYZED` when
  nothing was evaluated. Post again to analyse the rest.
- A game from a set-up position has nothing to analyse: `movesTotal` 0, `NOT_ANALYZED`.

---

## 15. Thematic Recurring Weakness Discovery

Clusters of similar positions across an account's games, found by graph community detection (CWTS Leiden over a
Relaxed Mutual Nearest Neighbor graph). A discovery job builds the clusters; the reads below serve them from storage.

**Account selection.** Signed-in callers send an `accountId` they are connected to (`403` otherwise, `404` if unknown;
a `username` gives `400 ACCOUNT_SELECTION_REQUIRED`). Guests send a Chess.com `username` (`401` with an `accountId`,
`404` if unknown). `400` when neither is given.

### `POST /api/weaknesses/recurring/discover`
Starts an asynchronous job. Requires the CSRF header.

#### Request Body
```json
{
  "accountId": "UUID (signed-in callers)",
  "username": "string (guests)",
  "clusterType": "STRUCTURAL | DYNAMIC (optional; omitted builds both)",
  "rebuild": false
}
```
Without `rebuild`, a type that already has clusters is reused (an empty build made before any games were imported is
replaced). With `rebuild: true` the targeted types are generated again. The new clusters replace the old ones together,
only when the job completes; until then, and after a failed or cancelled job, the old ones stay. Unknown properties are
ignored. Imports and analyses never start a job.

#### `202 Accepted`
```json
{
  "jobId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "accountId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "status": "QUEUED",
  "progressPercent": 0,
  "stage": "INITIALIZING",
  "errorMessage": null,
  "warningMessage": null,
  "createdAt": "2026-11-11T20:00:00Z",
  "updatedAt": "2026-11-11T20:00:00Z",
  "failedClusterTypes": [],
  "guestAccessToken": "43-char base64url secret (guest-started jobs only)"
}
```

Starting discovery while another discovery job for the same account is still active returns
`409 Conflict` with `error: "DISCOVERY_JOB_CONFLICT"`. The one exception: a signed-in owner (who must
own the `accountId`) starting discovery pre-empts an active guest-started job, which becomes
`CANCELLED`. A guest can never pre-empt an active job. A job started while a cancelled one is still
generating waits for it.

The `202` response for a guest job includes `guestAccessToken`, returned only this once. The guest sends it in the
`X-Discovery-Job-Token` header to find, poll or cancel that job. Jobs started by a signed-in user carry no token and
are initiator-only.

### `GET /api/weaknesses/recurring/jobs/{jobId}`
Polls discovery job progress. Allowed for:
- the signed-in user who started the job;
- anyone sending that job's `X-Discovery-Job-Token` (a guest who later signs in keeps access this way);
- for guest-started jobs only, a signed-in user connected to the job's account.

Other users connected to the same account cannot see a job another signed-in user started.

Responses:
- `401`: no valid session and no valid token. That includes no token, a wrong token, and an unknown
  job ID, so callers without a session cannot tell whether a job exists.
- `403`: a signed-in caller who is not allowed.
- `404`: a signed-in caller asking for a job that does not exist.

#### `200 OK`
The job response above, without `guestAccessToken`. `status` is `QUEUED`, `PROCESSING`, `COMPLETED`, `FAILED` or
`CANCELLED`; `stage` is `INITIALIZING`, `CLUSTERING`, `COMPLETE`, `FAILED` or `CANCELLED`. `failedClusterTypes` lists
the types whose clusters were not replaced: the job is `COMPLETED` with a `warningMessage` if another type succeeded or
was reused, otherwise `FAILED` with an `errorMessage`. Jobs are held in memory, so a restart forgets them.

### `GET /api/weaknesses/recurring/jobs/active`
The account's running job. Account selection as above; job visibility as for the status endpoint.

- `200 OK`: the job response, without `guestAccessToken`.
- `204 No Content`: no job is running, or the caller may not see it.

### `POST /api/weaknesses/recurring/jobs/{jobId}/cancel`
Cancels an in-flight discovery job. Uses the same access rule and `401`/`403`/`404` responses as
the status endpoint. Account selectors (`accountId`, `username`) are not used.
Cancelling a job that has already finished (completed, failed, or cancelled) is a no-op success:
the job is left unchanged and its current state is returned.

#### `200 OK`
The job response with `status: "CANCELLED"`, or the job's existing terminal status when it had already finished.

### `GET /api/weaknesses/recurring/freshness`
How current the account's clusters are. Account selection as above.

#### `200 OK`
```json
{
  "types": {
    "STRUCTURAL": { "built": true, "completedAt": "2026-11-11T20:02:15Z" },
    "DYNAMIC": { "built": true, "completedAt": "2026-11-11T20:03:40Z" }
  },
  "built": true,
  "completedAt": "2026-11-11T20:02:15Z",
  "newAnalyzedGames": 12
}
```
A type is `built` even when no cluster reached the minimum size. The top-level `built` is true only when both are;
`completedAt` is then the older of the two and `newAnalyzedGames` the analysed games that older build did not include.
Both are `null` otherwise. A game is analysed when every one of its positions that qualifies for engine analysis has
one.

### `GET /api/weaknesses/recurring`
The account's recurring weaknesses (clusters of at least 10 positions seen in two or more games), computed on each
read over all of the account's current games.

#### Query Parameters
- `accountId` or `username` (account selection as above)
- `clusterType` (`STRUCTURAL` or `DYNAMIC`, optional; omitted lists both in one ranking)

#### `200 OK`
```json
[
  {
    "clusterId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "clusterType": "STRUCTURAL",
    "representativeFen": "r1bqkb1r/pp1p1ppp/2n1pn2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 1 6",
    "memberPositionCount": 14,
    "totalOccurrences": 12,
    "distinctGamesCount": 10,
    "mistakeCount": 8,
    "rates": { "inaccuracy": 20.0, "mistake": 40.0, "blunder": 20.0 },
    "evaluatedOccurrences": 10,
    "unevaluatedOccurrences": 2,
    "evalLossDistribution": { "NO_CONCERN": 2, "INACCURACY": 2, "MISTAKE": 4, "BLUNDER": 2, "UNEVALUATED": 2 },
    "evalLossPercentages": { "NO_CONCERN": 20.0, "INACCURACY": 20.0, "MISTAKE": 40.0, "BLUNDER": 20.0 },
    "meanMistakeLoss": 1.1,
    "criticality": "MISTAKE",
    "timeControlDecisionStats": [
      { "timeControl": "RAPID", "occurrences": 12, "averageDecisionTimeMs": 125000, "decisionSeverity": "CRITICAL" }
    ],
    "playablePositionCount": 14,
    "results": { "wins": 4, "draws": 1, "losses": 5, "scoreRate": 45.0 },
    "formatBreakdown": { "RAPID": 12 }
  }
]
```

An **error** is an evaluated occurrence losing 0.30 pawns or more; `mistakeCount` counts them and `meanMistakeLoss` is
their mean in pawns, whose band is `criticality`. The list is ordered by `meanMistakeLoss`, highest first (both fields
`null` and last without an error), then `totalOccurrences` (more first), then `clusterId`. `rates` and
`evalLossPercentages` are percentages from 0 to 100, unrounded, of `evaluatedOccurrences`, and are `null` when nothing
is evaluated. `results` counts each game once, from the account's side, leaving out games without a usable result;
`scoreRate` is `null` when none is left. `representativeFen` is the first row of the positions endpoint.

The keys of `evalLossDistribution` and `evalLossPercentages`, a position's `mistakeSeverity` and a game analysis ply's
`weaknessSeverity` are all `EvaluationLossSeverity` values by evaluation loss in pawns: `NO_CONCERN` (below 0.30),
`INACCURACY` (0.30 to 0.80), `MISTAKE` (0.80 to 1.50), `BLUNDER` (1.50 or more) and `UNEVALUATED` (no evaluation).

### `GET /api/weaknesses/recurring/{clusterId}/positions`
The cluster's member positions, each with every time the account played it, newest first. Requires a session (`401`
otherwise) and that the caller is connected to the cluster's account (`403` otherwise).

- `404` when the cluster or the requested `accountId` does not exist.
- `404` with `error: "CLUSTER_SUPERSEDED"` when a rebuild replaced the cluster.

#### Query Parameters
- `clusterId` (UUID, path parameter, required)
- `page` (integer, default `0`) and `size` (integer 1 to 100, default `20`), paging positions
- `playableOnly` (boolean, default `false`): skip positions without an engine best move
- `accountId` (UUID, optional)

#### `200 OK`
```json
{
  "page": 0,
  "size": 20,
  "totalElements": 14,
  "totalPages": 1,
  "hasNext": false,
  "positions": [
    {
      "positionId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "fen": "r1bqkb1r/pp1p1ppp/2n1pn2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 1 6",
      "playerColor": "WHITE",
      "movePlayed": "f3",
      "targetMove": "Be3",
      "acceptableMoves": [{ "move": "Be3", "evalLoss": 0.0 }],
      "evalLoss": 0.9,
      "mistakeSeverity": "MISTAKE",
      "decisionTimeMs": 125000,
      "decisionSeverity": "CRITICAL",
      "timeControl": "RAPID",
      "gameId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "platformGameId": "https://www.chess.com/game/live/1001",
      "plyNumber": 11,
      "moveNumber": 6,
      "occurrenceCount": 1,
      "lastPlayedAt": "2026-11-01T18:00:00Z",
      "headlineBand": "MISTAKE",
      "occurrences": [
        {
          "gameId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
          "platformGameId": "https://www.chess.com/game/live/1001",
          "plyNumber": 11,
          "playedAt": "2026-11-01T18:00:00Z",
          "movePlayed": "f3",
          "evalLoss": 0.9,
          "severity": "MISTAKE"
        }
      ]
    }
  ]
}
```
The per-game fields of a row (`movePlayed`, `evalLoss`, `mistakeSeverity`, `gameId` and the rest) describe its newest
occurrence. `headlineBand` is the most severe band among the evaluated occurrences, or `null`. An undated occurrence
has `playedAt: null` and sorts last.

---

## Identity & Session (Issue #113)

The identity/session foundation adds a provider-neutral authenticated boundary
(#79 D1/D2/D7). Sessions are opaque, server-side, and cookie-based; only the
SHA-256 hash of the secret is persisted. See
[`docs/architecture/identity-and-session.md`](docs/architecture/identity-and-session.md)
for the full contract.

### Cookies

- **`CHESSPROBE_SESSION`** — the opaque session secret. `HttpOnly`, `Path=/`,
  `SameSite` and `Secure` are configurable (`chessprobe.auth.cookie.*`). Never
  readable by JavaScript and never returned in a response body.
- **`XSRF-TOKEN`** — the readable double-submit CSRF token, seeded on safe
  requests. Not `HttpOnly`. The SPA echoes it in the `X-XSRF-TOKEN` header on
  state-changing requests.

### CORS

Credentialed CORS (`Access-Control-Allow-Credentials: true`) is restricted to the
configured explicit origins (`http://localhost:3000`, `http://127.0.0.1:3000`).
Allowed request headers include `Content-Type` and `X-XSRF-TOKEN`.

## Local email/password authentication (Issue #276)

`AppUser` is the sole application identity. A `LocalCredential` is a one-to-one
password factor attached to that user and stores only an adaptive PBKDF2
password verifier; it has no email or provider identity field. Successful
registration and login issue the same opaque `CHESSPROBE_SESSION` cookie used by
the rest of the application. Passwords, hashes, session identifiers, and raw
session secrets are never returned.

Email canonicalization is exactly: trim leading/trailing Unicode whitespace,
then lowercase with `Locale.ROOT`. Provider-specific rewrites (including Gmail
dot or plus-address handling) are not performed. The canonical value is stored
on `AppUser` and is used for uniqueness, duplicate registration, and login.

### `POST /api/register`

Requires a matching `XSRF-TOKEN` cookie and `X-XSRF-TOKEN` header.

```json
{"email":" Alice@Example.COM ","password":"correct horse battery staple"}
```

`201 Created` returns `{ "userId": "...", "email": "alice@example.com" }` and
sets an HttpOnly session cookie. `409 REGISTRATION_CONFLICT` is returned when
the canonical email is already registered; validation failures are `400
VALIDATION_ERROR`; missing or mismatched CSRF is `403 CSRF_FAILED`.
Every registration attempt counts toward the rate limit below.

### `POST /api/login`

Uses the same CSRF contract and request shape. `200 OK` returns the safe user
summary and sets an opaque session cookie. Unknown email and wrong password
both return the identical `401` response:

```json
{"error":"INVALID_CREDENTIALS","details":["Invalid email or password"]}
```

Neither failure creates a session or reveals whether the email exists.

### Authentication rate limit (#862)

Login and registration are throttled in-process (no external store) per
canonical email and per client address (`remoteAddr`), each in a fixed window.
The client count includes every attempt; for login, the email count includes
failed attempts only. Emails longer than 254 characters are rejected with
`400 VALIDATION_ERROR`. Once a limit is exceeded, or the in-memory key table is
full, the endpoint returns `429` before any password hashing:

```json
{"error":"TOO_MANY_AUTH_ATTEMPTS","details":["Too many attempts; try again later"]}
```

Defaults: 5 attempts per email and 20 per client within 15 minutes, configured
by `chessprobe.auth.rate-limit.max-attempts-per-email`,
`max-attempts-per-client`, and `window`. A locked email does not block other
emails from the same client until the client limit is reached.

Known limitation (shortcut): the client key is the socket address, and
forwarded-for headers are not trusted. Behind a reverse proxy every user shares
the proxy's bucket, so the per-client limit becomes global; revisit before
deploying behind one.

## Current Session

Returns the current authenticated principal summary, or `401` when the session is
missing, expired, or revoked. Exposes no reusable credential.

- **Endpoint:** `GET /api/me`
- **Auth:** session cookie (optional)
- **CSRF:** not required (safe method)

### Responses
#### `200 OK`
```json
{
  "userId": "b1e5f2c0-0000-0000-0000-000000000000",
  "devPrincipal": false,
  "email": "player@example.com"
}
```

`email` is the signed-in user's canonical (lowercased) email, read by primary key
for the session's own user. A development principal has no email, so `email` is
`null` and the response is still `200`.

#### `401 Unauthorized`
```json
{
  "error": "UNAUTHENTICATED",
  "details": ["Authentication required"]
}
```

## Logout

Revokes the current session (idempotent) and clears the session cookie by
replaying its attributes with `Max-Age=0`.

- **Endpoint:** `POST /api/logout`
- **Auth:** session cookie (the raw secret is read from the cookie, never from the
  principal)
- **CSRF:** required (`X-XSRF-TOKEN` header must equal the `XSRF-TOKEN` cookie)

### Responses
- **`204 No Content`** — session revoked (or no session was present; still `204`).
- **`403 Forbidden`** — `{"error": "CSRF_FAILED", ...}` when the CSRF token is
  missing or does not match.

## Development Session (dev/local only)

Establishes a session through the shared identity/session path using a fixed
development principal. It is a fail-closed allowlist endpoint: present only under
the `{dev, local}` profile allowlist AND when `chessprobe.auth.dev-mode.enabled=true`
(default off). Under any other profile the endpoint is absent (`404`). If dev mode
is enabled outside the allowlist, application boot is aborted by a startup guard.

- **Endpoint:** `POST /api/dev/session`
- **CSRF:** required

### Responses
- **`200 OK`** — `CurrentUserResponse` plus a `Set-Cookie: CHESSPROBE_SESSION` (`HttpOnly`).
- **`404 Not Found`** — outside the `{dev, local}` allowlist or when dev mode is disabled.
- **`403 Forbidden`** — `{"error": "CSRF_FAILED", ...}`.
