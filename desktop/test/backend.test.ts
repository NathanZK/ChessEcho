import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Backend, backendEnv, type BackendOptions, rotateLog, startBackend } from '../src/backend';
import { freePort } from '../src/port';

// Compiled tests live in dist/test; the fixture is plain JavaScript and stays in test/fixtures.
const FAKE = join(__dirname, '..', '..', 'test', 'fixtures', 'fake-backend.mjs');
const SECRET = 'ab'.repeat(32);

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'chessprobe-backend-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function launch(t: TestContext, mode: string, options: Partial<BackendOptions> = {}) {
  const dataDir = tempDir(t);
  const port = options.port ?? (await freePort());
  const backend: Backend = startBackend({
    command: process.execPath,
    args: [FAKE, mode],
    env: backendEnv(process.env, { dataDir, port, secret: SECRET, uiDir: join(dataDir, 'ui'), engine: join(dataDir, 'stockfish') }),
    dataDir,
    port,
    secret: SECRET,
    ...options,
  });
  t.after(() => backend.stop());
  return { backend, port, log: () => readFileSync(join(dataDir, 'logs', 'shell-backend.log'), 'utf8') };
}

test('environment: the contract variables, a minimal inherited set and CHESS_PUBAPI_* only', () => {
  const input = { dataDir: '/data', port: 5, secret: SECRET, uiDir: '/ui', engine: '/sf' };
  const env = backendEnv(
    {
      PATH: '/bin',
      HOME: '/home/u',
      JAVA_TOOL_OPTIONS: '-Xmx1m',
      SPRING_DATASOURCE_URL: 'jdbc:x',
      CHESS_PUBAPI_BASE_URL: 'http://127.0.0.1:9/pub',
      CHESS_OTHER: 'no',
      CHESSPROBE_DESKTOP_PORT: '1',
      STOCKFISH_BUILD_ID: 'from-the-shell-environment',
    },
    input,
  );
  const expected = {
    PATH: '/bin',
    HOME: '/home/u',
    CHESS_PUBAPI_BASE_URL: 'http://127.0.0.1:9/pub',
    SPRING_PROFILES_ACTIVE: 'desktop',
    CHESSPROBE_DESKTOP_DATA_DIR: '/data',
    CHESSPROBE_DESKTOP_PORT: '5',
    CHESSPROBE_DESKTOP_LAUNCH_SECRET: SECRET,
    CHESSPROBE_DESKTOP_UI_DIR: '/ui',
    CHESSPROBE_DESKTOP_WATCH_STDIN: 'true',
    STOCKFISH_PATH: '/sf',
  };
  assert.deepEqual(env, expected, 'no build id when staging wrote none');
  assert.deepEqual(backendEnv({}, { ...input, engineBuildId: 'sf_19-a1f0e3bcc5a6927a' }).STOCKFISH_BUILD_ID, 'sf_19-a1f0e3bcc5a6927a');
});

test('waits for the READY line, then reads the status once with the cookie; exits when stdin closes', async (t) => {
  const { backend, port, log } = await launch(t, 'ok');
  const status = await backend.ready;
  assert.deepEqual(status, { ready: true, version: 'fake-1.0', engine: { available: false, message: 'fake engine' } });
  assert.doesNotMatch(log(), /before READY/, 'nothing was sent to the port before the backend announced itself');
  assert.equal(log().match(/GET \/api\/desktop\/status/g)?.length, 1, 'one status request, no polling');

  const anonymous = await fetch(`http://127.0.0.1:${port}/api/desktop/status`);
  assert.equal(anonymous.status, 401);

  assert.deepEqual(await backend.stop(), { code: 0, signal: null });
  // the log file is flushed asynchronously after the exit is reported
  for (let i = 0; i < 100 && !log().includes('stdin closed'); i++) await sleep(20);
  assert.match(log(), /stdin closed, exiting/);
  assert.doesNotMatch(log(), new RegExp(SECRET), 'the launch secret is never logged');
});

test('a READY line split across chunks counts once complete; a line merely containing it does not', async (t) => {
  const { backend, log } = await launch(t, 'split-ready');
  await backend.ready;
  assert.doesNotMatch(log(), /before READY/);
});

test('the launch secret is never sent to another process that holds the port', async (t) => {
  const received: string[] = [];
  const squatter = createServer((req, res) => {
    received.push(`${req.method} ${req.url} cookie=${req.headers.cookie ?? ''}`);
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ready":true,"version":"squatter"}');
  });
  const port = await new Promise<number>((resolve) => {
    squatter.listen(0, '127.0.0.1', () => resolve((squatter.address() as { port: number }).port));
  });
  t.after(() => squatter.close());

  // A backend that cannot bind the port exits; one that hangs never prints the line. Neither makes the shell talk to the port.
  const cannotBind = await launch(t, 'ok', { port });
  await assert.rejects(cannotBind.backend.ready, /exited before it was ready/);
  const hangs = await launch(t, 'silent', { port, readyTimeoutMs: 400 });
  await assert.rejects(hangs.backend.ready, /was not ready after/);

  assert.deepEqual(received, []);
});

test('a CHESSPROBE_FATAL line becomes the start error', async (t) => {
  const { backend } = await launch(t, 'fatal');
  await assert.rejects(backend.ready, { message: 'Another ChessProbe is already using this data directory.' });
  assert.equal((await backend.exited).code, 3);
});

test('an exit without a fatal line gives a generic start error', async (t) => {
  const { backend } = await launch(t, 'crash');
  await assert.rejects(backend.ready, /exited before it was ready/);
  assert.equal(backend.fatalMessage(), null);
});

test('a command that cannot be started is a start error', async (t) => {
  const { backend } = await launch(t, 'ok', { command: join(tmpdir(), 'chessprobe-no-such-java') });
  await assert.rejects(backend.ready, /Could not start the ChessProbe backend/);
});

test('gives up when the backend does not announce itself in time', async (t) => {
  const { backend } = await launch(t, 'silent', { readyTimeoutMs: 150 });
  await assert.rejects(backend.ready, /was not ready after/);
});

test('a backend that announces itself but does not answer its status request is a start error', async (t) => {
  const { backend, log } = await launch(t, 'no-status', { statusTimeoutMs: 1200 });
  await assert.rejects(backend.ready, /did not answer its status request/);
  assert.ok((log().match(/-> 503/g)?.length ?? 0) >= 2, 'retried');
});

test('force-kills a backend that ignores stdin closing', { skip: process.platform === 'win32' && 'asserts a POSIX signal' }, async (t) => {
  const { backend } = await launch(t, 'ignore-stdin', { shutdownTimeoutMs: 300 });
  await backend.ready;
  const before = Date.now();
  assert.deepEqual(await backend.stop(), { code: null, signal: 'SIGKILL' });
  assert.ok(Date.now() - before >= 250, 'waited for the grace period first');
});

test('an oversized log is moved aside at start, replacing the previous one', (t) => {
  const logDir = join(tempDir(t), 'logs');
  const file = join(logDir, 'shell-backend.log');
  rotateLog(logDir, 10); // nothing there yet
  mkdirSync(logDir);
  writeFileSync(file, 'small');
  rotateLog(logDir, 10);
  assert.equal(readFileSync(file, 'utf8'), 'small', 'under the limit: untouched');

  writeFileSync(`${file}.1`, 'older');
  writeFileSync(file, 'more than ten bytes');
  rotateLog(logDir, 10);
  assert.equal(existsSync(file), false);
  assert.equal(readFileSync(`${file}.1`, 'utf8'), 'more than ten bytes');
});
