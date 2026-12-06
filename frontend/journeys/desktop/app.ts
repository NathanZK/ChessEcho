import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { _electron, type BrowserContext, type ElectronApplication, expect, type Page, test as base } from '@playwright/test';

/*
 * Runs the packaged desktop application for the journeys in this folder (playwright.desktop.config.ts).
 *
 * One installation for the whole run: a fresh data directory, a port chosen before the launch (so the address is
 * known), and the Chess.com test double as the only import source. The application is the real one: its window,
 * its backend on the bundled Java runtime and its bundled engine. Nothing is mocked.
 *
 * The window is an Electron window, not a Playwright browser page, so three things are adapted on the page the
 * tests get, without changing what the application does:
 *   - `page.goto('/#import')` gets the application's address in front (an Electron context has no baseURL), and
 *     loads the page anew. The shared walks (journeys/happy) are written for a test that starts on a new browser
 *     page, where `goto` loads the application; in the one window of this run it would only change the tab of a
 *     page that is already open, and the requests a walk waits for would never be made;
 *   - `page.context().cookies()` and `.request` are answered from inside the page. The window lives in the shell's
 *     own session partition, which Playwright's context cannot read: its cookie list is empty and its own requests
 *     carry no launch secret, so the backend rightly refuses them (403). `journeyEnv.api()` uses both;
 *   - the trace and the failure screenshot are recorded here, since Playwright only does that for its own browsers.
 */

export const APP_EXECUTABLE = process.env.CHESSPROBE_DESKTOP_APP ?? '';
export const ORIGIN = `http://127.0.0.1:${process.env.CHESSPROBE_DESKTOP_E2E_PORT}`;
const REPOSITORY = resolve(__dirname, '../../..');
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The folder every program of an installation lives in: the `.app` bundle on macOS, the executable's folder elsewhere. */
export function installRoot(executable: string): string {
  return process.platform === 'darwin' ? resolve(executable, '../../..') : dirname(executable);
}

type Proc = { pid: number; rssKb: number; command: string };

/** Every running program of the installation at `root` (shell, helpers, bundled Java, bundled engine), by its own path. */
export function appProcesses(root: string): Proc[] {
  // Windows is untested: only the macOS build has been run.
  const listing =
    process.platform === 'win32'
      ? execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $([int]($_.WorkingSetSize / 1kb)) $($_.ExecutablePath)" }'])
      : execFileSync('ps', ['-axo', 'pid=,rss=,command=']);
  return listing
    .toString()
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter((match): match is RegExpMatchArray => !!match && match[3].startsWith(root + sep))
    .map((match) => ({ pid: Number(match[1]), rssKb: Number(match[2]), command: match[3] }));
}

const describeProcesses = (processes: Proc[]) => processes.map((p) => `${p.pid} ${p.command.slice(0, 160)}`).join('\n');

/** Waits until no program of the installation is left and answers how long that took; fails with the survivors. */
export async function expectNoProcesses(root: string, withinMs: number): Promise<number> {
  const started = Date.now();
  for (;;) {
    const left = appProcesses(root);
    if (left.length === 0) return Date.now() - started;
    if (Date.now() - started > withinMs) throw new Error(`Still running ${withinMs} ms after the application stopped:\n${describeProcesses(left)}`);
    await sleep(200);
  }
}

function freePort(): Promise<number> {
  return new Promise((done, failed) => {
    const server = createServer()
      .once('error', failed)
      .listen(0, '127.0.0.1', () => {
        const { port } = server.address() as AddressInfo;
        server.close(() => done(port));
      });
  });
}

function directorySizeBytes(directory: string): number {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0);
}

/** `page.context()` as `journeyEnv.api()` uses it, answered from inside the page so the window's own cookies apply. */
function contextThroughPage(page: Page): BrowserContext {
  const send = async (url: string, init: { method?: string; headers?: Record<string, string>; data?: string } = {}) => {
    const answer = await page.evaluate(
      async ({ target, method, headers, body }) => {
        const response = await fetch(target, { method, headers, body, credentials: 'include' });
        return { status: response.status, text: await response.text() };
      },
      { target: url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.data }
    );
    return { status: () => answer.status, json: async () => JSON.parse(answer.text) };
  };
  return Object.create(page.context(), {
    // Only what a page can read, which is all `api()` asks for: the CSRF token. The launch secret stays httpOnly.
    cookies: {
      value: async () =>
        (await page.evaluate(() => document.cookie))
          .split('; ')
          .filter(Boolean)
          .map((pair) => ({ name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1) })),
    },
    request: { value: { get: send, fetch: send } },
  }) as BrowserContext;
}

type LaunchOptions = { executable?: string; dataDir?: string; env?: Record<string, string> };

export class Desktop {
  /**
   * The data directory of the installation the journeys share: a new temporary one, removed when the run ends.
   * While developing, CHESSPROBE_DESKTOP_E2E_DATA_DIR names one to use and keep, so a later step can be run again
   * (`-g J06`) on the state an earlier run left. Each run gives it a new port, so the page's saved preferences start anew.
   */
  readonly dataDir = process.env.CHESSPROBE_DESKTOP_E2E_DATA_DIR ?? mkdtempSync(join(realpathSync(tmpdir()), 'chessprobe-desktop-e2e-'));
  readonly root = installRoot(APP_EXECUTABLE);
  /** Requests the window made to anywhere but the application itself, over the whole run. */
  readonly foreignRequests: string[] = [];
  /** Timings and sizes of the run, printed when it ends; recorded, never asserted. */
  readonly measurements: [string, string][] = [];
  private app?: ElectronApplication;
  private current?: Page;
  private currentRoot = this.root;
  private currentDataDir = this.dataDir;
  private readonly temporary: string[] = [];
  private double?: ChildProcess;
  private doublePort = 0;

  get page(): Page {
    if (!this.current) throw new Error('The desktop application is not running.');
    return this.current;
  }

  get running(): boolean {
    return !!this.app;
  }

  record(name: string, value: string): void {
    this.measurements.push([name, value]);
    console.log(`[measured] ${name}: ${value}`);
  }

  /** Resident memory of every program of the running installation, in megabytes. */
  memoryMb(): number {
    return Math.round(appProcesses(this.currentRoot).reduce((sum, p) => sum + p.rssKb, 0) / 1024);
  }

  dataDirMb(dataDir = this.dataDir): string {
    return (directorySizeBytes(dataDir) / 1024 / 1024).toFixed(1);
  }

  /** A log of the installation that is running, or ran last. */
  log(name: 'chessprobe.log' | 'shell-backend.log', dataDir = this.currentDataDir): string {
    return readFileSync(join(dataDir, 'logs', name), 'utf8');
  }

  /** The port the shell keeps for the installation; the page's saved preferences belong to it. */
  storedPort(dataDir = this.dataDir): number {
    return JSON.parse(readFileSync(join(dataDir, 'shell', 'shell-config.json'), 'utf8')).port;
  }

  env(dataDir = this.dataDir): Record<string, string> {
    const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
    return { ...inherited, CHESSPROBE_DESKTOP_DATA_DIR: dataDir, CHESS_PUBAPI_BASE_URL: `http://127.0.0.1:${this.doublePort}` };
  }

  /** A folder for a second installation or a copy of the application; removed when the run ends, so a failed test keeps its evidence until then. */
  temporaryDir(name: string): string {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), `chessprobe-desktop-e2e-${name}-`));
    this.temporary.push(directory);
    return directory;
  }

  /** Starts the Chess.com test double (scripts/test-double), the only place imports may go. */
  async startDouble(): Promise<void> {
    this.doublePort ||= await freePort();
    const env = { ...process.env, TEST_DOUBLE_PORT: String(this.doublePort), TEST_DOUBLE_HOST: '127.0.0.1', DOCKER_CALLBACK_HOST: '127.0.0.1' };
    this.double = spawn(process.execPath, [join(REPOSITORY, 'scripts/test-double/server.js')], { env, stdio: 'ignore' });
    await expect
      .poll(() => fetch(`http://127.0.0.1:${this.doublePort}/health`).then((r) => r.status, () => 0), { message: 'the Chess.com test double answers' })
      .toBe(200);
  }

  /** Stops the double: from then on Chess.com cannot be reached, as on a machine with no network. */
  async stopDouble(): Promise<void> {
    const double = this.double;
    this.double = undefined;
    if (!double || double.exitCode !== null) return;
    const gone = new Promise((done) => double.once('exit', done));
    double.kill('SIGKILL');
    await gone;
  }

  /** Writes the port the shell will use, so the application's address is known before it starts. */
  preparePort(dataDir = this.dataDir): void {
    mkdirSync(join(dataDir, 'shell'), { recursive: true });
    writeFileSync(join(dataDir, 'shell', 'shell-config.json'), `${JSON.stringify({ port: Number(new URL(ORIGIN).port) })}\n`);
  }

  /** Starts the application and waits for its window to show the application's own page. Answers the milliseconds that took. */
  async launch(options: LaunchOptions = {}): Promise<number> {
    if (this.app) throw new Error('The desktop application is already running; one copy at a time.');
    const executable = options.executable ?? APP_EXECUTABLE;
    const dataDir = options.dataDir ?? this.dataDir;
    const started = Date.now();
    const app = await _electron.launch({ executablePath: executable, env: { ...this.env(dataDir), ...options.env }, timeout: 60_000 });
    this.app = app;
    this.currentRoot = installRoot(executable);
    this.currentDataDir = dataDir;
    app.context().on('request', (request) => {
      const url = request.url();
      // data: is the shell's own "Starting ChessProbe…" page; blob: never leaves the window.
      if (!url.startsWith(`${ORIGIN}/`) && !/^(data|blob):/.test(url)) this.foreignRequests.push(url);
    });
    const page = await app.firstWindow();
    await page.waitForURL(`${ORIGIN}/**`, { timeout: 120_000 });
    await page.waitForLoadState('domcontentloaded');
    const elapsed = Date.now() - started;
    expect(this.storedPort(dataDir), 'the shell kept the port it was given').toBe(Number(new URL(ORIGIN).port));

    const goto = page.goto.bind(page);
    page.goto = async (url, gotoOptions) => {
      if (!url.startsWith('/')) return goto(url, gotoOptions);
      await goto('about:blank');
      return goto(`${ORIGIN}${url}`, gotoOptions);
    };
    const context = contextThroughPage(page);
    page.context = () => context;
    await app.context().tracing.start({ screenshots: true, snapshots: true });
    this.current = page;
    return elapsed;
  }

  /** Every window the application has open; the journeys expect exactly one. */
  windowCount(): number {
    return this.app?.windows().length ?? 0;
  }

  private release(): ElectronApplication {
    const app = this.app;
    if (!app) throw new Error('The desktop application is not running.');
    this.app = undefined;
    this.current = undefined;
    return app;
  }

  /** Quits as the user does (the application's own Quit) and answers how long until none of its programs was left. */
  async quit(withinMs = 10_000): Promise<number> {
    const app = this.release();
    const root = this.currentRoot;
    // The process may be gone before the answer arrives.
    await app.evaluate(({ app: electron }) => electron.quit()).catch(() => {});
    const elapsed = await expectNoProcesses(root, withinMs);
    await app.close().catch(() => {});
    return elapsed;
  }

  /** Kills the shell as a crash would (SIGKILL): it gets no chance to stop the backend. */
  killShell(): void {
    this.release().process().kill('SIGKILL');
  }

  /** Starts the trace chunk of one test; `finish` keeps it, with a screenshot and the log tails, only when the test failed. */
  async startChunk(title: string): Promise<void> {
    await this.app?.context().tracing.startChunk({ title }).catch(() => {});
  }

  async finishChunk(failed: boolean, outputPath: (name: string) => string, attach: (name: string, path: string) => Promise<void>): Promise<void> {
    const app = this.app;
    if (failed && this.current && !this.current.isClosed()) {
      const shot = outputPath('window.png');
      await this.current.screenshot({ path: shot }).then(() => attach('window', shot), () => {});
    }
    if (failed) {
      for (const name of ['chessprobe.log', 'shell-backend.log'] as const) {
        const tail = outputPath(name);
        try {
          writeFileSync(tail, this.log(name).split('\n').slice(-400).join('\n'));
          await attach(name, tail);
        } catch {
          // no log yet
        }
      }
    }
    if (!app) return;
    const trace = outputPath('trace.zip');
    await app.context().tracing.stopChunk(failed ? { path: trace } : {}).then(() => (failed ? attach('trace', trace) : undefined), () => {});
  }

  /** End of the run: nothing of the application may be left, and whatever is gets stopped. */
  async dispose(): Promise<void> {
    const roots = new Set([this.root, this.currentRoot]);
    const temporary = [...this.temporary, ...(process.env.CHESSPROBE_DESKTOP_E2E_DATA_DIR ? [] : [this.dataDir])];
    await this.app?.close().catch(() => {});
    this.app = undefined;
    await this.stopDouble();
    await sleep(1_000);
    const left = [...roots].flatMap((root) => appProcesses(root));
    // Only programs of this run can be here: the run refuses to start while the installation is already running.
    for (const survivor of left) process.kill(survivor.pid, 'SIGKILL');
    console.log(`\nDesktop run measurements\n${this.measurements.map(([name, value]) => `  ${name}: ${value}`).join('\n')}`);
    for (const directory of temporary) rmSync(directory, { recursive: true, force: true });
    expect(left, `programs left behind:\n${describeProcesses(left)}`).toHaveLength(0);
  }
}

export const test = base.extend<{ page: Page; failureEvidence: void }, { desktop: Desktop }>({
  desktop: [
    async ({}, provide) => {
      const already = appProcesses(installRoot(APP_EXECUTABLE));
      expect(already, `Close the running copy of this build first:\n${describeProcesses(already)}`).toHaveLength(0);
      const desktop = new Desktop();
      await desktop.startDouble();
      desktop.preparePort();
      try {
        await provide(desktop);
      } finally {
        await desktop.dispose();
      }
    },
    { scope: 'worker' },
  ],
  // The one window of the running application. A test that stops or restarts the application reads `desktop.page`.
  page: async ({ desktop }, provide) => {
    if (!desktop.running) await desktop.launch();
    await provide(desktop.page);
  },
  failureEvidence: [
    async ({ desktop }, provide, testInfo) => {
      await desktop.startChunk(testInfo.title);
      await provide();
      await desktop.finishChunk(
        testInfo.status !== testInfo.expectedStatus,
        (name) => testInfo.outputPath(name),
        (name, path) => testInfo.attach(name, { path })
      );
    },
    { auto: true },
  ],
});

export { expect };
