# Randomized exploration (#967)

Seeded random exploration of the real application with [Gremlins.js](https://github.com/marmelab/gremlins.js),
from a route or from a checkpoint inside an existing journey walk. It complements the journey, unit and
integration tests and replaces none of them. It is not part of `npm run test:journeys` or of any CI check.

## Run a lane

From `frontend/`, with Docker running, the backend image built and the frontend built:

```bash
docker build -t chessprobe-backend:e2e ../backend   # once, and after backend changes
npm run build                                        # once, and after frontend changes
PROFILE=controls exploration/run.sh my-run route-import-4001
```

`run.sh` takes a run id and one or more lane ids (`lanes.ts`). For every lane it deletes and recreates the disposable
`chessecho-e2e` compose project (fresh database, Chess.com test double, depth-capped Stockfish), starts the test double
if it is not running, and refuses to start if port 3000 (or 8080/5432 outside that project) belongs to something else.

- `PROFILE=controls|default`: Gremlins' clicker aimed at visible enabled controls, or at any pixel. Default `controls`.
- `ACTIONS=150`: the budget, counted as attempted actions (an attempt that finds no target counts).
- `REPLAY_FROM=<run-id>`: replay that run's recorded trace of each lane instead of exploring.

Evidence goes to `exploration-results/<run-id>/<lane>/` (git-ignored): `summary.json`, `trace.jsonl` (every attempt,
with the target's DOM path and label), `events.jsonl` (API traffic, console and page errors, blocked requests),
screenshots after every burst, and `backend.txt`; Playwright traces are in `exploration-results/<run-id>/playwright/`.
`node exploration/summarize.mjs <run-id>...` prints one line per lane; `--replays <run-id> <replay-run-id>...` prints,
per lane, how many replays ran to the end, reproduced the same actions, the same failures, and both (complete).

`exploration/run.sh <run-id> fen-junk` replays a committed trace of the FEN defect (`fixtures/fen-junk`, criterion 7):
the lane must fail with the 400 on `/api/puzzles/attempt-count`. The trace is a scripted four-step reproduction recorded
through the harness (not a Gremlins trace), with DOM paths of the header; if the header's structure changes, record it
again. When the defect is fixed the check fails, and the planted equivalent in `faults.spec.ts` stands in for it.

## What fails a lane

A lane fails as an **application** failure on any 5xx or uncaught page error, an unexpected 4xx, a job reported
failed or unfinished (`FAILED`, `PARTLY_FAILED`, `ERROR`, `STOPPED`, `PARTLY_ANALYSED`, `PARTLY_ANALYZED`, even over a
200, or a started job read back that way afterwards), a retry action that does not clear its error, a blank or
still-loading view after 15 s, or an application that does not render cleanly when the start URL is loaded again after
the run (`oracles.ts`). Correct responses can be allowlisted in `ALLOWED`, each with its reason. Each finding names its
phase: a failure found by the reload after the run (`recovery`) was not reached by the exploration itself.

It fails as **infrastructure** when it cannot reach its start state or the backend stops answering during the run (an
endpoint that answered is then refused), and as **instrumentation** when the runner records no action or a page leaves
the application. Infrastructure failures are not application defects: rerun the lane. A lane that starts none of its
declared operations, or whose runner made attempts missing from the trace, is flagged.

Operations are counted from the requests that start them during exploration (not setup, not a harness retry) and
confirmed by reading the backend afterwards: the job or analysis status, and for a move (a training attempt stored with
outcome `SUBMITTED`) the position's attempt count, less the run's other attempts there. One started but not finished
when read back is flagged.

The harness acts on its own in one place: after each burst it presses every visible retry button once to check the
error clears (the puzzle's "Try again" after a wrong move is not one). Each press is a `harness` entry in the trace, and
the requests it starts are tagged `by: harness`; a replay presses retries itself and does not perform those entries.

A replay matches only when it ran to the end (start reached, no page left the application, no burst interrupted, the
backend kept answering). An entry whose target is not found within 2 s, or whose event could not be dispatched, is a
divergence; a navigation while waiting does not count as performed. A recorded miss found no target, so it has nothing
to compare (`notCompared`). A replayed move clicks the recorded squares on whatever puzzle is shown; it does not check
that it is the same puzzle.

`faults.spec.ts` injects one fault per rule and checks the lane reports it. It runs on the mocked API:

```bash
npx playwright test -c exploration faults.spec.ts
```

## Design limits

- Runners never press Sign out or Disconnect, never follow a link off the application, and every non-local
  request is aborted (`trace.ts`, `capture.ts`).
- Exploration runs in bursts of 25 attempts (burst seed `lane seed * 1000 + burst`). Every burst after the first starts
  from the lane's start URL when the page has left it or a dialog is open, so one view or dialog cannot hold the
  whole budget; restarts are recorded in the trace and replayed.
- The one domain action plays a random legal move on a practice board. There is no state model: rules look only for
  failure signals, and operations are confirmed by reading the backend afterwards (`operations.ts`).
- Gremlins sends synthetic mouse events only (no pointer, keyboard or drag events); `dblclick` sends no `click`.

## Why the first campaign reached so little (criterion 8)

The first campaign (Gremlins defaults, one long burst per lane) submitted no move, built no cluster, and never started an
import from `import:configured`:

- **Click markers absorbed clicks.** Gremlins' clicker draws a 40 px marker at each click for one second, without
  `pointer-events: none`. A later click near the same spot landed on the marker: in the checkpoint runs of the
  `controls` profile, about half of the clicks that hit a non-interactive `div` (84 of 176; 44 of 91 in the route runs)
  were at the exact coordinates of one of the previous 40 actions. Markers are now off (`showAction: null`).
- **The explorer left the start view and did not come back.** About three clicks in, it picked one of the 8 header
  tabs among 20 to 30 controls, and often ended in the board editor (about 130 controls) for the rest of the budget.
  On `import:configured`, Start Import was on screen, but the only default-profile events at its position were
  mousedown, dblclick and mousemove (no click), and `controls` never picked it before leaving. Bursts now restart from the start URL.
- **A move needs two right clicks in a row** (a piece, then a legal square), which random clicks did not produce. A
  seeded domain action now plays a random legal move on a practice board.
- **No lane started without clusters built**, so Build clusters was never offered. The `library:unbuilt` checkpoint
  starts before the walk builds them.

## Why the J04 checkpoint replay diverged (criterion 12)

Replaying J04 `my-games:analysis-ready` (seed 5201, `controls`) from its seed diverged at action 88, the first pick after
a header-tab click at action 87: same row, different column. Three more runs from the same seed also diverged from
each other, at action 56 or 111. Each time it was the first pick after a click on the Practice Puzzles tab, where one
run saw 14 candidate controls and the other 8. The `controls` profile picks from the controls rendered at that moment. When a click starts a navigation whose data
has not finished rendering, the same random draw selects a different element. The seed and Gremlins' random sequence
were the same in every run; rendering timing was not, and after a split the runs did not come back together: even the
start view, loaded again by a restart, offered different numbers of controls (185, 182, 175 or 172). A seed is
therefore not a reproduction. Replays now use the recorded trace (each target's DOM path and label) and report the
first divergence.
