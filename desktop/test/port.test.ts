import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { choosePort, freePort } from '../src/port';

function configFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'chessprobe-port-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'nested', 'shell-config.json');
}

const stored = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8')).port;

function occupy(t: TestContext, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server: Server = createServer().once('error', reject).listen(port, '127.0.0.1', resolve);
    t.after(() => server.close());
  });
}

test('nothing stored: the default port is used and stored', async (t) => {
  const file = configFile(t);
  const fallback = await freePort();
  assert.equal(await choosePort(file, fallback), fallback);
  assert.equal(stored(file), fallback);
});

test('stored port that is free is reused', async (t) => {
  const file = configFile(t);
  const first = await choosePort(file, await freePort());
  assert.equal(await choosePort(file, await freePort()), first);
  assert.equal(stored(file), first);
});

test('stored port that is busy: this launch runs elsewhere and the stored port is kept', async (t) => {
  const file = configFile(t);
  const first = await choosePort(file, await freePort());
  await occupy(t, first);
  const second = await choosePort(file, await freePort());
  assert.notEqual(second, first);
  assert.equal(stored(file), first);
});

test('nothing stored and the default busy: a free port is chosen and stored', async (t) => {
  const file = configFile(t);
  const busy = await freePort();
  await occupy(t, busy);
  const port = await choosePort(file, busy);
  assert.notEqual(port, busy);
  assert.equal(stored(file), port);
});

test('unreadable config falls back to the default port', async (t) => {
  const file = configFile(t);
  await choosePort(file, await freePort()); // creates the directory
  writeFileSync(file, '{ not json');
  const fallback = await freePort();
  assert.equal(await choosePort(file, fallback), fallback);
});
