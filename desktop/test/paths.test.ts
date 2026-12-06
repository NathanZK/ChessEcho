import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { dataDirFor, JVM_FLAGS, readEngineBuildId, resolveResources } from '../src/paths';

const base = { resourcesPath: join('/app', 'resources'), stageDir: join('/repo', 'build', 'stage') };
const overrides = {
  CHESSPROBE_DEV_JAVA: '/jdk/bin/java',
  CHESSPROBE_DEV_JAR: '/out/backend.jar',
  CHESSPROBE_DEV_UI_DIR: '/out/ui',
  CHESSPROBE_DEV_ENGINE: '/bin/stockfish',
  CHESSPROBE_DEV_BACKEND_COMMAND: '["node","fake.mjs"]',
};

test('packaged: everything comes from the resources directory and development overrides are ignored', () => {
  const r = resolveResources({ ...base, packaged: true, platform: 'win32', env: overrides });
  assert.equal(r.command, join(base.resourcesPath, 'runtime', 'bin', 'java.exe'));
  assert.deepEqual(r.args, [...JVM_FLAGS, '-jar', join(base.resourcesPath, 'backend', 'chessprobe-backend.jar')]);
  assert.equal(r.uiDir, join(base.resourcesPath, 'ui'));
  assert.equal(r.engine, join(base.resourcesPath, 'engine', 'stockfish.exe'));
  assert.equal(r.engineBuildIdFile, join(base.resourcesPath, 'engine', 'build-id.txt'));
});

test('development: the staged layout, each part overridable', () => {
  const staged = resolveResources({ ...base, packaged: false, platform: 'darwin', env: {} });
  assert.equal(staged.command, join(base.stageDir, 'runtime', 'bin', 'java'));
  assert.equal(staged.engine, join(base.stageDir, 'engine', 'stockfish'));
  assert.equal(staged.engineBuildIdFile, join(base.stageDir, 'engine', 'build-id.txt'));

  const { CHESSPROBE_DEV_BACKEND_COMMAND: command, ...parts } = overrides;
  const overridden = resolveResources({ ...base, packaged: false, platform: 'darwin', env: parts });
  assert.equal(overridden.command, '/jdk/bin/java');
  assert.deepEqual(overridden.args, [...JVM_FLAGS, '-jar', '/out/backend.jar']);
  assert.equal(overridden.uiDir, '/out/ui');
  assert.equal(overridden.engine, '/bin/stockfish');
  assert.equal(overridden.engineBuildIdFile, undefined, 'the staged build id does not describe another engine');

  const replaced = resolveResources({ ...base, packaged: false, platform: 'darwin', env: { CHESSPROBE_DEV_BACKEND_COMMAND: command } });
  assert.equal(replaced.command, 'node');
  assert.deepEqual(replaced.args, ['fake.mjs']);
  assert.throws(() => resolveResources({ ...base, packaged: false, platform: 'darwin', env: { CHESSPROBE_DEV_BACKEND_COMMAND: '"node"' } }));
});

test('engine build id: the trimmed file content, or nothing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chessprobe-paths-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'build-id.txt');
  assert.equal(readEngineBuildId(file), undefined, 'missing file');
  writeFileSync(file, 'sf_19-a1f0e3bcc5a6927a\n');
  assert.equal(readEngineBuildId(file), 'sf_19-a1f0e3bcc5a6927a');
  writeFileSync(file, '  \n');
  assert.equal(readEngineBuildId(file), undefined, 'empty file');
  assert.equal(readEngineBuildId(undefined), undefined);
});

test('data directory: local, non-roaming storage per OS; the override wins everywhere', () => {
  const userData = join('/profile', 'ChessProbe');
  const ctx = { userData, home: join('/home', 'u') };
  assert.equal(dataDirFor({ ...ctx, platform: 'darwin', env: {} }), userData);

  const local = join('C:', 'Users', 'u', 'AppData', 'Local');
  assert.equal(dataDirFor({ ...ctx, platform: 'win32', env: { LOCALAPPDATA: local } }), join(local, 'ChessProbe'));
  assert.equal(dataDirFor({ ...ctx, platform: 'win32', env: {} }), userData);

  assert.equal(dataDirFor({ ...ctx, platform: 'linux', env: {} }), join('/home', 'u', '.local', 'share', 'ChessProbe'));
  const xdg = resolve('/data/xdg');
  assert.equal(dataDirFor({ ...ctx, platform: 'linux', env: { XDG_DATA_HOME: xdg } }), join(xdg, 'ChessProbe'));
  assert.equal(
    dataDirFor({ ...ctx, platform: 'linux', env: { XDG_DATA_HOME: 'relative/dir' } }),
    join('/home', 'u', '.local', 'share', 'ChessProbe'),
    'a relative XDG_DATA_HOME is invalid and ignored',
  );

  for (const platform of ['darwin', 'win32', 'linux'] as const) {
    const env = { CHESSPROBE_DESKTOP_DATA_DIR: join('some', 'dir'), LOCALAPPDATA: local, XDG_DATA_HOME: xdg };
    assert.equal(dataDirFor({ ...ctx, platform, env }), resolve('some', 'dir'));
  }
});
