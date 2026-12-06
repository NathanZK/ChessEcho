# ChessProbe ♟️

> Find not just what went wrong in a game — but what keeps going wrong across hundreds of them.

![ChessProbe demo](docs/assets/chessEcho_demo.gif)

**[Try the demo in your browser](https://nathanzk.github.io/ChessEcho/demo/)**: the real interface on sample data from made-up games, with no install and nothing to sign up for.

Traditional chess analysis tools show you every engine blunder across every game separately. ChessProbe takes a different approach: it finds **recurring board positions** where you repeatedly make sub-optimal decisions, analyzes them with Stockfish, and turns the highest-priority patterns into interactive personalized puzzles.

A single mistake may be accidental. A mistake you repeat across fifty games is a habit worth fixing.

---

## Why ChessProbe?

Most post-game analysis tools answer: *"What went wrong in this game?"*

ChessProbe answers: *"Which positions do I repeatedly reach, and where do I keep making weaker decisions?"*

The difference matters in practice. Suppose you reach a particular opening position 40 times over a year. You play Bf5 in 30 of those games, losing an average of 1.1 pawns each time. A standard analysis engine would show you 30 separate blunders. ChessProbe recognizes the same recurring decision and presents it as one weakness to fix.

The goal is to change habits, not to memorize engine lines.

---

## Features

### Header tabs

- **Weakness Library**: your recurring weaknesses as Structural and Dynamic clusters (CWTS Leiden), built on request with **Build clusters**. Inspect member positions with played vs. engine moves and evaluation loss, see each variation (signed in), and practise a weakness. **Analyze my games** starts engine analysis from here (and from Exact-Position Analysis).
- **Practice Puzzles**: the practice queue. It holds the member positions of your active cluster snapshots, weakness by weakness, most costly weakness first; when signed in, your practice schedule orders the positions inside each. **Prev Weakness** / **Next Weakness** move between weaknesses, and a missed puzzle comes back at the end of its weakness. Continuation exploration and blindfold training are built in.
- **My Games**: imported games with per-game analysis on request (**Analyze** / **View analysis**), mistake classification, **Practice this mistake**, similar positions for a move, and Chess.com links to the exact move.
- **Import Games**: Chess.com import with live progress, archive checkpointing and connected-account management. Importing stores games and positions only; it never runs engine analysis.
- **Progress** (signed in): every weakness and exact position you have practised, with your mistake rate in games before practice and since, its trend, and a **Practise** button per row.

Every practice entry (the tabs above and the tools below) opens one practice view with one judging rule: a move the position's stored data knows is judged at once; any other move goes to `GET /api/puzzles/evaluate-move`, which answers from stored engine analysis when it can and runs Stockfish otherwise. While it is asked, the board shows "Evaluating…".

### Explore / Tools

- **Exact-Position Analysis**: positions you reached repeatedly and keep losing evaluation in, filtered by colour, game phase, time control, mistake count and evaluation loss.
- **Decision Timing**: positions where you spent significant clock time, filtered by speed and minimum severity (signed in).
- **Similar Positions**: structurally and dynamically similar positions across your games.
- **Explore a position…**: a free board from any FEN or move sequence, with live Stockfish evaluation.

### Core Capabilities

- **Normalized 4-field FEN identification**: Piece placement, active side, castling rights, and en passant square.
- **Stockfish depth-16 evaluation**: Baseline evaluations and historical candidate assessments with global position-level reuse.
- **Recency-weighted and practical-evidence ranking**: Blends historical frequency, eval loss, recency decay, and empirical win-rate Wilson score intervals.
- **Connected Chess.com accounts & personal training history**: Multi-user session management with server-authoritative private training history.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Backend** | Kotlin 2.1.0, Spring Boot 3.5.14, Java 21 |
| **Database** | PostgreSQL 16, Flyway |
| **Chess engine** | Stockfish (subprocess, depth 16) |
| **Chess libraries** | chesslib 1.3.7 (PGN parsing & FEN generation), CWTS Leiden 1.3.0 (graph community clustering) |
| **Frontend** | Next.js 16.4.5, React 19, TypeScript 5 |
| **Board UI** | react-chessboard, chess.js |
| **Styling** | Tailwind CSS 4 |
| **Backend testing** | JUnit 5, Mockito, Testcontainers (PostgreSQL 16), PIT (mutation testing) |
| **Frontend testing** | Vitest, Testing Library, Playwright (deterministic user journeys) |
| **CI** | GitHub Actions |

---

## Getting Started

### Prerequisites

| Tool | Version |
|---|---|
| Java | 21 |
| Node.js | 20 |
| Docker + Docker Compose | any recent version |
| Stockfish | system installation (see below) |

### 1. Clone

```bash
git clone https://github.com/NathanZK/ChessEcho.git
cd ChessEcho
```

### 2. Install Stockfish

Stockfish must be installed separately and available on your system `PATH`.

**macOS:**
```bash
brew install stockfish
```

**Ubuntu / Debian:**
```bash
sudo apt install stockfish
```

Verify the installation:
```bash
stockfish
# Should print "Stockfish ..." and wait for UCI commands. Press Ctrl+C to exit.
```

### 3. Start the Database

```bash
make db-up
```

This starts a PostgreSQL 16 container (`chessprobe-postgres`) on port `5432` with:
- Database: `chessprobe`
- User: `chessprobe`
- Password: `chessprobe_pass`

Data is persisted in a named Docker volume, `postgres_data` prefixed with the Compose project name (for a checkout in `ChessEcho/`, `chessecho_postgres_data`).

### 4. Start the Backend

Running the backend requires the PostgreSQL database to be running first (`make db-up`).

**Option A — Run locally with Gradle (recommended for development)**

This is the standard inner loop for backend development, offering fast compilation, incremental builds, and IDE debugging. Requires Java 21 and Stockfish installed locally.

```bash
cd backend
CHESS_PUBAPI_USERNAME=your_chesscom_username \
CHESS_PUBAPI_CONTACT=your_email@example.com \
SPRING_DATASOURCE_URL=jdbc:postgresql://localhost:5432/chessprobe \
SPRING_DATASOURCE_USERNAME=chessprobe \
SPRING_DATASOURCE_PASSWORD=chessprobe_pass \
./gradlew bootRun
```

> **Note:** The [Chess.com PubAPI](https://support.chess.com/en/articles/9650547-what-is-the-pubapi-and-how-do-i-use-it) requires outbound API requests to declare a custom `User-Agent` header (`ChessProbe/1.0 (username: <username>; contact: <email>)`). Before running ChessProbe, set `CHESS_PUBAPI_USERNAME` to your operator Chess.com username (e.g., `your_chesscom_username`) and `CHESS_PUBAPI_CONTACT` to your contact email address.
>
> **Note:** The default `SPRING_DATASOURCE_URL` in `application.yml` points to `postgres:5432` (the Docker Compose hostname). When running the backend outside Docker, you must override the URL to `localhost:5432` as shown above.

**Option B — Docker (container workflow)**

Runs the backend inside Docker without requiring a local Java 21 JDK or Stockfish installation on the host.

`make up` starts PostgreSQL and the backend using the latest image published by `main` (`nathanzk/chessprobe-backend:latest`). It always pulls that image and never builds locally, so it does not reflect local working-tree changes:

```bash
make up          # pulls the latest published image and starts database + application
make app-up      # pulls the latest published image and starts the application (Compose starts PostgreSQL too)
```

To run your local source instead (useful for verifying container parity), build and run the local image, tagged `chess-probe`:

```bash
make up-local       # builds the image from local source, then starts database + application
make app-build      # only builds the local image (chess-probe)
make app-up-local   # starts the application from the already-built local image
```

> **Note:** The published image is built for **`linux/arm64` (Apple Silicon)** only. On other architectures, use `make up-local`.

The containerized backend calls the real Chess.com PubAPI and uses the Stockfish binary bundled in the image. Set `CHESS_PUBAPI_USERNAME` and `CHESS_PUBAPI_CONTACT` (see the PubAPI note above) in a `.env` file at the repository root; Docker Compose reads it automatically. The Chess.com test double and the depth-capped Stockfish in `scripts/test-double/` are used only by the real-backend journeys (see [Running Tests](#running-tests)).

To inspect container logs:

```bash
make app-logs          # follow application logs
make app-logs-static   # print last 50 application log lines
make db-logs           # follow database logs
```

To stop only the application container:

```bash
make app-down
```

**Option C — Run pre-built Docker image from Docker Hub (no local build)**

Runs the published backend container alongside PostgreSQL without needing to clone the source repository or build the image locally. This workflow pulls the pre-built `nathanzk/chessprobe-backend:latest` image via standalone `docker run` commands; it does not compile or reflect local working-tree code changes.

> **Note:** The pre-built Docker image (`nathanzk/chessprobe-backend:latest`) is published natively for **`linux/arm64` (Apple Silicon)**. If you are on a different architecture, use Option A (local Gradle) or Option B (local Docker build).

1. **Create a shared network:**
   Containers must share a user-defined network so the backend can resolve the database hostname (`chessprobe-postgres`) via Docker DNS:
   ```bash
   docker network create chessprobe-net
   ```

2. **Start PostgreSQL:**
   ```bash
   docker run -d \
     --name chessprobe-postgres \
     --network chessprobe-net \
     -p 5432:5432 \
     -e POSTGRES_DB=chessprobe \
     -e POSTGRES_USER=chessprobe \
     -e POSTGRES_PASSWORD=chessprobe_pass \
     -v postgres_data:/var/lib/postgresql/data \
     postgres:16-alpine
   ```

3. **Start the pre-built backend:**
   ```bash
   docker run -d \
     --name chessprobe-app \
     --network chessprobe-net \
     -p 8080:8080 \
     -e SPRING_DATASOURCE_URL=jdbc:postgresql://chessprobe-postgres:5432/chessprobe \
     -e SPRING_DATASOURCE_USERNAME=chessprobe \
     -e SPRING_DATASOURCE_PASSWORD=chessprobe_pass \
     -e STOCKFISH_PATH=stockfish \
     -e CHESS_PUBAPI_USERNAME=your_chesscom_username \
     -e CHESS_PUBAPI_CONTACT=your_email@example.com \
     nathanzk/chessprobe-backend:latest
   ```

4. **Inspect logs:**
   ```bash
   docker logs chessprobe-app -f
   ```

5. **Update to the latest published image:**
   ```bash
   docker pull nathanzk/chessprobe-backend:latest
   docker stop chessprobe-app && docker rm chessprobe-app
   # Re-run step 3
   ```

6. **Stop and tear down the standalone environment:**
   ```bash
   docker stop chessprobe-app chessprobe-postgres
   docker rm chessprobe-app chessprobe-postgres
   docker network rm chessprobe-net
   ```

The backend starts on **http://localhost:8080**.
Swagger UI is available at **http://localhost:8080/swagger-ui.html**.

### 5. Start the Frontend

```bash
cd frontend
npm ci
npm run dev
```

The frontend starts on **http://localhost:3000**.

By default, the frontend calls `http://localhost:8080/api`. To point it at a different backend, set:
```bash
NEXT_PUBLIC_API_URL=http://your-backend-host/api npm run dev
```

### Stop Everything

```bash
make down   # stops and removes both application and database containers
```

---

## Desktop Application

ChessProbe can also be built as an installed desktop application for one person: nothing else to install, data in a local file, no sign-in. It is the same backend and interface behind a small Electron shell, with SQLite in place of PostgreSQL. The web application above is unchanged by it.

```bash
cd backend && ./gradlew bootJar
cd frontend && npm ci && NEXT_PUBLIC_DESKTOP_MODE=true npm run build
cd desktop && npm ci && npm run runtime && npm run stage && npm run package
```

The installer for the current platform is written to `desktop/release`. Builds are unsigned and do not update themselves yet. How it works, what it trusts and how it is tested: [docs/architecture/desktop.md](docs/architecture/desktop.md); build options: [desktop/README.md](desktop/README.md).

## How It Works

```
Import Games: fetch Chess.com archives, replay each game (chesslib),
store positions and occurrences (4-field FEN hash). No engine work.
        ↓ (in the background, after the import completes)
Similarity preparation: Stockfish lines for each position, used by
Dynamic clusters and similar-position search
        ↓
"Analyze my games": Stockfish (depth 16) evaluates each of your positions
that has no stored analysis and has been reached 5+ times by one account
with one colour, and every move played there
        ↓
Exact-Position Analysis: positions where you repeatedly lose evaluation,
computed on request from occurrences and stored analysis
        ↓
"Build clusters": Structural and Dynamic clusters (relaxed MNN graph +
Leiden), saved as a new snapshot per build, ranked most costly first
        ↓
Practice Puzzles: the active snapshots' members, weakness by weakness
        ↓
Progress: mistake rate in your games before and since practice
```

### Why Recurring Positions?

Rather than collecting every individual engine blunder, ChessProbe focuses on positions you reach repeatedly. A single bad move in a game you will never see again is not worth drilling. A bad habit you repeat across 20 games is worth treating.

Filtering by recurrence means ChessProbe surfaces decisions you will likely encounter again — and gives you the opportunity to change the outcome.

### How Position Identity Is Defined

Two positions are considered identical only when all four of the following match:

- **Piece placement** — where every piece is on the board
- **Side to move** — whose turn it is
- **Castling rights** — which castling options remain available
- **En passant availability** — whether an en passant capture is currently legal

Move-order transpositions that produce legally identical positions are grouped together. Positions with the same piece placement but different castling rights are treated as distinct.

---

## Architecture

Work runs in separate lifecycles that share PostgreSQL and start Stockfish as a subprocess:

```mermaid
flowchart LR
    UI["Next.js frontend"]
    PubAPI["Chess.com PubAPI"]
    SF["Stockfish subprocess"]
    DB[("PostgreSQL")]

    subgraph Backend ["Spring Boot backend"]
        Import["Import job<br/>GameImportService"]
        Prep["Similarity preparation<br/>SimilarityPreparationService<br/>→ DynamicContinuationCoordinator"]
        Queue["Engine analysis, one job at a time per account<br/>AccountAnalysisQueue"]
        Clusters["Cluster builds<br/>RecurringWeaknessDiscoveryService"]
        Live["Live engine queries<br/>evaluate-move, similar positions"]
        Reads["Reads: weaknesses, puzzles,<br/>games, progress"]
    end

    UI -- "POST /api/games/import" --> Import
    PubAPI --> Import
    Import -- "after the job completes" --> Prep
    UI -- "POST /api/analysis/start<br/>POST /api/games/{id}/analyze" --> Queue
    UI -- "POST /api/weaknesses/recurring/discover" --> Clusters
    UI --> Live
    UI --> Reads
    Prep -.-> SF
    Queue -.-> SF
    Live -.-> SF
    Import --> DB
    Prep --> DB
    Queue --> DB
    Clusters --> DB
    Live -- "stored analysis first" --> DB
    Reads --> DB
```

### Components

**Next.js frontend** — `/` holds the five header tabs (Weakness Library, Practice Puzzles, My Games, Import Games, Progress) and the Explore / Tools menu (Exact-Position Analysis, Decision Timing, Similar Positions, Explore a position…), plus separate `/login` and `/register` routes. Every practice entry opens `PracticePuzzlesView`, laid out by `PracticeWorkspace` (board left, panel right), which the game analysis page also uses. Tab state is reflected in the URL hash and browser storage; session identity remains server-authoritative. See the [frontend architecture guide](docs/architecture/frontend.md).

**Kotlin/Spring Boot backend** — game import from Chess.com's public API, PGN parsing, position detection, engine analysis, weakness ranking, cluster builds and the practice queue. Runs on port 8080. See the [backend architecture guide](docs/architecture/backend-architecture.md).

**PostgreSQL** — stores users and sessions, chess accounts, imported games, positions and occurrences, engine analysis, import jobs, cluster snapshots, stored continuations and training attempts. Schema is managed by one clean `V1__baseline.sql` migration; see [`docs/engineering/repository-conventions.md`](docs/engineering/repository-conventions.md) for the pre-deployment default this reflects and when it no longer applies.

Imported games and position occurrences belong to a `ChessAccount` and are shared account data, not data owned by the user who imported them. Engine analysis is shared by position, while weakness ranking is calculated for the selected account.

**Import job** — `POST /api/games/import` creates a job and runs it asynchronously; the page polls `GET /api/jobs/{id}`. Progress is checkpointed after each archive. The job stores games, positions and occurrences and never starts engine analysis. Once it completes, `SimilarityPreparationService` queues the account's positions on `DynamicContinuationCoordinator`, which computes their Stockfish continuations in the background, only while no engine permit is held. Authenticated imports require the caller's explicit current connection; guests import by username. A second start for an account with an active import adopts that job.

**Engine analysis on request** — **Analyze my games** (`POST /api/analysis/start`) analyses the account's positions that have no stored analysis and have been reached at least 5 times by one account with one colour (yours or another account's: positions are shared); **Analyze** on a game (`POST /api/games/{id}/analyze`) analyses every half-move of that game. Both run on `AccountAnalysisQueue`: one job at a time per account, in submission order, held only in memory (a restart drops queued work). Stockfish runs at depth 16 and stores the baseline evaluation and the evaluation of each move played.

**Global engine-analysis reuse** — engine analysis is stored at the position level, not the user level. If two users have reached the same position, Stockfish runs once and the result is shared.

**On-demand weakness calculation** — the exact-position weakness list is computed per request by joining position occurrences, engine analysis and per-move evaluations.

### Domain Model

```
ChessAccount
    │
    │ (via Game)
    ▼
PositionOccurrence ──── Position ──── EngineAnalysis
                                           │
                                      MoveEvaluation

UserPositionStats   (aggregated reach counts per account/position/color)
```

---

## How Weakness Detection Works

1. **Every imported game is replayed move-by-move.** For each move the target player makes, a record is created linking the player's account, the board position, the move played, and the source game.

2. **Positions are normalized to a 4-field FEN hash** (SHA-256 of piece placement + side to move + castling rights + en passant). Transpositions producing legally identical states are grouped.

3. **Occurrence counts are tracked per account and per color separately.** A position reached 4 times as White and 4 times as Black produces 4 White occurrences and 4 Black occurrences — not 8 combined.

4. **Positions reaching the occurrence threshold become Stockfish analysis candidates.** The default threshold is 5. When you start analysis (**Analyze my games**), Stockfish evaluates the baseline position and every historical move played from it.

5. **Eval loss is computed per move.** For each historical move, the difference between the engine's best-move evaluation and the evaluation of the move actually played is stored in pawns.

6. **Weaknesses are aggregated and ranked.** A weakness surfaces when, for a given account and position, the number of qualifying mistakes meets `minMistakeCount`. Priority is weighted by recency:

   ```
   weight   = max(0.1, 1.0 − (daysSinceGame / 365))
   priority = sum(evalLoss × weight) × (mistakeCount / evaluated occurrences)
   ```

   A mistake made this week weighs more than one made a year ago. The Exact-Position list is ordered by average loss, not by priority. Practice Puzzles come from your Structural and Dynamic clusters, most costly cluster first, and when signed in your puzzle schedule orders the positions inside each.

### Important Limitation: Exact Position Matching

Weakness detection starts from **exact recurring positions**: games where the identical board state was reached. The Weakness Library then groups positions that share board-structure tokens (Structural) or engine-line tokens (Dynamic), but it does not name a strategic theme.

It does not recognize abstract patterns such as:
- *"You frequently push pawns in front of your castled king"*
- *"You tend to exchange your fianchettoed bishop too early"*

These are future research directions. The current system identifies concrete, frequently occurring board states where the player's historical move choices are demonstrably weaker than the engine's recommendation.

---

## Current Status

ChessProbe is a **functional MVP**. The core pipeline works end-to-end:

**Import → Analyze my games → Weakness Library → Practice → Progress**

---

An important finding from testing the system:

> **Engine evaluation loss does not always correspond to a genuine player weakness.** Intentional opening experiments, unusual repertoire choices, or positions where the engine's preferred move is objectively correct but rarely played at the human level can all surface as apparent weaknesses. By default, the weakness ranking reflects objective evaluation loss, not a judgment about whether a move was actually a mistake in context.

This is a known open problem in the design — not a bug — and is an active area of improvement. The configurable `minEvalLoss` and `minMistakeCount` thresholds provide partial control but cannot fully eliminate false positives.

### Practical-Evidence Ranking (Enabled by Default)

Practical evidence ranking adjusts `recommendationPriority` using historical game outcomes reaching a position, leaving the underlying objective `priority` and engine evaluations unchanged. It applies a conservative Bernoulli Wilson score interval over distinct games ($N \ge 5$) against a fixed score rate baseline ($0.50 \pm 0.10$):
- **POOR** ($p^+ \le 0.40$): Increases recommendation priority by **+25%** ($\times 1.25$).
- **SUCCESSFUL** ($p^- \ge 0.60$): Reduces recommendation priority by **-25%** ($\times 0.75$).
- **Inconclusive** ($N < 5$ or interval spans threshold): Priority remains unchanged.

Recommendation priority is reported with each weakness; no list is ordered by it. To turn practical ranking off, set `CHESS_WEAKNESS_PRACTICAL_RANKING_ENABLED=false` in the environment or `.env` file and restart the backend; stored data is unchanged. For the full mathematical derivations, z-score calibration, and parameter specifications, see the [Practical Weakness Prioritization Specification](docs/architecture/practical-weakness-prioritization.md).

---

## Known Limitations

- **Optional authentication.** Guests can import and read shared Chess.com data by username regardless of connection state. Multiple users may connect the same Chess.com account, while each user may have only one active connection. Authenticated imports and personal Progress require the caller's explicit current connection; personal training history survives disconnect and is available again after reconnect.
- **Chess.com only.** Lichess is not currently implemented.
- **Engine analysis can take several minutes for large histories.** Each qualifying position needs its own search; a new Stockfish process is started per search, and engine work shares a small permit pool (`chess.similarity.dynamic.max-concurrent-sessions`, default 2).
- **Analysis queue is in memory.** A backend restart drops queued and running analysis; start it again.
- **Exact positions first.** Weaknesses are identified from identical recurring board states; clusters group them by shared tokens, not by named chess concepts.
- **Desktop only.** The interface is built for windows 1280 px wide and wider.
- **Intentional or unusual opening choices can produce false positives.** Evaluation loss does not always mean a recurring mistake by human standards.
- **No opening name classification.** Weakness positions are not currently labeled with ECO codes or opening names.
- **Position Progress requires authentication.** The header's **Progress** tab lists practised weaknesses and exact positions; guests must sign in to view personal progress.

---

## Running Tests

### Backend

```bash
cd backend
./gradlew test                     # run all tests (needs Docker)
./gradlew ktlintCheck              # lint
./gradlew detektMain detektTest    # static analysis
./gradlew ktlintFormat             # auto-format
```

The integration tests (those extending `AbstractIntegrationTest` and the PostgreSQL-specific ones) start PostgreSQL 16 through Testcontainers, so Docker must be running; the remaining Spring tests use H2 in memory. Tests that need a real Stockfish binary are skipped when none is on `PATH`.

`./gradlew sqliteTest` runs the same database-backed integration tests on SQLite, the desktop build's engine, with the configuration that ships; it needs no Docker.

### Frontend

```bash
cd frontend
npm run test             # vitest run (unit and component suites)
npx tsc --noEmit         # type-check
npm run lint             # eslint
npm run build            # production build
npx playwright install chromium   # once, before the journeys
CI=1 npm run test:journeys   # Playwright user journeys (mocked backend) on the build above, as CI runs them
```

### Real-backend journeys

`npm run test:e2e:docker` runs the happy-path journeys (`@real`) against a real backend that imports synthetic games from a Chess.com test double and uses a depth-capped Stockfish. It needs ports 5432, 8080, 8085 and 3000 free (`make down` stops the development stack). From the repository root:

```bash
make app-build                       # local backend image, tagged chess-probe
node scripts/test-double/server.js & # Chess.com test double on port 8085
until curl -s http://localhost:8085/health > /dev/null; do sleep 0.5; done
CHESSPROBE_IMAGE=chess-probe docker compose -p chessecho-e2e -f docker-compose.yml -f docker-compose.e2e.yml up -d postgres app
until curl -s http://localhost:8080/api/me > /dev/null; do sleep 1; done
cd frontend && npm run build && npm run test:e2e:docker
cd .. && docker compose -p chessecho-e2e down -v   # then stop the test double (kill %1)
```

---

## API Overview

Backend responsibilities and implementation-level endpoint traces are documented in [`docs/architecture/backend-architecture.md`](docs/architecture/backend-architecture.md). Full API details are documented in [`API_CONTRACT.md`](./API_CONTRACT.md). A Swagger UI is available at **http://localhost:8080/swagger-ui.html** when the backend is running.

A source-derived reference of endpoints, request/response types, error codes and the database schema is generated into [`docs/generated/`](docs/generated/README.md) by `node scripts/generate-docs.mjs`; that page also describes the CI drift check, the GitHub Pages publishing and the repository settings they need.

The main flow, in order (signed-in callers name an `accountId` they are connected to; guests name a Chess.com `username`):

| Step | Endpoint |
|---|---|
| Connect a Chess.com account (signed in) | `POST /api/accounts` |
| Start an import (202 with a `jobId`; an active import for the account is adopted) | `POST /api/games/import` |
| Poll the import | `GET /api/jobs/{jobId}` |
| Start or join account analysis; read its progress | `POST /api/analysis/start`, `GET /api/analysis/status` |
| Exact-position weaknesses and the times you reached one | `GET /api/positions/weaknesses`, `GET /api/positions/{positionId}/occurrences` |
| Build clusters; list them | `POST /api/weaknesses/recurring/discover`, `GET /api/weaknesses/recurring` |
| The practice queue | `GET /api/puzzles` |
| Judge a move | `GET /api/puzzles/evaluate-move` |
| Record an attempt | `POST /api/puzzles/attempt` |
| Imported games; analyse one | `GET /api/games`, `POST /api/games/{id}/analyze`, `GET /api/games/{id}/analysis` |
| Progress (signed in) | `GET /api/progress/weaknesses`, `GET /api/progress/positions` |

The `POST` endpoints above require the CSRF header.

---

## Design Principles

**Analyze patterns, not individual games.** A single mistake is noise. A mistake repeated across dozens of games reveals a habit.

**Separate chess knowledge from player behavior.** Stockfish evaluation is objective and shared globally. Player weaknesses are personal and computed per account.

**Store facts, compute insights.** The system stores raw positions, moves, and engine evaluations. Derived statistics — priority, weakness ranking, acceptable alternatives — are computed from those facts on request.

**Improve decisions, not engine imitation.** The goal is not to memorize engine moves. The goal is to recognize recurring situations and make stronger decisions from them.
