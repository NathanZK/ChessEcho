import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

export const LAUNCH_COOKIE = 'CHESSPROBE_LAUNCH';
export const LOG_FILE = 'shell-backend.log';
const READY_LINE = 'CHESSPROBE_READY';
const FATAL_PREFIX = 'CHESSPROBE_FATAL: ';
const STATUS_RETRY_MS = 500;
const FORWARDED_PREFIX = 'CHESS_PUBAPI_';

// Only what a JVM needs to find the user's home, temp directory and locale; apart from these and
// FORWARDED_PREFIX, nothing of the shell's environment reaches the backend.
const INHERITED_ENV = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR',
  'SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA',
];

export interface DesktopStatus {
  ready: true;
  version: string;
  engine: { available: boolean; message: string | null };
}

export interface BackendExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface BackendOptions {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  dataDir: string;
  port: number;
  secret: string;
  /** How long to wait for the backend's `CHESSPROBE_READY` line. */
  readyTimeoutMs?: number;
  /** How long the status request may keep failing after that line. */
  statusTimeoutMs?: number;
  shutdownTimeoutMs?: number;
}

export interface Backend {
  /** Resolves with the backend's status once it has announced itself; rejects with a user-presentable message otherwise. */
  ready: Promise<DesktopStatus>;
  exited: Promise<BackendExit>;
  /** The message of a `CHESSPROBE_FATAL: ` line seen on stderr, or a spawn failure. */
  fatalMessage(): string | null;
  /** Closes the backend's stdin so it shuts itself down; force-kills it after the timeout. */
  stop(): Promise<BackendExit>;
}

export interface BackendEnvInput {
  dataDir: string;
  port: number;
  secret: string;
  uiDir: string;
  engine: string;
  /** Names the engine build independently of the file's bytes, which signing changes. */
  engineBuildId?: string;
}

export function backendEnv(base: NodeJS.ProcessEnv, o: BackendEnvInput): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of INHERITED_ENV) {
    if (base[name] !== undefined) env[name] = base[name];
  }
  // The backend's optional import-source overrides; automated tests use them to point imports at a test double.
  for (const [name, value] of Object.entries(base)) {
    if (name.startsWith(FORWARDED_PREFIX)) env[name] = value;
  }
  return {
    ...env,
    SPRING_PROFILES_ACTIVE: 'desktop',
    CHESSPROBE_DESKTOP_DATA_DIR: o.dataDir,
    CHESSPROBE_DESKTOP_PORT: String(o.port),
    CHESSPROBE_DESKTOP_LAUNCH_SECRET: o.secret,
    CHESSPROBE_DESKTOP_UI_DIR: o.uiDir,
    CHESSPROBE_DESKTOP_WATCH_STDIN: 'true',
    STOCKFISH_PATH: o.engine,
    ...(o.engineBuildId ? { STOCKFISH_BUILD_ID: o.engineBuildId } : {}),
  };
}

/** Called once at shell start: a log that has grown past the limit becomes `<name>.1`, replacing the previous one. */
export function rotateLog(logDir: string, maxBytes = 5 * 1024 * 1024): void {
  const file = join(logDir, LOG_FILE);
  try {
    if (statSync(file).size > maxBytes) renameSync(file, `${file}.1`);
  } catch {
    // no log yet, or it cannot be moved: keep appending
  }
}

/** Calls `handle` for each complete line of `stream`; the returned function hands over an unterminated last line. */
function onLines(stream: Readable, handle: (line: string) => void): () => void {
  let partial = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const lines = (partial + chunk).split(/\r?\n/);
    partial = lines.pop() ?? '';
    lines.forEach(handle);
  });
  return () => {
    if (partial) handle(partial);
    partial = '';
  };
}

function forceKill(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
  } else {
    child.kill('SIGKILL');
  }
}

export function startBackend(o: BackendOptions): Backend {
  const logDir = join(o.dataDir, 'logs');
  mkdirSync(logDir, { recursive: true });
  const log = createWriteStream(join(logDir, LOG_FILE), { flags: 'a' });
  log.on('error', () => {}); // a full disk must not take the shell down

  const child = spawn(o.command, o.args, { cwd: o.dataDir, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stdin.on('error', () => {}); // EPIPE when the backend is already gone
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });

  let fatal: string | null = null;
  const flushStderr = onLines(child.stderr, (line) => {
    if (line.startsWith(FATAL_PREFIX)) fatal ??= line.slice(FATAL_PREFIX.length).trim();
  });
  let announced = (): void => {};
  const readyLine = new Promise<void>((resolve) => {
    announced = resolve;
  });
  onLines(child.stdout, (line) => {
    if (line === READY_LINE) announced();
  });

  let exit: BackendExit | null = null;
  const exited = new Promise<BackendExit>((resolve) => {
    const done = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (exit) return;
      flushStderr();
      exit = { code, signal };
      log.end();
      resolve(exit);
    };
    child.once('error', (error) => {
      fatal ??= `Could not start the ChessProbe backend: ${error.message}`;
      done(null, null);
    });
    // 'close' waits for stderr to drain so a fatal line is not missed; the timer covers a pipe kept open by a grandchild.
    child.once('close', done);
    child.once('exit', (code, signal) => setTimeout(() => done(code, signal), 1000).unref());
  });

  const readyTimeoutMs = o.readyTimeoutMs ?? 90_000;
  const ready = (async (): Promise<DesktopStatus> => {
    const timedOut = await Promise.race([
      readyLine.then(() => false),
      exited.then(() => false),
      sleep(readyTimeoutMs, true, { ref: false }),
    ]);
    if (timedOut) {
      throw new Error(`The ChessProbe backend was not ready after ${Math.round(readyTimeoutMs / 1000)} seconds.`);
    }
    // The launch secret is sent to the port only from here on: the process this shell spawned has said, on its own
    // pipe, that it is the one listening there. Before that line the port could belong to any local process.
    const deadline = Date.now() + (o.statusTimeoutMs ?? 5000);
    while (!exit) {
      try {
        const response = await fetch(`http://127.0.0.1:${o.port}/api/desktop/status`, {
          headers: { cookie: `${LAUNCH_COOKIE}=${o.secret}` },
          signal: AbortSignal.timeout(Math.max(1, Math.min(2000, deadline - Date.now()))),
        });
        if (response.status === 200) {
          const body = (await response.json()) as Partial<DesktopStatus>;
          if (body.ready === true) return body as DesktopStatus;
        } else {
          await response.body?.cancel();
        }
      } catch {
        // retried below
      }
      if (Date.now() + STATUS_RETRY_MS >= deadline) {
        throw new Error('The ChessProbe backend started but did not answer its status request.');
      }
      await Promise.race([sleep(STATUS_RETRY_MS, undefined, { ref: false }), exited]);
    }
    throw new Error(fatal ?? 'The ChessProbe backend exited before it was ready.');
  })();
  ready.catch(() => {}); // callers may stop without ever awaiting readiness

  return {
    ready,
    exited,
    fatalMessage: () => fatal,
    async stop() {
      child.stdin.end();
      const timer = setTimeout(() => forceKill(child), o.shutdownTimeoutMs ?? 10_000);
      try {
        return await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
