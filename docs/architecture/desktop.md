# Desktop application

ChessProbe runs in two ways from one codebase:

- **Web application** (unchanged): the Next.js server and the Spring Boot backend run separately, the backend
  uses PostgreSQL, and users register and sign in.
- **Desktop application**: an installed program for one person on one machine. It needs nothing else
  installed, keeps its data in a local file, and has no sign-in.

This page describes the desktop build: what it is made of, the rules that keep it from leaking into the web
application, and how to build and test it.

## Shape

```mermaid
flowchart LR
    Shell["Desktop shell (Electron, desktop/)<br/>window only, no product logic"]
    Backend["Backend (same jar as the web application)<br/>profile desktop: serves the interface and /api<br/>on 127.0.0.1"]
    DB[("SQLite file<br/>in the user's data directory")]
    SF["Stockfish<br/>bundled, separate program"]
    Shell -- "starts it, then shows http://127.0.0.1:port" --> Backend
    Backend --> DB
    Backend -- "UCI over pipes" --> SF
```

Four rules:

1. **The backend is the application.** Under the `desktop` profile it serves the exported interface and the
   API from one origin, owns the data directory, and stops itself when its launcher goes away.
2. **The shell is replaceable.** It holds no product logic and the interface never calls it. The interface is
   an ordinary web page; it runs the same in a browser pointed at the backend.
3. **Desktop behaviour is switched on, not woven in.** It lives in `com.chessprobe.desktop` behind the
   `desktop` profile or the `chessprobe.database.engine=sqlite` property, in `desktop/`, and behind the
   frontend's `NEXT_PUBLIC_DESKTOP_MODE` build flag. With none of them set the web application behaves as
   before. Shared code knows about the second database engine in exactly two places: the set of engines
   whose `ON CONFLICT` takes a conflict target (`CONFLICT_SAFE_DATABASES`, a check that already existed for
   H2), and the recognition of a lost race in `EngineAnalysisService`.
4. **Nothing for the user to manage.** No database server, no port to choose, no account.

## What the shell does

`desktop/src/main.ts` and the modules beside it:

- choose a port (stable per install, because the page's saved state is scoped to the port) and a random
  per-launch secret;
- start the bundled Java runtime with the backend jar, keeping the child's standard input open;
- wait for the line `CHESSPROBE_READY` on the child's standard output. Only then is the secret sent anywhere:
  a line on that pipe can only come from the process the shell started, whereas a TCP port could be answered
  by another program that took it first;
- set the launch-secret cookie on the window's session and load `http://127.0.0.1:<port>/`;
- open links to other sites in the system browser and refuse every other navigation;
- on quit, close the child's standard input, wait, then force-kill.

## What the backend does under `desktop`

| Concern | Behaviour | Where |
|---|---|---|
| Data directory | `chessprobe.desktop.data-dir`, else the per-user directory of the operating system (the local profile on Windows); made owner-only at every start; holds `chessprobe.db`, `logs/`, `backups/` | `DesktopEnvironmentPostProcessor`, `DesktopPaths` |
| One instance | Exclusive lock on `chessprobe.lock`; a second process exits with a message and never opens the database | `DesktopEnvironmentPostProcessor` |
| Launcher gone | Exits when standard input reaches end of file (`chessprobe.desktop.watch-stdin=true`), so a crashed or killed shell leaves no backend behind. Stockfish exits the same way when the backend goes | `DesktopEnvironmentPostProcessor` |
| Network exposure | Bound to `127.0.0.1`; requests with a foreign `Host` or `Origin` are refused; everything routed under `/api` requires the launch secret; no CORS; no registration or password sign-in; API documentation endpoints off; responses cannot be framed | `application-desktop.yml`, `DesktopRequestGuardFilter`, `DesktopApiGuardInterceptor` |
| Sign-in | One local user (identity `desktop-local` / `local-user`), signed in on the first request; the existing session and CSRF machinery is unchanged | `DesktopSessionInterceptor` |
| Interface | Static export from `chessprobe.desktop.ui-dir`; hashed assets immutable, pages revalidated | `DesktopWebConfig` |
| Readiness and engine | Prints `CHESSPROBE_READY` when start-up has finished; `GET /api/desktop/status` reports the result of starting the engine once, in words | `DesktopStartup`, `DesktopStatusController` |
| Interrupted work | Import jobs left running by a previous process are released at start-up and resumed by the normal recovery sweep within seconds | `DesktopStartup`, `application-desktop.yml` |
| Upgrades | See "Upgrading a user's data" below | `DesktopMigration` |
| Start-up failures | One line on standard error, `CHESSPROBE_FATAL: <message for the user>`, which the shell shows | `DesktopFailureReporter` |

Settings the shell passes by environment: `SPRING_PROFILES_ACTIVE=desktop`, `CHESSPROBE_DESKTOP_DATA_DIR`,
`CHESSPROBE_DESKTOP_PORT`, `CHESSPROBE_DESKTOP_LAUNCH_SECRET`, `CHESSPROBE_DESKTOP_UI_DIR`,
`CHESSPROBE_DESKTOP_WATCH_STDIN`, `STOCKFISH_PATH`, `STOCKFISH_BUILD_ID`. Secrets are never passed as
command-line arguments.

### Who is trusted

The threat is a web page in the user's ordinary browser, or another device on the network, reaching the local
server. Loopback binding stops other devices. The `Host` check stops DNS rebinding, the `Origin` check stops
cross-site requests, and the launch secret means that even a same-machine browser cannot use the API.

The secret is checked by a Spring MVC interceptor, not a servlet filter, on purpose: a filter sees the URL as
the client wrote it, and `/%61pi/me` or `/api;x/me` do not look like `/api/` there although Spring routes both
to the API. The interceptor is matched against the same parsed path as the controllers, and a test asserts
that every controller lives under `/api`.

Programs running as the same operating-system user can read the data directory directly and are not defended
against.

## Two database engines

The web application uses PostgreSQL. The desktop build uses SQLite, because a database server bundled into a
consumer application fails on users' machines in ways tests cannot see (service accounts, antivirus, paths,
major-version upgrades), while SQLite is a file.

Carrying two engines has a cost, kept small by these rules:

- **Two sets of migrations, checked against each other.** `db/migration` (PostgreSQL) and `db/sqlite`
  describe the same schema. `BaselineParityTest` reads every migration of both and fails when they differ in
  a table, a column or its nullability or default, a foreign key or its delete rule, a CHECK, a unique
  constraint, an index's uniqueness, columns or condition, or a trigger. **Every schema change goes into
  both.**
- **One set of SQL.** Native statements are written once, in SQL both engines accept. Where PostgreSQL needs
  something SQLite lacks, SQLite is adapted below Hibernate (`SqliteCompatibility.kt`): `gen_random_uuid()`
  and `now()` are registered as functions, and `CAST(? AS uuid)` is removed. PostgreSQL never sees altered
  SQL. Spellings that would not fail on SQLite but mean something else (`CURRENT_TIMESTAMP`, other casts to
  `uuid`) are refused: by `NativeSqlPortabilityTest` in the source, and by the adapter at run time.
- **The same tests on both.** `./gradlew test` runs the database-backed integration tests on PostgreSQL;
  `./gradlew sqliteTest` runs the same classes on SQLite with the datasource configuration that ships.
  Tests that observe PostgreSQL internals are tagged `postgres-only`.

How SQLite differs, and what is done about it:

| Difference | Handling |
|---|---|
| One writer at a time; a transaction that reads then writes fails at once if another committed in between | Transactions marked `readOnly` use a read pool; all others take the write lock when they begin and wait up to 30 s (`SqliteDataSourceConfig`). Hibernate releases its connection after each transaction so a request never writes on a read connection |
| No isolation levels | Requested levels are accepted; SQLite's single level is at least as strict (`SqliteJpaDialect`) |
| A constraint failure is not reported as one by the stock dialect | `ChessProbeSqliteDialect` reports it, so the code that treats a unique violation as a lost race works unchanged |
| No UUID or timestamp types | Ids are lower-case text, checked for form; instants are integer epoch milliseconds, including column defaults |
| A non-integer primary key may be NULL unless told otherwise | Every primary key says `NOT NULL` |
| Regex checks, `NULLS NOT DISTINCT`, PL/pgSQL | Rewritten in the SQLite baseline with `GLOB`, an expression index and an inline trigger |
| `VARCHAR(n)` lengths are not enforced | The application validates lengths |
| A constraint cannot be altered in place | A migration that changes one rebuilds the table; see below for why that is safe |
| `NULL` sorts first where PostgreSQL sorts it last, and timestamps keep milliseconds where PostgreSQL keeps microseconds | Known and accepted: an ordering that must be identical on both names its `NULLS` rule |

Measured on one machine with a synthetic 2,000-game archive: the import took 8 s on SQLite, and a practice
write made during it waited a median of 53 ms and at most 205 ms, with no failures.

### Upgrading a user's data

A desktop install holds the user's only copy of their data, so `DesktopMigration` replaces Flyway's plain
`migrate()`:

- A database last written by a newer ChessProbe is refused, untouched.
- A database whose applied migrations do not match this version's files is refused, untouched, with a message
  that says so. **From the first desktop release, the files under `db/sqlite` are frozen**: schema changes
  are new, additive migrations there, even while the PostgreSQL baseline is still rewritten in place. Until
  then both baselines follow the pre-deployment convention.
- Before an existing database is upgraded, a consistent copy is written to `backups/` (the newest five are
  kept).
- Migrations run on their own connection with foreign-key enforcement off, and the whole database is checked
  for dangling references afterwards. With enforcement on, the table rebuild SQLite needs for a constraint
  change would cascade-delete every row referring to the rebuilt table, inside a migration that reports
  success.
- If the upgrade fails or leaves a dangling reference, the database is restored from the copy and start-up
  stops with a message saying so.

## Building, running and testing

Prerequisites: JDK 21 and Node 22.

```bash
cd backend && ./gradlew bootJar
cd frontend && npm ci && NEXT_PUBLIC_DESKTOP_MODE=true npm run build
cd desktop && npm ci && npm run runtime && npm run stage && npm run package
```

`npm run stage` collects the jar, the exported interface, the Java runtime, the engine and the licence notices
under `desktop/build/stage`; `npm run package` produces the installer for the current platform under
`desktop/release`. See `desktop/README.md` for the options.

To run the desktop backend without the shell, for development:

```bash
SPRING_PROFILES_ACTIVE=desktop \
CHESSPROBE_DESKTOP_DATA_DIR=/tmp/chessprobe-dev \
CHESSPROBE_DESKTOP_LAUNCH_SECRET=$(openssl rand -hex 32) \
CHESSPROBE_DESKTOP_UI_DIR=$PWD/frontend/out \
java -jar backend/build/libs/chessprobe-0.0.1-SNAPSHOT.jar
```

A browser then needs the `CHESSPROBE_LAUNCH` cookie set to the same secret for `/api` to answer.

Tests:

| What | Command |
|---|---|
| Desktop runtime (request guard, session, static serving, migration safety, schema parity) | `cd backend && ./gradlew test --tests 'com.chessprobe.desktop.*'` |
| The database-backed integration tests on SQLite | `cd backend && ./gradlew sqliteTest` |
| The shell | `cd desktop && npm test` |
| The packaged application starts and stops cleanly | `cd desktop && npm run smoke` |
| The user journeys in the packaged application, with the real engine | `cd frontend && npm run test:desktop` |

The journey suite (`frontend/journeys/desktop`) drives the packaged application's own window: first launch,
import, My Games, the Weakness Library, practice, line exploration, decision timing, similar positions,
explore a position, exact-position analysis and progress, then a restart on the same data, a second copy, a
shell killed during analysis and during an import, an import with no network, and a missing engine.

## Not included yet

- Code signing and notarisation (macOS Gatekeeper and Windows SmartScreen will warn about unsigned builds).
- Automatic updates.
- Builds verified on Windows and Linux: the packaging configuration and CI job cover them, but only the macOS
  (Apple silicon) build has been built, run and tested.
- A complete third-party licence audit of the bundled Java libraries.

Known limits of the current build:

- With the engine missing, a standing notice says analysis is unavailable, but starting an analysis ends
  without its own message.
- If the shell is force-killed within a few seconds of starting an import, the import still completes, but
  the Import page may not show it as the one in progress on the next launch.
- A session-carrying API request opens a short write transaction (the sliding session expiry), so it waits
  behind a long-running write.
