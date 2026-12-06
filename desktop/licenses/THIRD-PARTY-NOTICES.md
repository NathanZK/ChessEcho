# Third-party notices

ChessProbe's desktop package bundles the separately licensed programs and libraries below. Each remains
under its own licence; this file says where its licence text and source code are.

## Stockfish (chess engine)

- Bundled build: {{STOCKFISH_BUILD}}.
- Licence: GNU General Public License, version 3. The full text is in `Copying.txt` next to this file.
- It is installed as `engine/stockfish` (`stockfish.exe` on Windows) in the application's resources.
- Stockfish is a separate program. ChessProbe starts it as its own process and talks to it only through the
  text-based UCI protocol over that process's standard input and output; ChessProbe is not linked with it.
- Source code: <https://github.com/official-stockfish/Stockfish>, at the release tag named above. Releases:
  <https://github.com/official-stockfish/Stockfish/releases>.

## Java runtime (OpenJDK)

- A reduced OpenJDK runtime image built with `jlink`, in `runtime/` in the application's resources. Its
  exact version and vendor are in `runtime/release`.
- Licence: GNU General Public License, version 2, with the Classpath Exception. The licence and the
  additional notices of each included module are in `runtime/legal/`.
- Source code: <https://openjdk.org/>.

## Electron and Chromium

- The application window is Electron, which includes Chromium and Node.js.
- Licences: Electron is under the MIT licence; Chromium and its components are under BSD-style and other
  open-source licences.
- Electron's distribution ships the notice files `LICENSE.electron.txt` (Electron) and
  `LICENSES.chromium.html` (Chromium and everything it includes); they are included with the application.
- Source code: <https://github.com/electron/electron> and <https://www.chromium.org/>.

## SQLite and the Xerial SQLite JDBC driver

- Included inside the backend archive (`backend/chessprobe-backend.jar`, under `BOOT-INF/lib/`).
- SQLite is in the public domain: <https://www.sqlite.org/copyright.html>.
- The Xerial SQLite JDBC driver, which embeds SQLite, is under the Apache License, version 2.0. Its licence
  files are inside its jar. Source code: <https://github.com/xerial/sqlite-jdbc>.

## PostgreSQL JDBC driver

- Included inside the backend archive (`backend/chessprobe-backend.jar`, under `BOOT-INF/lib/`).
- Licence: BSD 2-Clause. Its licence file is inside its jar. Source code: <https://github.com/pgjdbc/pgjdbc>.
