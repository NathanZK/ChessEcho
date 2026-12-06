import { spawn } from 'node:child_process';
import type { Page, Response } from '@playwright/test';
import { walkImport, walkLibrary, walkMyGames, walkPractice } from '../happy/walks';
import { E2E_USERNAME, expectDeterministicBuilds, populated, prepare, read } from '../support/journeyEnv';
import { APP_EXECUTABLE, appProcesses, expect, expectNoProcesses, ORIGIN, test } from './app';
import {
  walkAnalyseMyGames,
  walkDecisionTiming,
  walkExactPositions,
  walkExplorePosition,
  walkExploration,
  walkProgress,
  walkSimilarPositions,
} from './walks';

/*
 * The user journeys (docs/testing/journey-registry.md) in the packaged desktop application, through its window,
 * on its real backend and real engine, followed by what only a desktop application has: restarts, a second copy,
 * a killed shell, no network.
 *
 * One installation and one local user, used in the order a person would use the application. Every step starts from
 * the state the steps before it left, so the steps are serial and a failure stops the ones after it:
 *
 *   first launch                      a new installation: no account, no games
 *   -> J05 Import                     connects the account and imports its games
 *   -> J09 Analyze my games           needs the games, not yet analysed; analyses the account
 *   -> J04 My Games                   needs the games; analyses one of them in full
 *   -> J01 Weakness Library           needs the analysis; builds the clusters
 *   -> J02 Practice, J03 Exploration  need the clusters; store the first answers
 *   -> J13 Progress                   needs a stored answer
 *   -> J09, J06, J07, J08             need the games and the analysis; each stores an answer
 *   -> session, restart, second copy, killed shell, no network: need all of the above to check nothing is lost
 *
 * J10 to J12 (session bootstrap, registration, sign-in and sign-out, also across tabs) do not apply: the desktop
 * build has one local user who is always signed in and nothing to sign in to or out of. What stands in for them is
 * the first step (no sign-in anywhere, /login and /register lead back) and the session step below.
 */

type Me = { userId: string; email: string | null };
type Status = { ready: boolean; version: string; engine: { available: boolean; message: string | null } };
type Account = { id: string; username: string };
type Game = { id: string; analysisStatus?: string };
type GamePage = { content: Game[]; totalElements: number };
type Job = { status: string; failureReason?: string | null; gamesImported: number; gamesSkipped: number };

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
// Only the cards on show: a page that practice was opened from stays in the document, hidden, to be returned to.
const cards = (page: Page) => page.locator('[data-testid="board-card"]').filter({ visible: true });
const libraryHeading = (page: Page) => page.getByRole('heading', { name: /Recurring Weakness Library/i });
const TABS = ['weaknesses', 'puzzles', 'game-analysis', 'import', 'progress', 'weakness-analysis', 'long-decisions', 'similar-positions'];
/** Requests that would start an import, an analysis or a cluster build. */
const STARTS_WORK = /\/api\/(games\/import|analysis\/start|weaknesses\/recurring\/discover|games\/[^/]+\/analyze)$/;

async function account(page: Page): Promise<Account> {
  const accounts = await read<Account[]>(page, '/accounts');
  populated(accounts, 'connected accounts');
  return accounts[0];
}

const games = async (page: Page) => (await read<GamePage>(page, `/games?accountId=${(await account(page)).id}&page=0&size=50&sort=playedAt,desc`)).content;

/** Everything the earlier steps stored, read from the backend: what a restart or a crash must not lose. */
async function storedState(page: Page) {
  const { id } = await account(page);
  const listed = await games(page);
  populated(listed, 'imported games');
  const analysed = listed.filter((game) => game.analysisStatus === 'ANALYZED');
  populated(analysed, 'analysed games');
  const clusters = await read<{ clusterId: string }[]>(page, `/weaknesses/recurring?accountId=${id}`);
  populated(clusters, 'weakness clusters');
  const practised = await read<{ positions: { positionId: string; playerColor: string }[] }>(page, `/progress/positions?accountId=${id}&page=0&size=100`);
  populated(practised.positions, 'practised positions');
  return {
    user: (await read<Me>(page, '/me')).userId,
    account: id,
    games: listed.map((game) => game.id),
    analysedGames: analysed.map((game) => game.id),
    analysedMoves: (await read<{ plies: unknown[] }>(page, `/games/${analysed[0].id}/analysis`)).plies.length,
    accountAnalysis: await read<unknown>(page, `/analysis/status?accountId=${id}`),
    clusters: clusters.map((cluster) => cluster.clusterId),
    weaknessProgress: await read<unknown>(page, `/progress/weaknesses?accountId=${id}`),
    practiceHistory: await Promise.all(
      practised.positions.map(async (row) => ({
        ...row,
        counts: await read<unknown>(page, `/puzzles/${row.positionId}/attempt-count?accountId=${id}&playerColor=${row.playerColor}`),
      }))
    ),
  };
}

/** The engine searches the backend logged for account and game analyses: how many, how deep, how long. */
function engineSearches(log: string): string {
  const depths = [...new Set([...log.matchAll(/BEFORE MultiPV analysis: .*\bdepth=(\d+)/g)].map((match) => match[1]))];
  const durations = [...log.matchAll(/AFTER MultiPV analysis: .*\bdurationMs=(\d+)/g)].map((match) => Number(match[1])).sort((a, b) => a - b);
  if (durations.length === 0) return 'none logged';
  const total = durations.reduce((sum, ms) => sum + ms, 0);
  return `${durations.length} positions at depth ${depths.join('/')}, median ${durations[Math.floor(durations.length / 2)]} ms, slowest ${durations[durations.length - 1]} ms, ${seconds(total)} in all`;
}

/** What `storedState` read before the application was last stopped; later steps compare against it. */
let beforeStop: Awaited<ReturnType<typeof storedState>>;
/** The second installation whose import the shell is killed during, and that import. */
let interrupted: { dataDir: string; jobId: string };

test.describe.serial('ChessProbe desktop', () => {
  test('first launch: the window opens signed in, with the engine, and shut off from everything else', async ({ desktop }) => {
    const coldStart = await desktop.launch();
    const page = desktop.page;
    await expect(libraryHeading(page)).toBeVisible();
    desktop.record('cold start to the interactive window (first launch, new database)', seconds(coldStart));
    desktop.record('memory at idle, all programs of the application', `${desktop.memoryMb()} MB`);
    expect(desktop.windowCount(), 'one window').toBe(1);

    // Signed in as the one local user, with nothing that offers an account action.
    const me = await read<Me>(page, '/me');
    expect(me.userId, 'the local user').toBeTruthy();
    expect(me.email, 'the local user has no address').toBeNull();
    await expect(page.getByText('No Chess.com account connected')).toBeVisible();
    await expect(page.getByText(/Sign in|Sign out|Register|Log in|Log out/i)).toHaveCount(0);

    // The sign-in and registration pages do not exist for this user: both end on the application.
    for (const path of ['/login', '/register']) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page, `${path} ends at /`).toHaveURL(new RegExp(`^${ORIGIN}/(#.*)?$`));
      await expect(libraryHeading(page)).toBeVisible();
      await expect(page.getByLabel(/password/i)).toHaveCount(0);
    }

    // The engine started, and no notice says otherwise.
    const status = await read<Status>(page, '/desktop/status');
    expect(status.ready).toBe(true);
    expect(status.engine, 'the bundled engine').toEqual({ available: true, message: null });
    await expect(page.getByRole('alert').filter({ hasText: /engine could not be started/i })).toHaveCount(0);

    // The page is an ordinary web page: nothing of Node or Electron is reachable from it.
    const globals = await page.evaluate(() => ['require', 'process', 'electron', 'module', 'Buffer'].filter((name) => name in window));
    expect(globals, 'Node or Electron globals in the page').toEqual([]);

    // The window cannot be taken to another site, and cannot open one.
    await page.evaluate(() => {
      window.location.href = 'https://example.com/';
    });
    await page.waitForTimeout(1_500);
    expect(new URL(page.url()).origin, 'the window stays on the application').toBe(ORIGIN);
    expect(await page.evaluate(() => window.open('https://example.com/')), 'a new window to another site').toBeNull();
    expect(desktop.windowCount(), 'still one window').toBe(1);
  });

  test('J05 Import: connect the Chess.com account, import its games, and see the import finish', async ({ page, desktop }) => {
    // As in the real-backend happy path of j05: signed in, no account.
    await prepare(page, 'signedIn');
    const started = Date.now();
    await walkImport(page);
    desktop.record(`import of the fixture archive, ${(await games(page)).length} games (connect, import, page says finished)`, seconds(Date.now() - started));
  });

  test('J09 Analyze my games: the account is analysed by the real engine from Exact-Position Analysis', async ({ page, desktop }) => {
    let peak = 0;
    let sampler: NodeJS.Timeout | undefined;
    try {
      const { elapsedMs, positions } = await walkAnalyseMyGames(page, () => {
        sampler = setInterval(() => {
          peak = Math.max(peak, desktop.memoryMb());
        }, 500);
      });
      desktop.record(`account analysis with the real engine at its real depth (${positions} positions)`, seconds(elapsedMs));
    } finally {
      clearInterval(sampler);
    }
    desktop.record('memory during the account analysis, peak of all programs of the application', `${peak} MB`);
  });

  test("J04 My Games: the list is the backend's, and analysing a game shows its mistakes", async ({ page }) => {
    await prepare(page, 'imported');
    // walkMyGames reads the list from the first /api/games answer after the page loads. A page load also makes the
    // practice view, which has no puzzles yet, ask whether the account has any game (size=1), and in this
    // application that answer can arrive first (measured: 4 ms apart). The one-game question is held until the list
    // has answered, so the walk reads the list; nothing the walk asserts is changed.
    let listed = false;
    const sawList = (response: Response) => {
      if (/\/api\/games\?.*\bpage=0\b/.test(response.url())) listed = true;
    };
    const oneGameQuestion = /\/api\/games\?.*\bsize=1\b/;
    page.on('response', sawList);
    await page.route(oneGameQuestion, async (route) => {
      await expect.poll(() => listed, { message: 'the games list answered' }).toBe(true);
      await route.continue();
    });
    try {
      await walkMyGames(page);
    } finally {
      page.off('response', sawList);
      await page.unroute(oneGameQuestion);
    }
  });

  test("J01 Weakness Library: the weaknesses shown are the backend's clusters, both types populated", async ({ page }) => {
    // As in the real-backend happy path of j01: no clusters until the page asks for a build.
    await prepare(page, 'prepared');
    await walkLibrary(page);
    await expectDeterministicBuilds(page);
  });

  test("J02 Practice Puzzles: the first puzzle is the backend's, solving it is recorded, and a reload keeps the place", async ({ page }) => {
    await prepare(page, 'clustered');
    await walkPractice(page);
  });

  test('J03 Line exploration: the real engine replies, judges your move and moves the bar; exploring is not practice', async ({ page }) => {
    await walkExploration(page);
  });

  test('J13 Progress: the practised weaknesses and positions are listed from the stored practice history', async ({ page }) => {
    await walkProgress(page);
  });

  test("J09 Exact-Position Analysis: the positions are the backend's, and practising one is stored", async ({ page }) => {
    await walkExactPositions(page);
  });

  test("J06 Decision Timing: the long decisions are the backend's, and practising one against the clock is stored", async ({ page }) => {
    await walkDecisionTiming(page);
  });

  test("J07 Similar Positions: structural and dynamic searches list the backend's matches, and practising one is stored", async ({ page }) => {
    await walkSimilarPositions(page);
  });

  test('J08 Explore a position: the real engine refuses a blunder and accepts its best move, and both are stored', async ({ page }) => {
    await walkExplorePosition(page);
  });

  test('session (in place of J10 to J12): the local user stays signed in across reloads, and no page offers an account action', async ({ page }) => {
    const user = (await read<Me>(page, '/me')).userId;
    for (const tab of TABS) {
      // Each `goto` loads the page anew, so every tab is also a reload.
      await page.goto(`/#${tab}`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByText('Chess.com Connected').first(), `${tab}: the connected account`).toBeVisible();
      await expect(page.getByText(/Sign in|Sign out|Register|Log in|Log out/i), `${tab}: account actions`).toHaveCount(0);
      expect((await read<Me>(page, '/me')).userId, `${tab}: the same user after a reload`).toBe(user);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    expect((await read<Me>(page, '/me')).userId, 'the same user after a reload').toBe(user);
    await expect(page.getByText(E2E_USERNAME, { exact: true }).first()).toBeVisible();
  });

  test('restart: a normal quit leaves nothing running, and everything stored is there again without a new import or analysis', async ({ page, desktop }) => {
    // A preference of the page, saved under the application's address: the sound switch.
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Mute Sound' }).click();
    await expect(page.getByRole('button', { name: 'Enable Sound' })).toBeVisible();
    beforeStop = await storedState(page);
    const port = desktop.storedPort();
    const logged = desktop.log('chessprobe.log').length;

    // Quit as the user does: within 10 s no program of the application is left (shell, helpers, Java, engine).
    desktop.record('normal quit until no program of the application is left', seconds(await desktop.quit(10_000)));

    // Start it again on the same data.
    desktop.record('start to the interactive window (existing database)', seconds(await desktop.launch()));
    const reopened = desktop.page;
    const startedWork: string[] = [];
    reopened.on('request', (request) => {
      if (request.method() === 'POST' && STARTS_WORK.test(request.url())) startedWork.push(request.url());
    });
    expect(desktop.storedPort(), 'the same port, so the same address').toBe(port);
    expect(await storedState(reopened), 'everything stored before the restart').toEqual(beforeStop);

    // The same through the pages. The library opens on the clusters, with nothing to build.
    await reopened.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    const clusterCards = reopened.locator('[data-testid="weakness-cluster-card"]');
    await expect(clusterCards).toHaveCount(beforeStop.clusters.length);
    expect(await clusterCards.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-cluster-id')))).toEqual(beforeStop.clusters);
    await expect(reopened.getByRole('button', { name: /^(Build clusters|Analyze my games)$/ })).toHaveCount(0);
    // The remembered account and the saved preference.
    await expect(reopened.getByText(E2E_USERNAME, { exact: true }).first()).toBeVisible();
    await expect(reopened.getByText('Chess.com Connected').first()).toBeVisible();
    // The analysed game opens its stored analysis.
    await reopened.getByRole('button', { name: 'My Games', exact: true }).click();
    await expect(cards(reopened)).toHaveCount(beforeStop.games.length);
    await cards(reopened).nth(beforeStop.games.indexOf(beforeStop.analysedGames[0])).getByRole('button', { name: 'View analysis', exact: true }).click();
    await expect(reopened.getByText('Qualifying Mistake Moves')).toBeVisible();
    await expect(reopened.locator('[data-testid="analysis-ply"]').first()).toBeVisible();
    // Practice keeps its history and the sound stays off.
    await reopened.getByRole('button', { name: 'Practice Puzzles', exact: true }).click();
    await expect(reopened.locator('[data-testid="practice-board-area"]')).toHaveAttribute('data-puzzle-id', /.+/);
    await expect(reopened.getByRole('button', { name: 'Enable Sound' })).toBeVisible();
    await reopened.getByRole('button', { name: 'Progress', exact: true }).click();
    await expect(reopened.getByRole('region', { name: 'Exact positions' }).getByRole('listitem')).toHaveCount(beforeStop.practiceHistory.length);

    // None of that needed a second import, analysis or build.
    expect(startedWork, 'imports, analyses or builds started after the restart').toEqual([]);
    const sinceRestart = desktop.log('chessprobe.log').slice(logged);
    expect(sinceRestart, 'the backend log since the restart').not.toMatch(/Starting import job|qualifying positions for engine analysis/);
    expect(await storedState(reopened), 'everything stored, after looking at it').toEqual(beforeStop);
  });

  test('second copy: starting the application again while it runs starts no second backend, and the first keeps working', async ({ page, desktop }) => {
    beforeStop ??= await storedState(page);
    const backends = () => appProcesses(desktop.root).filter((p) => /[\\/]runtime[\\/]bin[\\/]java/.test(p.command)).map((p) => p.pid);
    const before = backends();
    expect(before, 'one backend').toHaveLength(1);
    const starts = (desktop.log('shell-backend.log').match(/\[shell\] \S+ \S+ \S+ starting/g) ?? []).length;

    const second = spawn(APP_EXECUTABLE, [], { env: desktop.env() as NodeJS.ProcessEnv, stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => second.once('exit', resolve));
    const outcome = await Promise.race([exited, new Promise<'still running'>((resolve) => setTimeout(() => resolve('still running'), 20_000))]);
    if (outcome === 'still running') second.kill('SIGKILL');
    expect(outcome, 'the second copy gives way to the first').not.toBe('still running');

    expect(backends(), 'still the one backend').toEqual(before);
    expect((desktop.log('shell-backend.log').match(/\[shell\] \S+ \S+ \S+ starting/g) ?? []).length, 'shells that started a backend').toBe(starts);
    expect(desktop.windowCount(), 'still one window').toBe(1);
    // The first copy still works, through its window and its backend.
    expect((await read<Status>(page, '/desktop/status')).ready).toBe(true);
    // My Games still shows the analysis the restart step opened; its way back leads to the list.
    await page.getByRole('button', { name: 'My Games', exact: true }).click();
    await page.getByRole('button', { name: 'Back to My Games' }).click();
    await expect(cards(page)).toHaveCount(beforeStop.games.length);
    expect(await storedState(page)).toEqual(beforeStop);
  });

  test('killed shell: the backend and the engine stop by themselves, and the next start finds the data intact and the analysis not stuck', async ({ page, desktop }) => {
    beforeStop ??= await storedState(page);
    // A preference saved well before the kill (the sound switch, set in the restart step).
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    const sound = await page.getByRole('button', { name: /^(Mute|Enable) Sound$/ }).getAttribute('aria-label');
    // Start the analysis of a game that has none, and wait until the engine is working on it.
    await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
    const listed = await games(page);
    const target = listed.findIndex((game) => !['ANALYZED', 'WAITING', 'IN_PROGRESS'].includes(game.analysisStatus ?? ''));
    expect(target, 'a game not analysed yet').toBeGreaterThanOrEqual(0);
    await expect(cards(page)).toHaveCount(listed.length);
    await cards(page).nth(target).getByRole('button', { name: /^(Analyze|Continue analysis)$/ }).click();
    await expect(page.getByRole('status').filter({ hasText: /^Analysing your game…/ })).toBeVisible();
    const engines = () => appProcesses(desktop.root).filter((p) => /[\\/]engine[\\/]stockfish/.test(p.command));
    await expect.poll(() => engines().length, { message: 'an engine process at work', intervals: [50], timeout: 30_000 }).toBeGreaterThan(0);

    // Kill the shell as a crash would. Java and the engine must go by themselves within 10 s.
    const logged = desktop.log('shell-backend.log').length;
    desktop.killShell();
    desktop.record('killed shell (SIGKILL) during an analysis, until backend and engine were gone', seconds(await expectNoProcesses(desktop.root, 10_000)));

    // The next start is clean: no "already running", the database opens, and what was stored is intact.
    await desktop.launch();
    const reopened = desktop.page;
    await expect(libraryHeading(reopened)).toBeVisible();
    expect(desktop.log('shell-backend.log').slice(logged), 'the shell log of the next start').not.toMatch(/CHESSPROBE_FATAL|error:/);
    expect((await read<Status>(reopened, '/desktop/status')).engine.available, 'the engine after the crash').toBe(true);
    const after = await storedState(reopened);
    // The interrupted game may have kept the moves analysed before the kill; nothing else may differ.
    expect({ ...after, analysedGames: beforeStop.analysedGames }, 'everything stored before the kill').toEqual(beforeStop);

    // The interrupted analysis is not left "running": the game settles, and the page can finish it.
    const interrupted = listed[target].id;
    const settled = async () => (await games(reopened)).find((game) => game.id === interrupted)?.analysisStatus;
    await expect.poll(settled, { message: 'the interrupted game is no longer in progress', timeout: 60_000 }).not.toMatch(/^(IN_PROGRESS|WAITING)$/);
    await reopened.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
    // The card offers to go on from where the kill stopped it (beside "View analysis" for the moves it kept).
    await cards(reopened).nth(target).getByRole('button', { name: /^(Analyze|Continue analysis)$/ }).click();
    await expect(reopened.getByText('Qualifying Mistake Moves')).toBeVisible();
    await expect.poll(settled, { message: 'the interrupted game is analysed after all', timeout: 300_000 }).toBe('ANALYZED');
    beforeStop = await storedState(reopened);
    await reopened.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(reopened.getByRole('button', { name: sound ?? '', exact: true }), 'the saved sound preference after the crash').toBeVisible();
  });

  test('no network: an import says Chess.com did not answer, practice and analysis still work, and the import works again once it is back', async ({ desktop }) => {
    // Start the application with Chess.com unreachable.
    if (desktop.running) await desktop.quit();
    await desktop.stopDouble();
    await desktop.launch();
    const page = desktop.page;

    // An import ends in the agreed sentence with Retry (flowchart 2.5, "Failure"): no hang, no raw error.
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    const started = Date.now();
    await page.getByRole('button', { name: /Start Import/i }).click();
    await expect(page.getByText("Chess.com didn't answer. Try again in a few minutes.")).toBeVisible({ timeout: 120_000 });
    desktop.record('import with Chess.com unreachable, until the page said so', seconds(Date.now() - started));
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await expect(page.getByText(/Exception|refused|stack ?trace|\b5\d\d\b|CHESS_COM_/i).filter({ visible: true }), 'server words on the page').toHaveCount(0);

    // What needs no network still works: practice (the engine answers) ...
    await walkExploration(page);
    // ... and the analysis of a game that is already imported.
    await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
    const listed = await games(page);
    const target = listed.findIndex((game) => game.analysisStatus !== 'ANALYZED');
    expect(target, 'a game not analysed yet').toBeGreaterThanOrEqual(0);
    await cards(page).nth(target).getByRole('button', { name: /^(Analyze|Continue analysis)$/ }).click();
    await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
    await expect
      .poll(async () => (await games(page)).find((game) => game.id === listed[target].id)?.analysisStatus, { message: 'the game is analysed offline', timeout: 300_000 })
      .toBe('ANALYZED');

    // The network is back: Retry finishes the import.
    await desktop.startDouble();
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    const finished = page
      .waitForResponse(async (r) => /\/api\/jobs\/[^/]+$/.test(r.url()) && r.ok() && ['COMPLETED', 'FAILED'].includes(((await r.json().catch(() => null)) as Job | null)?.status ?? ''), {
        timeout: 120_000,
      })
      .then(async (r) => (await r.json()) as Job);
    await page.getByRole('button', { name: /^(Retry|Start Import)$/ }).first().click();
    expect((await finished).status, 'the import once Chess.com answers again').toBe('COMPLETED');
    await expect(page.getByText('Import finished')).toBeVisible();
  });

  test('interrupted import: after the shell is killed mid-import, the next start takes the import up again and finishes it', async ({ desktop }) => {
    // A second installation, so the import has everything to fetch; Chess.com answers slowly, so it can be caught.
    if (desktop.running) await desktop.quit();
    interrupted = { dataDir: desktop.temporaryDir('import'), jobId: '' };
    desktop.preparePort(interrupted.dataDir);
    await desktop.launch({ dataDir: interrupted.dataDir, env: { CHESS_PUBAPI_DELAY_MS: '5000' } });
    let page = desktop.page;
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Chess.com Username').fill(E2E_USERNAME);
    await page.getByRole('button', { name: /Connect Chess\.com account/i }).click();
    const start = page.getByRole('button', { name: /Start Import/i });
    await expect(start).toBeVisible({ timeout: 60_000 });
    const accepted = page.waitForResponse((r) => /\/api\/games\/import$/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 });
    await start.click();
    interrupted.jobId = ((await (await accepted).json()) as { jobId: string }).jobId;
    await expect(page.getByText('Importing games').first()).toBeVisible({ timeout: 60_000 });
    expect((await read<Job>(page, `/jobs/${interrupted.jobId}`)).status, 'the import when the shell is killed').not.toMatch(/COMPLETED|FAILED/);

    desktop.killShell();
    desktop.record('killed shell (SIGKILL) during an import, until the backend was gone', seconds(await expectNoProcesses(desktop.root, 10_000)));

    // The next start: the import is taken up again and finishes, or is stored as stopped; it is never left running.
    const logged = desktop.log('shell-backend.log').length;
    await desktop.launch({ dataDir: interrupted.dataDir });
    page = desktop.page;
    expect(desktop.log('shell-backend.log').slice(logged), 'the shell log of the next start').not.toMatch(/CHESSPROBE_FATAL|error:/);
    const job = async () => read<Job>(page, `/jobs/${interrupted.jobId}`);
    await expect.poll(async () => (await job()).status, { message: 'the interrupted import ends', timeout: 180_000 }).toMatch(/^(COMPLETED|FAILED)$/);
    const ended = await job();
    if (ended.status === 'COMPLETED') {
      expect(ended.gamesImported + ended.gamesSkipped, 'games of the recovered import').toBeGreaterThan(0);
      expect((await games(page)).length, 'games stored by the recovered import').toBe(ended.gamesImported + ended.gamesSkipped);
    } else {
      expect(ended.failureReason, 'why the import stopped').toBe('INTERRUPTED');
    }
    desktop.record('import interrupted by a killed shell, after the next start', ended.status === 'COMPLETED' ? 'taken up again and finished' : 'stored as stopped');

    // The page shows no import as running, and a new one can be started.
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /Start Import/i })).toBeEnabled();
    await expect(page.getByText(/Import Job Active|Waiting to start|Importing games/).filter({ visible: true })).toHaveCount(0);
    await desktop.quit();
  });

  test('interrupted import, on the page: the Import page says what became of the import the shell was killed during', async ({ desktop }) => {
    test.fixme(true, 'Product defect: after the shell is killed during an import the Import page shows "No import yet." although the backend finished the import.');
    await desktop.launch({ dataDir: interrupted.dataDir });
    const page = desktop.page;
    const ended = await read<Job>(page, `/jobs/${interrupted.jobId}`);
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    // Flowchart 2.5, "Leaving or reloading": the same browser picks the import up again on return and reload.
    await expect(page.getByText(ended.status === 'COMPLETED' ? 'Import finished' : 'The import stopped before it finished. Try again.')).toBeVisible();
    await desktop.quit();
  });

  test('the end: the window only ever talked to the application, and quitting leaves nothing behind', async ({ desktop }) => {
    if (!desktop.running) await desktop.launch();
    await expect(libraryHeading(desktop.page)).toBeVisible();
    desktop.record('memory at idle at the end of the run, all programs of the application', `${desktop.memoryMb()} MB`);
    // Every request of every window since the first launch; data: and blob: addresses never leave the window.
    expect(desktop.foreignRequests, 'requests to anywhere but the application').toEqual([]);
    await desktop.quit(10_000);
    desktop.record('engine searches of the analyses in this run, from the backend log', engineSearches(desktop.log('chessprobe.log', desktop.dataDir)));
    desktop.record('data directory at the end (database, logs, backups, the shell\'s own profile)', `${desktop.dataDirMb()} MB`);
  });
});
