// Starts the packaged (unpacked) app once with --smoke-test and checks that it exits 0 and leaves nothing running.
// Usage: node scripts/smoke.mjs [path to the app's executable]   (default: the unpacked app under release/)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const release = join(import.meta.dirname, '..', 'release');
// electron-builder's unpacked output: [directory that holds the whole app, executable inside it].
const candidates = {
  darwin: ['mac-arm64', 'mac'].map((dir) => [join(dir, 'ChessProbe.app'), join('Contents', 'MacOS', 'ChessProbe')]),
  win32: [['win-unpacked', 'ChessProbe.exe']],
  linux: [['linux-unpacked', 'chessprobe']],
}[process.platform] ?? [];

function locate() {
  const given = process.argv[2];
  if (given) {
    const executable = resolve(given);
    // On macOS the app directory is the .app bundle, three levels above its executable.
    return { executable, appDir: process.platform === 'darwin' ? resolve(executable, '..', '..', '..') : dirname(executable) };
  }
  for (const [appDir, executable] of candidates) {
    if (existsSync(join(release, appDir, executable))) return { executable: join(release, appDir, executable), appDir: join(release, appDir) };
  }
  return null;
}

/** Command lines of running processes whose executable is inside the app directory. */
function stragglers(appDir) {
  const roots = [appDir, realpathSync(appDir)];
  if (process.platform === 'win32') {
    // Untested: no Windows machine has run this yet.
    const { stdout } = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.ExecutablePath }'],
      { encoding: 'utf8' },
    );
    return (stdout ?? '').split(/\r?\n/).filter((path) => roots.some((root) => path.toLowerCase().startsWith(root.toLowerCase())));
  }
  const { stdout } = spawnSync('ps', ['-Ao', 'command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return (stdout ?? '').split('\n').filter((command) => roots.some((root) => command.startsWith(root)));
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const app = locate();
if (!app || !existsSync(app.executable)) {
  console.error(`smoke: no unpacked app found${app ? ` at ${app.executable}` : ` under ${release}`}. Run "npm run package" or "npm run package:dir" first.`);
  process.exit(1);
}

const dataDir = mkdtempSync(join(tmpdir(), 'chessprobe-smoke-'));
let failure = null;
try {
  console.log(`smoke: starting ${app.executable} --smoke-test`);
  const child = spawn(app.executable, ['--smoke-test'], {
    env: { ...process.env, CHESSPROBE_DESKTOP_DATA_DIR: dataDir },
    stdio: 'inherit',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 150_000);
  const [code, signal] = await new Promise((done) => {
    child.once('exit', (...result) => done(result));
    child.once('error', (error) => done([`not started: ${error.message}`, null]));
  });
  clearTimeout(timer);
  if (code !== 0) failure = signal ? `the app was killed (${signal}); it did not finish within 150 seconds` : `the app exited with ${code}`;

  // Whatever the result, nothing of the app may be left behind: the backend and the engine must have stopped too.
  let left = stragglers(app.appDir);
  for (let waited = 0; left.length > 0 && waited < 10_000; waited += 500) {
    await sleep(500);
    left = stragglers(app.appDir);
  }
  if (left.length > 0) failure = `${failure ? `${failure}; ` : ''}still running after 10 seconds:\n${left.join('\n')}`;

  if (failure) {
    const log = join(dataDir, 'logs', 'shell-backend.log');
    const tail = existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(-60).join('\n') : '(no log was written)';
    console.error(`smoke: FAILED: ${failure}\n--- last lines of logs/shell-backend.log ---\n${tail}`);
  } else {
    console.log('smoke: passed');
  }
} finally {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failure ? 1 : 0);
