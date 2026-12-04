import { test, expect, type Page } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_ACCOUNT, DEFAULT_MOCK_GAME, DEFAULT_MOCK_PUZZLE } from './fixtures/mockApi';
import { prepare } from './support/journeyEnv';
import { walkImport } from './happy/walks';

/*
 * J05 Game import (guest and signed in): import brings the games in and extracts their positions; it does
 * no engine analysis (flowchart 2.5).
 */

const FINISHED_AFTER_ONE_POLL = [
  { jobId: 'mock-import-job-1', status: 'PROCESSING', gamesImported: 5, gamesSkipped: 0 },
  { jobId: 'mock-import-job-1', status: 'COMPLETED', gamesImported: 15, gamesSkipped: 1 },
];

async function importAsGuest(page: Page) {
  await page.goto('/#import', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Chess.com Username').fill('carlsen');
  await page.getByRole('button', { name: /Start Import/i }).click();
}

/*
 * Where analysis starts (flowchart 2.5): "Analyze my games" on Exact-Position Analysis and on the Weakness
 * Library, over the account's status and a start that returns at once (backend #897).
 */
type AnalysisState = {
  state: 'NO_GAMES' | 'NOT_ANALYSED' | 'RUNNING' | 'STOPPED' | 'PARTLY_ANALYSED' | 'ANALYSED';
  positionsAnalysed?: number;
  positionsTotal?: number;
  newGamesSinceAnalysis?: number;
};

async function scriptAnalysis(page: Page, initial: AnalysisState) {
  let current = initial;
  let starts = 0;
  await page.route('**/api/analysis/status*', (route) => route.fulfill({ json: current }));
  await page.route('**/api/analysis/start', async (route) => {
    starts += 1;
    current = { state: 'RUNNING', positionsAnalysed: 0, positionsTotal: 300 };
    await route.fulfill({ status: 202, json: current });
  });
  return { starts: () => starts, set: (next: AnalysisState) => { current = next; } };
}

test.describe('Journey J05: Game Import (guest and signed in)', () => {
  test('J05 guest: import runs, polling stops, and "Fetch weaknesses" opens the Weakness Library', async ({ page }) => {
    // 1. A signed-out visitor types a username and starts the import.
    const mockHandle = await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await importAsGuest(page);

    // 2. The button shows the import is running, then the counts of imported and already imported games.
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toBeVisible();
    await expect(page.getByText('Import finished')).toBeVisible({ timeout: 10_000 });

    // 3. Checking the job stops once it has finished.
    await page.waitForLoadState('networkidle');
    const finalPollCount = mockHandle.getPollCount();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(mockHandle.getPollCount()).toBe(finalPollCount);

    // 4. "Fetch weaknesses" opens the Weakness Library and starts nothing there.
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/') && r.method() !== 'GET') writes.push(`${r.method()} ${r.url()}`);
    });
    await page.getByRole('button', { name: /^Fetch weaknesses$/i }).click();
    await expect(page).toHaveURL(/#weaknesses/);
    await page.waitForLoadState('networkidle');
    expect(writes).toEqual([]);
  });

  test('J05: a finished import offers no analysis and no practice', async ({ page }) => {
    // 1. Import a guest's games until the job finishes.
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await importAsGuest(page);
    await expect(page.getByText('Import finished')).toBeVisible({ timeout: 10_000 });

    // 2. There is no way to start analysis here and no practice shortcut. Scoped to main: the header has a
    // "Practice Puzzles" tab.
    const main = page.locator('main');
    await expect(main.getByRole('button', { name: /Analyze imported positions|Retry analysis/i })).toHaveCount(0);
    await expect(main.getByRole('button', { name: /Practice Puzzles/i })).toHaveCount(0);
    await expect(main.getByText(/analy[sz]/i)).toHaveCount(0);
  });

  test('J05: the page is titled "Import" and has no breadcrumb, engine name or technical wording', async ({ page }) => {
    // 1. Open Import.
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });

    // 2. The title is "Import".
    await expect(page.getByRole('heading', { name: /^Import$/ })).toBeVisible();

    // 3. Nothing names the engine, a breadcrumb, or how positions are hashed.
    const main = page.locator('main');
    await expect(main).not.toContainText(/Stockfish/i);
    await expect(main).not.toContainText(/Data Ingestion|Game Importer/);
    await expect(main).not.toContainText(/FEN hash/i);
  });

  test('J05: the import status uses plain words, not job codes', async ({ page }) => {
    // 1. Start an import that is still running.
    await setupJourneyApiMocks(page, {
      authenticated: false,
      jobStatusSequence: [{ jobId: 'mock-import-job-1', status: 'PROCESSING', gamesImported: 5, gamesSkipped: 0 }],
    });
    await importAsGuest(page);
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toBeVisible();

    // 2. The status reads in plain words; QUEUED, PROCESSING, COMPLETED and FAILED never appear.
    await expect(page.getByText(/^(QUEUED|PROCESSING|COMPLETED|FAILED)$/)).toHaveCount(0);
  });

  test('J05: the period has shortcuts for the last 1, 3, 6 and 12 months and all time', async ({ page }) => {
    // 1. Open Import.
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });

    // 2. Each shortcut is a button beside the custom date range, and "Last 3 months" is selected.
    for (const name of ['Last 1 month', 'Last 3 months', 'Last 6 months', 'Last 12 months', 'All time']) {
      await expect(page.getByRole('button', { name }), name).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Last 3 months' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('J05 signed in: user submits import for connected account', async ({ page }) => {
    // 1. Setup authenticated session with connected account
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      jobStatusSequence: [
        {
          jobId: 'mock-import-job-account',
          status: 'COMPLETED',
          gamesImported: 8,
          gamesSkipped: 0,
          accountId: DEFAULT_MOCK_ACCOUNT.id,
        },
      ],
    });

    // 2. Navigate to import tab
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });

    // 3. The connected account's name is shown.
    await expect(page.getByText(DEFAULT_MOCK_ACCOUNT.username).first()).toBeVisible();

    // 4. Submit import
    const startButton = page.getByRole('button', { name: /Start Import/i });
    await expect(startButton).toBeEnabled();
    await startButton.click();

    // 5. Verify successful import completion
    await expect(page.getByText('Import finished')).toBeVisible({ timeout: 10_000 });
  });

  // A start request that finds a running import returns that job, marked adopted.
  const ADOPTED_JOB = {
    jobId: 'mock-import-job-9',
    status: 'PROCESSING',
    adopted: true,
    fromDate: '2026-09',
    toDate: '2026-11',
    timeControls: ['BLITZ'],
    gamesImported: 5,
    gamesSkipped: 0,
  };
  const adoptedSequence = [
    ADOPTED_JOB,
    { ...ADOPTED_JOB, status: 'COMPLETED', gamesImported: 15, gamesSkipped: 1 },
  ];
  const adoptRunningImport = (page: Page) =>
    page.route('**/api/games/import', (route) =>
      route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify(ADOPTED_JOB) })
    );

  test('J05 guest: a second import for a running account follows the running one', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: adoptedSequence });
    await adoptRunningImport(page);
    await importAsGuest(page);

    await expect(page.getByText(/An import for this account is already running \(.+\)\./)).toBeVisible();
    await expect(page.getByText('Your games will appear here when it finishes.')).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: /failed|error/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Fetch weaknesses' })).toBeVisible({ timeout: 10_000 });
  });

  test('J05 signed in: a second import for a running account follows the running one', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], jobStatusSequence: adoptedSequence });
    await adoptRunningImport(page);
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Start Import/i }).click();

    await expect(page.getByText(/An import for this account is already running \(.+\)\./)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Fetch weaknesses' })).toBeVisible({ timeout: 10_000 });
  });

  // Disconnect (F166): only the link is removed; the account's games stay stored.
  async function openDisconnectable(page: Page) {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT] });
    let connected = true;
    await page.route('**/api/accounts', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(connected ? [DEFAULT_MOCK_ACCOUNT] : []) })
    );
    await page.route('**/api/accounts/*/connection', (route) => {
      connected = false;
      return route.fulfill({ status: 204 });
    });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Disconnect$/ }).first().click();
  }

  test('J05: Disconnect says the games stay saved', async ({ page }) => {
    await openDisconnectable(page);
    await expect(page.getByText('Disconnected. Your games stay saved. Connect again to see them.')).toBeVisible();
  });

  test('J05: after Disconnect every page shows its own no-account line', async ({ page }) => {
    await openDisconnectable(page);
    for (const tab of ['weaknesses', 'puzzles', 'weakness-analysis', 'long-decisions', 'game-analysis', 'progress']) {
      await page.evaluate((t) => { window.location.hash = t; }, tab);
      await expect.soft(page.getByText(/Connect your Chess\.com account/i).filter({ visible: true }).first(), `#${tab} no-account line`).toBeVisible();
    }
  });

  test('J05: another open tab drops the account at once and shows the no-account state (#956)', async ({ context }) => {
    let connected = true;
    const open = async (hash: string) => {
      const tab = await context.newPage();
      await setupJourneyApiMocks(tab, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT] });
      await tab.route('**/api/accounts', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(connected ? [DEFAULT_MOCK_ACCOUNT] : []) })
      );
      await tab.route('**/api/accounts/*/connection', (route) => {
        connected = false;
        return route.fulfill({ status: 204 });
      });
      await tab.goto(`/${hash}`, { waitUntil: 'domcontentloaded' });
      return tab;
    };
    const other = await open('#weaknesses');
    await expect(other.getByRole('heading', { name: /Recurring Weakness Library/i })).toBeVisible();
    const tab = await open('#import');
    await tab.getByRole('button', { name: /^Disconnect$/ }).first().click();
    await expect(tab.getByText('Disconnected. Your games stay saved. Connect again to see them.')).toBeVisible();

    await expect(other.getByText(/Connect your Chess\.com account/i).filter({ visible: true })).toBeVisible();
    await other.evaluate(() => { window.location.hash = 'import'; });
    await expect(other.getByRole('button', { name: /^Connect/ }).first()).toBeVisible();
  });

  test('J05: a practice view in progress drops to its start after Disconnect', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], puzzles: [DEFAULT_MOCK_PUZZLE] });
    let connected = true;
    await page.route('**/api/accounts', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(connected ? [DEFAULT_MOCK_ACCOUNT] : []) })
    );
    await page.route('**/api/accounts/*/connection', (route) => {
      connected = false;
      return route.fulfill({ status: 204 });
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    await page.evaluate(() => { window.location.hash = 'import'; });
    await page.getByRole('button', { name: /^Disconnect$/ }).first().click();
    await page.evaluate(() => { window.location.hash = 'puzzles'; });
    await expect(page.locator('[data-testid="practice-board-area"]')).toHaveCount(0);
  });

  test('J05: a username Chess.com does not know is refused before any import starts', async ({ page }) => {
    // 1. Chess.com has no such player, so starting the import is refused.
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.route('**/api/games/import', (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'PLAYER_NOT_FOUND' }) })
    );
    await importAsGuest(page);

    // 2. The page names the player and starts no job.
    await expect(page.getByText('Chess.com has no player called carlsen.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toHaveCount(0);
  });

  test('J05 signed in: connecting a username Chess.com does not know does not show "Connected"', async ({ page }) => {
    // 1. A signed-in user with no connected account tries to connect a name Chess.com does not have.
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [] });
    await page.route('**/api/accounts', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'PLAYER_NOT_FOUND' }) })
        : route.fallback()
    );
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Chess.com Username').fill('nosuchplayer');
    await page.getByRole('button', { name: /Connect Chess.com account/i }).click();

    // 2. The page says so; nothing is shown as connected or verified.
    await expect(page.getByText('Chess.com has no player called nosuchplayer.')).toBeVisible();
    await expect(page.getByText(/Connected|Active & Verified/)).toHaveCount(0);
  });

  test('J05 signed in: a refused connect gives a plain sentence, never a code (#956)', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [] });
    await page.route('**/api/accounts', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'VALIDATION_ERROR' }) })
        : route.fallback()
    );
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Chess.com Username').fill('someplayer');
    await page.getByRole('button', { name: /Connect Chess.com account/i }).click();
    await expect(page.getByText("We couldn't connect that account. Please try again.")).toBeVisible();
    await expect(page.getByText(/VALIDATION_ERROR|Status \d{3}|Failed to associate/)).toHaveCount(0);
  });

  test('J05: a refused start gives a plain sentence, never a code (#956)', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.route('**/api/games/import', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await importAsGuest(page);
    await expect(page.getByText("We couldn't start the import. Please try again.")).toBeVisible();
    await expect(page.getByText(/Status \d{3}|VALIDATION_ERROR|INTERNAL_ERROR/)).toHaveCount(0);
  });

  test('J05: an import that finds no games says so and offers no "Fetch weaknesses"', async ({ page }) => {
    // 1. The import finishes but finds nothing in the period.
    await setupJourneyApiMocks(page, {
      authenticated: false,
      jobStatusSequence: [
        { jobId: 'mock-import-job-1', status: 'COMPLETED', gamesImported: 0, gamesSkipped: 0, gamesFound: 0 },
      ],
    });
    await importAsGuest(page);

    // 2. The page says no games were found and points to the period; there is no "Fetch weaknesses".
    await expect(page.getByText('No games found for carlsen in the last 3 months.')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Fetch weaknesses$/i })).toHaveCount(0);
    // A different state from "Import finished": no success mark either (J05, #956).
    await expect(page.getByText('Import finished')).toHaveCount(0);
    await expect(page.getByText('task_alt')).toHaveCount(0);
  });

  test('J05: a failed import gives one plain sentence and Retry, without technical text', async ({ page }) => {
    // 1. The import fails with a technical reason.
    await setupJourneyApiMocks(page, {
      authenticated: false,
      jobStatusSequence: [
        {
          jobId: 'mock-import-job-1',
          status: 'FAILED',
          gamesImported: 0,
          gamesSkipped: 0,
          failureReason: 'CHESS_COM_UNREACHABLE',
          errorMessage: 'Timed out after 5000ms waiting for the Chess.com request lock',
        },
      ],
    });
    await importAsGuest(page);

    // 2. One plain sentence and Retry; the technical text is not shown.
    await expect(page.getByText("Chess.com didn't answer. Try again in a few minutes.")).toBeVisible();
    await expect(page.getByRole('button', { name: /^Retry$/ })).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Timed out');
  });

  test('J05: when checking the import fails, the page keeps trying and shows "Reconnecting…"', async ({ page }) => {
    // 1. The import starts, then the server stops answering.
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.route('**/api/jobs/*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await importAsGuest(page);

    // 2. The page shows "Reconnecting…" instead of an error asking for a refresh.
    await expect(page.getByText('Reconnecting…')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText(/Refresh the page/i)).toHaveCount(0);
  });

  test('J05 signed in: the connected account is shown as fixed text, changed only through Disconnect', async ({ page }) => {
    // 1. A signed-in user with a connected account opens Import.
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT] });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });

    // 2. The name is text, not a box to type in; Disconnect is the way to change it.
    await expect(page.getByText(DEFAULT_MOCK_ACCOUNT.username).first()).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Chess.com Username' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Disconnect$/ }).first()).toBeVisible();
  });

  test('J05: reloading mid-import in the same browser carries on and finishes', async ({ page }) => {
    // 1. Start an import that takes a few checks to finish.
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await importAsGuest(page);
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toBeVisible();

    // 2. Reload the page; the import is still tracked and finishes.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Import finished')).toBeVisible({ timeout: 10_000 });
  });

  test('J05 analysis: Exact-Position Analysis with no games says to import', async ({ page }) => {
    // 1. A signed-in user with no imported games opens Exact-Position Analysis.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    await scriptAnalysis(page, { state: 'NO_GAMES' });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page says to import games first.
    await expect(page.getByText('Import your games to start.')).toBeVisible();
  });

  test('J05 analysis: games that are not analysed offer "Analyze my games", which starts it', async ({ page }) => {
    // 1. Games are imported but not analysed.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    const analysis = await scriptAnalysis(page, { state: 'NOT_ANALYSED' });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText("Your games haven't been analysed yet.")).toBeVisible();

    // 2. Pressing the button starts the analysis and the page shows its progress.
    await page.getByRole('button', { name: 'Analyze my games' }).click();
    await expect(page.getByText('Analysing your games… 0 of 300 positions')).toBeVisible();
    expect(analysis.starts()).toBe(1);
  });

  test('J05 analysis: before the first position is found, a running analysis does not blame the filters', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    await scriptAnalysis(page, { state: 'RUNNING', positionsAnalysed: 0, positionsTotal: 300 });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Analysing your games… 0 of 300 positions')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('No recurring weaknesses found with these filters.')).toHaveCount(0);
  });

  test('J05 analysis: a running analysis shows its progress and survives a reload', async ({ page }) => {
    // 1. An analysis is running when the page opens.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    await scriptAnalysis(page, { state: 'RUNNING', positionsAnalysed: 120, positionsTotal: 300 });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Analysing your games… 120 of 300 positions')).toBeVisible();

    // 2. After a reload the page still shows it, and no engine name appears.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Analysing your games… 120 of 300 positions')).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/Stockfish/i);
  });

  test('J05 analysis: new games since the last analysis offer "Analyze new games"', async ({ page }) => {
    // 1. An analysis finished, then 12 more games were imported.
    await setupJourneyApiMocks(page, { authenticated: true });
    await scriptAnalysis(page, { state: 'ANALYSED', newGamesSinceAnalysis: 12 });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page counts the new games and offers to analyse them.
    await expect(page.getByText('12 new games since the last analysis.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Analyze new games' })).toBeVisible();
  });

  test('J05 analysis: an analysis that stopped can be continued', async ({ page }) => {
    // 1. An analysis stopped part-way.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    await scriptAnalysis(page, { state: 'STOPPED', positionsAnalysed: 120, positionsTotal: 300 });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page says so and offers Continue.
    await expect(page.getByText('Analysis stopped.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
  });

  test('J05 analysis: the Weakness Library with games that are not analysed offers "Analyze my games"', async ({ page }) => {
    // 1. Games are imported but not analysed, and no clusters exist.
    await setupJourneyApiMocks(page, { authenticated: true, recurringWeaknesses: [] });
    await scriptAnalysis(page, { state: 'NOT_ANALYSED' });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });

    // 2. The library says why there is nothing to build from, with the same button.
    await expect(page.getByText('Your games need analysing before weaknesses can be found.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Analyze my games' })).toBeVisible();
  });

  for (const [state, line, button] of [
    [{ state: 'ANALYSED', newGamesSinceAnalysis: 12 }, '12 new games since the last analysis.', 'Analyze new games'],
    [{ state: 'STOPPED', positionsAnalysed: 120, positionsTotal: 300 }, 'Analysis stopped.', 'Continue'],
    [{ state: 'PARTLY_ANALYSED', positionsAnalysed: 120, positionsTotal: 300 }, 'Analysis stopped.', 'Continue'],
  ] as const) {
    test(`J05 analysis: "${button}" on ${state.state} sends one start request and shows the progress`, async ({ page }) => {
      await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
      const analysis = await scriptAnalysis(page, state);
      await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
      await expect(page.getByText(line)).toBeVisible();

      await page.getByRole('button', { name: button }).click();
      await expect(page.getByText('Analysing your games… 0 of 300 positions')).toBeVisible();
      expect(analysis.starts()).toBe(1);

      // The count follows the server.
      analysis.set({ state: 'RUNNING', positionsAnalysed: 40, positionsTotal: 300 });
      await expect(page.getByText('Analysing your games… 40 of 300 positions')).toBeVisible();
    });
  }

  test('J05 analysis: "Analyze my games" on the Weakness Library starts the same analysis, with no Build clusters', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, recurringWeaknesses: [] });
    await page.route('**/api/weaknesses/recurring/freshness*', (route) =>
      route.fulfill({ json: { built: false, completedAt: null, newAnalyzedGames: null } })
    );
    const analysis = await scriptAnalysis(page, { state: 'NOT_ANALYSED' });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Analyze my games' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Build clusters' })).toHaveCount(0);

    const started = page.waitForRequest((r) => /\/api\/analysis\/start$/.test(r.url()));
    await page.getByRole('button', { name: 'Analyze my games' }).click();
    expect((await started).postDataJSON()).toEqual({ accountId: DEFAULT_MOCK_ACCOUNT.id });
    await expect(page.getByText('Analysing your games… 0 of 300 positions')).toBeVisible();
    expect(analysis.starts()).toBe(1);
  });

  test('J05 analysis: a guest starts by username, and the progress is still readable after a reload', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('chessecho_username', 'carlsen'));
    await setupJourneyApiMocks(page, { authenticated: false, weaknesses: [] });
    // As the backend does (#897): a guest reads the run only with the token the start returned.
    let started = false;
    const running = { state: 'RUNNING', positionsAnalysed: 120, positionsTotal: 300 };
    await page.route('**/api/analysis/status*', (route) => {
      if (!started) return route.fulfill({ json: { state: 'NOT_ANALYSED' } });
      return route.request().headers()['x-analysis-token'] === 'guest-token'
        ? route.fulfill({ json: running })
        : route.fulfill({ status: 401, json: { error: 'UNAUTHENTICATED' } });
    });
    await page.route('**/api/analysis/start', (route) => {
      started = true;
      expect(route.request().postDataJSON()).toEqual({ username: 'carlsen' });
      return route.fulfill({ status: 202, json: { ...running, accessToken: 'guest-token' } });
    });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Analyze my games' }).click();
    await expect(page.getByText('Analysing your games… 120 of 300 positions')).toBeVisible();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Analysing your games… 120 of 300 positions')).toBeVisible();
  });

  test('after the import, one quiet line shows the games being prepared for similar-position search', async ({ page }) => {
    // The account's preparation state and counts.
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await page.route('**/api/similarity/preparation*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'RUNNING', preparedPositions: 120, totalPositions: 300 }) })
    );
    await importAsGuest(page);
    await expect(page.getByText('Import finished')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Getting your games ready for similar-position search: 120 of 300 positions.')).toBeVisible();
  });

  test('J05 signed in: signing out mid-import shows no progress, and signing in again follows the running import', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], jobStatusSequence: adoptedSequence });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Start Import/i }).click();
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toBeVisible();

    // 1. Signing out drops the progress; nothing is carried over.
    await page.getByRole('button', { name: /Sign out/i }).click();
    await expect(page.getByRole('banner').getByRole('link', { name: /Sign In/i })).toBeVisible();
    await page.evaluate(() => { window.location.hash = 'import'; });
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toHaveCount(0);

    // 2. Signing in again and pressing Import follows the import that is still running.
    await adoptRunningImport(page);
    await page.goto('/login');
    await page.getByLabel(/Email/i).fill('player@example.com');
    await page.getByLabel(/^Password/i).fill('password123');
    await page.getByRole('button', { name: /^Sign in$/ }).click();
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Start Import/i }).click();
    await expect(page.getByText(/An import for this account is already running \(.+\)\./)).toBeVisible();
  });
});

// A running import or analysis shows on the "Import Games" header tab, from every tab (flowchart 2.5; #835).
test.describe('J05: header progress badge', () => {
  const RUNNING = { jobId: 'mock-import-job-1', status: 'PROCESSING', gamesImported: 5, gamesSkipped: 0 };
  const TABS = ['weaknesses', 'puzzles', 'game-analysis', 'progress', 'weakness-analysis', 'import'];
  const badge = (page: Page) => page.getByRole('banner').getByTestId('job-badge');
  const openTab = (page: Page, tab: string) => page.evaluate((t) => { window.location.hash = t; }, tab);

  test('while an import runs the badge shows its progress on every tab, in plain words', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: [RUNNING] });
    await importAsGuest(page);
    for (const tab of TABS) {
      await openTab(page, tab);
      await expect(badge(page), `#${tab}`).toHaveText('Importing games: 5');
    }
    await expect(page.getByRole('banner')).not.toContainText(/QUEUED|PROCESSING|COMPLETED|FAILED/);
  });

  test('while an account analysis runs the same badge shows its progress, and goes when it stops', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true });
    const analysis = await scriptAnalysis(page, { state: 'RUNNING', positionsAnalysed: 120, positionsTotal: 300 });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(badge(page)).toHaveText('Analysing 40%');
    analysis.set({ state: 'STOPPED', positionsAnalysed: 150, positionsTotal: 300 });
    await expect(badge(page)).toHaveCount(0);
  });

  for (const outcome of ['COMPLETED', 'FAILED']) {
    test(`the badge goes when the import is ${outcome}, even from another tab`, async ({ page }) => {
      await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: [RUNNING, { ...RUNNING, status: outcome }] });
      await importAsGuest(page);
      await expect(badge(page)).toBeVisible();
      await openTab(page, 'puzzles');
      await expect(badge(page)).toHaveCount(0, { timeout: 10_000 });
    });
  }

  test('the badge goes at sign-out and does not come back after a reload', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], jobStatusSequence: [RUNNING] });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Start Import/i }).click();
    await expect(badge(page)).toBeVisible();
    await page.getByRole('button', { name: /Sign out/i }).click();
    await expect(badge(page)).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('banner').getByRole('link', { name: /Sign In/i })).toBeVisible();
    await expect(badge(page)).toHaveCount(0);
  });

  test('a reload with no running job shows no badge', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('banner').getByRole('button', { name: 'Import Games' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(badge(page)).toHaveCount(0);
  });

  test('an import and an analysis share one badge that overlaps nothing at 1280 px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      jobStatusSequence: [{ ...RUNNING, gamesImported: 12_000, accountId: DEFAULT_MOCK_ACCOUNT.id }],
    });
    await scriptAnalysis(page, { state: 'RUNNING', positionsAnalysed: 300, positionsTotal: 300 });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Start Import/i }).click();
    await expect(badge(page)).toHaveText('Importing games: 12,000 · Analysing 100%');
    await expect(badge(page)).toHaveCount(1);

    const header = page.getByRole('banner');
    const label = await header.getByRole('button', { name: 'Import Games' }).getByText('Import Games').boundingBox();
    const shown = await badge(page).boundingBox();
    const bar = await header.boundingBox();
    const signOut = await header.getByRole('button', { name: /Sign out/i }).boundingBox();
    if (!label || !shown || !bar || !signOut) throw new Error('the header is not rendered');
    expect(shown.y, 'clear of the tab label').toBeGreaterThanOrEqual(label.y + label.height);
    expect(shown.y + shown.height, 'inside the header').toBeLessThanOrEqual(bar.y + bar.height);
    // The badge takes no width from the header, so the account controls stay on screen.
    expect(signOut.x + signOut.width, 'Sign out on screen').toBeLessThanOrEqual(1280);
    for (const name of ['My Games', 'Progress']) {
      const tab = await header.getByRole('button', { name }).boundingBox();
      if (!tab) throw new Error(`${name} is not rendered`);
      expect(shown.y, `clear of ${name}`).toBeGreaterThanOrEqual(tab.y + tab.height - 1);
    }
  });
});

// Runs on the mocked API by default and on the real backend with JOURNEY_BACKEND=real (issue #911).
test.describe('J05 happy path @real', () => {
  test('connect the Chess.com account, import its games, and see the import finish', async ({ page }) => {
    // The counts the job reports add up to the games the mock lists, as on the real backend.
    const finished = [FINISHED_AFTER_ONE_POLL[0], { ...FINISHED_AFTER_ONE_POLL[1], gamesImported: 1, gamesSkipped: 0 }];
    await prepare(page, 'signedIn', { accounts: [], jobStatusSequence: finished });
    await walkImport(page);
  });
});

// Tests added by the delivery audit (G12): agreed states that had no test.
test.describe('Import: agreed states without a test (G12)', () => {
  test('after about a minute of failed status checks the page says it cannot reach ChessProbe, with Try again', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.route('**/api/jobs/*', (route) => route.abort('connectionrefused'));
    await page.clock.install();
    await importAsGuest(page);
    // Jump only once a check has failed: before that, no check is scheduled and the jump would skip nothing.
    await expect(page.getByText('Reconnecting…')).toBeVisible();
    await page.clock.fastForward('01:10');
    await expect(page.getByText("Can't reach ChessProbe right now")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('after Disconnect a running import carries on, and connecting the same name again shows it', async ({ page }) => {
    const running = { jobId: 'mock-import-job-9', status: 'PROCESSING', gamesImported: 5, gamesSkipped: 0 };
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], jobStatusSequence: [running] });
    let connected = true;
    await page.route('**/api/accounts', (route) => {
      if (route.request().method() === 'POST') connected = true;
      return route.fulfill({ status: route.request().method() === 'POST' ? 200 : 200, contentType: 'application/json', body: JSON.stringify(route.request().method() === 'POST' ? DEFAULT_MOCK_ACCOUNT : connected ? [DEFAULT_MOCK_ACCOUNT] : []) });
    });
    await page.route('**/api/accounts/*/connection', (route) => {
      connected = false;
      return route.fulfill({ status: 204 });
    });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    let importRequests = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/games/import')) importRequests += 1;
    });
    await page.getByRole('button', { name: /Start Import/i }).click();
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toBeVisible();
    await page.getByRole('button', { name: /^Disconnect$/ }).first().click();
    await page.getByLabel('Chess.com Username').fill(DEFAULT_MOCK_ACCOUNT.username);
    await page.getByRole('button', { name: /Connect Chess\.com account/i }).click();
    await expect(page.getByText('An import for this account is already running.')).toBeVisible();

    // The account is listed again: its games show, and nothing asked for another import.
    await page.evaluate(() => { window.location.hash = 'game-analysis'; });
    await expect(page.getByText(DEFAULT_MOCK_GAME.blackUsername).first()).toBeVisible();
    expect(importRequests).toBe(1);
  });
});
