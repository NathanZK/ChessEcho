// Electron wiring only: start the backend, show its page, route external links, stop the backend on quit.
// The page gets no preload script and no IPC; everything it can do goes through the backend's HTTP API.
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, type Session, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Backend, backendEnv, LAUNCH_COOKIE, LOG_FILE, rotateLog, startBackend } from './backend';
import { isAppUrl, isExternalAllowed } from './links';
import { dataDirFor, readEngineBuildId, resolveResources } from './paths';
import { choosePort } from './port';

// Automated runs isolate everything, including Electron's own profile, under one directory.
const dataDirOverride = process.env.CHESSPROBE_DESKTOP_DATA_DIR;
if (dataDirOverride) app.setPath('userData', join(resolve(dataDirOverride), 'shell'));
const dataDir = dataDirFor({
  platform: process.platform,
  env: process.env,
  userData: app.getPath('userData'),
  home: app.getPath('home'),
});
const logDir = join(dataDir, 'logs');

// `--smoke-test`: start, check that the page can reach the backend, and exit 0 or 1 without any dialog. For CI.
const smokeTest = app.commandLine.hasSwitch('smoke-test');
const SMOKE_TIMEOUT_MS = 120_000;
const STORAGE_FLUSH_MS = 3000;

const LOADING_PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(
  '<!doctype html><title>ChessProbe</title><body style="margin:0;height:100vh;display:grid;place-items:center;' +
    'background:#161512;color:#bababa;font:16px system-ui,sans-serif">Starting ChessProbe…</body>',
)}`;

let win: BrowserWindow | null = null;
let backend: Backend | null = null;
let quitting = false;
let failing = false;
let flushStorage = (): void => {};
let flushTimer: NodeJS.Timeout | undefined;

function log(message: string): void {
  console.log(`[shell] ${message}`);
  try {
    appendFileSync(join(logDir, LOG_FILE), `[shell] ${new Date().toISOString()} ${message}\n`);
  } catch {
    // logging must never stop the app
  }
}

/** Ends a smoke run: stops the backend, then exits with the result as the process's exit code. */
async function finishSmokeTest(failure?: string): Promise<void> {
  if (quitting) return;
  quitting = true;
  log(failure === undefined ? 'smoke test passed' : `smoke test failed: ${failure}`);
  await backend?.stop();
  app.exit(failure === undefined ? 0 : 1);
}

async function fail(message: string): Promise<void> {
  if (quitting || failing) return;
  if (smokeTest) return finishSmokeTest(message);
  failing = true;
  log(`error: ${message}`);
  const options = {
    type: 'error' as const,
    title: 'ChessProbe',
    message: 'ChessProbe cannot continue',
    detail: `${message}\n\nLogs: ${logDir}`,
    buttons: ['Open log folder', 'Quit'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  for (;;) {
    const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    if (response !== 0) break;
    await shell.openPath(logDir);
  }
  app.quit();
}

function openExternal(url: string): void {
  if (isExternalAllowed(url)) void shell.openExternal(url);
}

function createWindow(ses: Session, origin: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 720,
    title: 'ChessProbe',
    backgroundColor: '#161512',
    webPreferences: {
      session: ses,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  const contents = window.webContents;
  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, origin)) return;
    event.preventDefault();
    openExternal(url);
  });
  contents.on('will-redirect', (event, url) => {
    if (!isAppUrl(url, origin)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  window.on('closed', () => {
    win = null;
  });
  return window;
}

async function start(): Promise<void> {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 }); // the mode applies only if this call creates it
  mkdirSync(logDir, { recursive: true });
  rotateLog(logDir);
  log(`${app.getName()} ${app.getVersion()} starting, data directory ${dataDir}`);
  if (smokeTest) {
    setTimeout(() => void finishSmokeTest(`not finished after ${SMOKE_TIMEOUT_MS / 1000} seconds`), SMOKE_TIMEOUT_MS);
  }

  const ses = session.fromPartition('persist:chessprobe');
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  // Chromium writes localStorage to disk lazily; flushing often keeps the page's state across a crash or a kill.
  flushStorage = () => ses.flushStorageData();
  flushTimer = setInterval(flushStorage, STORAGE_FLUSH_MS);

  const port = await choosePort(join(app.getPath('userData'), 'shell-config.json'));
  const origin = `http://127.0.0.1:${port}`;
  const secret = randomBytes(32).toString('hex'); // handed to the backend by environment only; never logged

  win = createWindow(ses, origin);
  void win.loadURL(LOADING_PAGE);

  const resources = resolveResources({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    stageDir: join(app.getAppPath(), 'build', 'stage'),
    platform: process.platform,
    env: process.env,
  });
  const started = startBackend({
    command: resources.command,
    args: resources.args,
    env: backendEnv(process.env, {
      dataDir,
      port,
      secret,
      uiDir: resources.uiDir,
      engine: resources.engine,
      engineBuildId: readEngineBuildId(resources.engineBuildIdFile),
    }),
    dataDir,
    port,
    secret,
  });
  backend = started;

  const status = await started.ready;
  log(`backend ${status.version} ready on port ${port}`);
  if (status.engine?.available === false) log(`engine unavailable: ${status.engine.message ?? 'no details'}`);
  void started.exited.then(() => fail(started.fatalMessage() ?? 'The ChessProbe backend stopped unexpectedly.'));

  if (quitting || !win || win.isDestroyed()) return;
  // A session cookie: it is not written to disk and is replaced on every launch.
  await ses.cookies.set({ url: origin, name: LAUNCH_COOKIE, value: secret, httpOnly: true, sameSite: 'strict', path: '/' });
  await win.loadURL(`${origin}/`);
  log(`window loaded ${origin}/`);

  if (smokeTest) {
    // Run in the page, so it proves what the real interface depends on: same origin, with the launch cookie.
    const ready: unknown = await win.webContents.executeJavaScript(
      "fetch('/api/desktop/status').then((response) => response.json()).then((body) => body.ready === true)",
    );
    await finishSmokeTest(ready === true ? undefined : 'the page did not get ready=true from /api/desktop/status');
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Packaged builds have no developer tools, so the stock View menu's entry for them is left out.
  const viewMenu: MenuItemConstructorOptions = app.isPackaged
    ? {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      }
    : { role: 'viewMenu' };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: process.platform === 'darwin' ? 'appMenu' : 'fileMenu' },
      { role: 'editMenu' },
      viewMenu,
      { role: 'windowMenu' },
    ]),
  );
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  // A single-window app: closing the window quits it on every OS, macOS included.
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    clearInterval(flushTimer);
    flushStorage();
    if (!backend) return;
    event.preventDefault();
    void backend.stop().finally(() => app.quit());
  });
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
}
