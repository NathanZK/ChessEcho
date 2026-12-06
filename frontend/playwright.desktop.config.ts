import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

/*
 * The journeys run through the window of the packaged desktop application (journeys/desktop): the real backend,
 * the bundled Java runtime and the bundled engine. There is no web server and no browser: the fixture in
 * journeys/desktop/app.ts starts the application itself.
 *
 *   npm run test:desktop
 *
 * CHESSPROBE_DESKTOP_APP names the application's executable; without it the unpacked build under
 * ../desktop/release is used. Only the macOS arm64 build has been run; the other paths are untested.
 */

const UNPACKED: Partial<Record<NodeJS.Platform, string>> = {
  darwin: `mac${process.arch === 'arm64' ? '-arm64' : ''}/ChessProbe.app/Contents/MacOS/ChessProbe`,
  win32: 'win-unpacked/ChessProbe.exe',
  linux: 'linux-unpacked/chessprobe',
};

/** A port nothing listens on, asked of the operating system in a child process because a config cannot wait. */
function freePort(): string {
  const script = "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})";
  return execFileSync(process.execPath, ['-e', script]).toString().trim();
}

// Chosen once by the runner; its workers inherit the environment and so see the same values.
process.env.JOURNEY_BACKEND = 'desktop';
process.env.CHESSPROBE_DESKTOP_APP ||= resolve(__dirname, '../desktop/release', UNPACKED[process.platform] ?? '');
process.env.CHESSPROBE_DESKTOP_E2E_PORT ||= freePort();
// journeys/support/journeyEnv.ts reads this when it is imported, so it is set here, before any test file loads.
process.env.E2E_API_BASE = `http://127.0.0.1:${process.env.CHESSPROBE_DESKTOP_E2E_PORT}/api`;

if (!existsSync(process.env.CHESSPROBE_DESKTOP_APP)) {
  throw new Error(`No desktop application at ${process.env.CHESSPROBE_DESKTOP_APP}. Build it (desktop/README.md) or set CHESSPROBE_DESKTOP_APP.`);
}

export default defineConfig({
  testDir: './journeys/desktop',
  testMatch: /.*\.spec\.ts$/,
  // One installation and one local user, used in order: nothing runs in parallel.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // The real engine analyses at its real depth; a step can take minutes.
  timeout: 900_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  // Not ./test-results: the web journey run empties that folder when it starts, also while this run is going.
  outputDir: './journeys/artifacts/desktop',
  use: {
    actionTimeout: 15_000,
    // The window is not a Playwright browser page, so the fixture records the trace and the screenshot itself.
    trace: 'off',
    screenshot: 'off',
  },
});
