# ChessProbe desktop shell

An Electron window around the ChessProbe backend. The shell starts the backend, waits until it is ready,
shows the page the backend serves at `http://127.0.0.1:<port>`, sends external links to the system browser
and stops the backend on quit. It contains no product logic and gives the page no API of its own (no preload
script, no IPC).

## Prerequisites

- JDK 21 or newer, with `JAVA_HOME` pointing at it (a full JDK: `jlink` builds the bundled runtime).
- Node.js 22.12 or newer.

## Build order

```sh
(cd ../backend && ./gradlew bootJar)   # backend/build/libs/*.jar
# build the frontend's desktop static export into ../frontend/out
npm install
npm run runtime    # jlink Java runtime     -> build/stage/runtime
npm run stage      # jar, UI, engine, licences -> build/stage (also needs JAVA_HOME)
npm run package    # installers for this OS, and the unpacked app -> release/
npm run smoke      # starts the unpacked app once and checks it comes up and shuts down
```

`npm run package:dir` builds only the unpacked app, unsigned, which is the quick way to check a change.
Packages are built for the machine's own architecture: the staged Java runtime is native to it. On macOS,
build arm64 and x64 on a machine (and JDK) of each kind.

`npm run stage` downloads the official Stockfish release pinned in `engine.lock.json` and refuses it unless
its SHA-256 matches. To update Stockfish, change the tag, asset names and checksums there, and replace
`licenses/Copying.txt` if its licence text changed.

Staging also writes:

- `engine/build-id.txt`, the name under which the backend files this engine's stored analyses:
  `<tag>-<first 16 hex digits of the pinned archive's SHA-256>` for an official release (for example
  `sf_19-a1f0e3bcc5a6927a`), or `custom-<first 16 hex digits of the file's SHA-256>` for a
  `CHESSPROBE_ENGINE_BINARY` build. The shell passes it on as `STOCKFISH_BUILD_ID`. It names the release
  rather than the file because signing the binary changes the file's hash without changing the engine.
- `licenses/THIRD-PARTY-NOTICES.md`, with the names of the Java libraries inside the backend jar appended
  (read with the JDK's `jar` tool). Their licences have not been audited yet, and the file says so.

## Smoke test

`npm run smoke` runs the unpacked app under `release/` (or the executable given as an argument) with
`--smoke-test` and a fresh temporary data directory. With that flag the shell starts normally, loads the
page, has the page itself fetch `/api/desktop/status`, then logs `smoke test passed` and exits 0. Any
start-up failure, or 120 seconds without a result, logs the reason and exits 1; no error dialog is shown.
The script also fails if any process of the app is still running 10 seconds later, and prints the end of
the log when it fails.

## Development

```sh
npm run build && npm run lint && npm test
npm start          # runs the shell against build/stage, or against the overrides below
```

| Variable | Used by | Meaning |
| --- | --- | --- |
| `JAVA_HOME` | `runtime` | The JDK whose `jlink` builds the runtime. |
| `CHESSPROBE_JLINK_EXTRA_MODULES` | `runtime` | Comma-separated modules to add to the runtime. |
| `JAVA_HOME` | `stage` | The JDK whose `jar` tool lists the libraries inside the backend jar. |
| `CHESSPROBE_ENGINE_BINARY` | `stage` | Use this Stockfish binary and download nothing. |
| `CHESSPROBE_TARGET_PLATFORM`, `CHESSPROBE_TARGET_ARCH` | `stage` | Fetch the engine for another target (`darwin`/`linux`/`win32`, `arm64`/`x64`). |
| `CHESSPROBE_DEV_JAVA` | shell, unpackaged only | `java` executable to use instead of the staged runtime. |
| `CHESSPROBE_DEV_JAR` | shell, unpackaged only | Backend jar to use instead of the staged one. |
| `CHESSPROBE_DEV_UI_DIR` | shell, unpackaged only | Static UI directory (contains `index.html`). |
| `CHESSPROBE_DEV_ENGINE` | shell, unpackaged only | Stockfish binary. No `STOCKFISH_BUILD_ID` is passed with it. |
| `CHESSPROBE_DEV_BACKEND_COMMAND` | shell, unpackaged only | JSON array that replaces the whole backend command, for example `["node","/abs/path/test/fixtures/fake-backend.mjs"]`. |
| `CHESS_PUBAPI_*` | shell | Forwarded to the backend unchanged (its import-source overrides, for automated tests). Nothing else of the shell's environment is, beyond a minimal set (`PATH`, home, temp, locale). |
| `CHESSPROBE_DESKTOP_DATA_DIR` | shell | Use this data directory and keep Electron's own profile in `<dir>/shell`. For automated runs. |

## How the shell and the backend talk

- **Settings** go to the backend by environment: `SPRING_PROFILES_ACTIVE=desktop`,
  `CHESSPROBE_DESKTOP_DATA_DIR`, `CHESSPROBE_DESKTOP_PORT`, `CHESSPROBE_DESKTOP_LAUNCH_SECRET` (new on every
  launch, never logged), `CHESSPROBE_DESKTOP_UI_DIR`, `CHESSPROBE_DESKTOP_WATCH_STDIN=true`, `STOCKFISH_PATH`
  and, when staging wrote one, `STOCKFISH_BUILD_ID`.
- **Ready**: the backend prints the line `CHESSPROBE_READY` on its standard output once it is listening. The
  shell waits up to 90 seconds for that line and sends nothing to the port before it: until the process the
  shell started has spoken on its own pipe, the port could belong to any local program, which must not
  receive the launch secret. After the line the shell reads `/api/desktop/status` once, with the cookie
  (retrying for at most 5 seconds), sets the cookie on the window and loads the page.
- **Failure**: a line starting with `CHESSPROBE_FATAL: ` on the backend's standard error is shown to the user
  if the backend exits before it is ready.
- **Stop**: the backend stops by itself when its standard input closes. The shell closes it on quit and
  force-kills the backend only if it has not exited after 10 seconds.

## Data and logs

The data directory holds the database and is always local, non-roaming storage:

| OS | Data directory |
| --- | --- |
| macOS | `~/Library/Application Support/ChessProbe` |
| Windows | `%LOCALAPPDATA%\ChessProbe` |
| Linux | `$XDG_DATA_HOME/ChessProbe`, or `~/.local/share/ChessProbe` |

The shell creates it readable by the user only. Logs are in `logs/` inside it: `logs/shell-backend.log`
holds the shell's own lines and everything the backend printed. A log larger than 5 MB is renamed to
`shell-backend.log.1` when the shell starts, replacing the previous one.

Electron's own profile (the page's saved state, caches, and `shell-config.json`) stays where Electron puts
it: the same directory on macOS, `%APPDATA%\ChessProbe` on Windows, and `$XDG_CONFIG_HOME/ChessProbe` or
`~/.config/ChessProbe` on Linux. `shell-config.json` keeps the port, which stays the same between launches
because the page's saved state belongs to that address. If the port is taken at launch, that launch alone
runs on another one (the page starts without its saved state that once) and the stored port is kept. The
page's saved state is written to disk every 3 seconds, so a crash loses at most that much.

## Not included yet

- Code signing and macOS notarisation. The configuration is ready for signing (hardened runtime,
  entitlements, nested binaries listed), but no certificate is configured and local builds are unsigned.
- Automatic updates.
- An application icon: packages use Electron's default icon.
- A licence audit of the Java libraries inside the backend jar.
- Windows and Linux packages, and the smoke test on them, have not been run by anyone yet.
