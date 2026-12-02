import { test, expect, type Page } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_ACCOUNT, DEFAULT_MOCK_PUZZLE } from './fixtures/mockApi';
import { prepare } from './support/journeyEnv';
import { walkImport } from './happy/walks';

/*
 * J05 Game import (guest and signed in): import brings the games in and extracts their positions; it does
 * no engine analysis (flowchart 2.5). Tests marked test.fail() fail on purpose; each says what is not built
 * yet. Playwright counts them as passing while they fail and reports them as failures once they pass, which
 * is the signal to remove the marker.
 */

const FINISHED_AFTER_ONE_POLL = [
  { jobId: 'mock-import-job-1', status: 'PROCESSING', gamesImported: 5, gamesSkipped: 0, analysisStatus: 'NOT_STARTED' },
  { jobId: 'mock-import-job-1', status: 'COMPLETED', gamesImported: 15, gamesSkipped: 1, analysisStatus: 'NOT_STARTED' },
];

async function importAsGuest(page: Page) {
  await page.goto('/#import', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Chess.com Username').fill('carlsen');
  await page.getByRole('button', { name: /Start Import/i }).click();
}

/*
 * Where analysis starts (flowchart 2.5): "Analyze my games" on Exact-Position Analysis and on the Weakness
 * Library. The endpoints below are PROVISIONAL until backend #897 defines them: a status for the account and a
 * start that returns at once.
 */
type AnalysisState = {
  state: 'NO_GAMES' | 'NOT_ANALYSED' | 'RUNNING' | 'STOPPED' | 'ANALYSED';
  positionsAnalysed?: number;
  positionsTotal?: number;
  newGamesSinceAnalysis?: number;
};

async function scriptAnalysis(page: Page, initial: AnalysisState) {
  let current = initial;
  let starts = 0;
  await page.route('**/api/analysis/status*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(current) })
  );
  await page.route('**/api/analysis/start', async (route) => {
    starts += 1;
    current = { state: 'RUNNING', positionsAnalysed: 0, positionsTotal: 300 };
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify(current) });
  });
  return { starts: () => starts };
}

test.describe('Journey J05: Game Import (guest and signed in)', () => {
  test('J05 guest: import runs, polling stops, and "Fetch weaknesses" opens the Weakness Library', async ({ page }) => {
    test.fail(true, 'Not built: "Fetch weaknesses" button after an import (F61)');
    // 1. A signed-out visitor types a username and starts the import.
    const mockHandle = await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await importAsGuest(page);

    // 2. The button shows the import is running, then the counts of imported and already imported games.
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toBeVisible();
    await expect(page.getByText('Import Completed Successfully!')).toBeVisible({ timeout: 10_000 });

    // 3. Checking the job stops once it has finished.
    await page.waitForLoadState('networkidle');
    const finalPollCount = mockHandle.getPollCount();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(mockHandle.getPollCount()).toBe(finalPollCount);

    // 4. "Fetch weaknesses" opens the Weakness Library.
    await page.getByRole('button', { name: /^Fetch weaknesses$/i }).click();
    await expect(page).toHaveURL(/#weaknesses/);
  });

  test('J05: a finished import offers no analysis and no practice', async ({ page }) => {
    test.fail(true, 'Not built: Import without analysis or practice buttons (F60, F61)');
    // 1. Import a guest's games until the job finishes.
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await importAsGuest(page);
    await expect(page.getByText(/Import (Completed Successfully!|finished)/)).toBeVisible({ timeout: 10_000 });

    // 2. There is no way to start analysis here and no practice shortcut.
    await expect(page.getByRole('button', { name: /Analyze imported positions|Retry analysis/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Practice Puzzles/i })).toHaveCount(0);
    await expect(page.getByText(/analy[sz]/i)).toHaveCount(0);
  });

  test('J05: the page is titled "Import" and has no breadcrumb, engine name or technical wording', async ({ page }) => {
    test.fail(true, 'Not built: plain Import page copy (F57, F58)');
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
    test.fail(true, 'Not built: plain-word import status (F59)');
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
    test.fail(true, 'Not built: period shortcuts on Import (F62)');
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
          analysisStatus: 'COMPLETED',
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
    await expect(page.getByText('Import Completed Successfully!')).toBeVisible({ timeout: 10_000 });
  });

  // PROVISIONAL (#910): a start request that finds a running import returns that job, marked adopted.
  const ADOPTED_JOB = {
    jobId: 'mock-import-job-9',
    status: 'PROCESSING',
    adopted: true,
    fromDate: '2026-09',
    toDate: '2026-11',
    timeControls: ['BLITZ'],
    gamesImported: 5,
    gamesSkipped: 0,
    analysisStatus: 'NOT_STARTED',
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
    test.fail(true, 'Not built: a running import is adopted, not refused (PO-DEC-01, F167; backend #910)');
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: adoptedSequence });
    await adoptRunningImport(page);
    await importAsGuest(page);

    await expect(page.getByText(/An import for this account is already running \(.+\)\./)).toBeVisible();
    await expect(page.getByText('Your games will appear here when it finishes.')).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: /failed|error/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Fetch weaknesses' })).toBeVisible({ timeout: 10_000 });
  });

  test('J05 signed in: a second import for a running account follows the running one', async ({ page }) => {
    test.fail(true, 'Not built: a running import is adopted, not refused (PO-DEC-01, F167; backend #910)');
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
    test.fail(true, 'Not built: the disconnect note (F166)');
    await openDisconnectable(page);
    await expect(page.getByText('Disconnected. Your games stay saved. Connect again to see them.')).toBeVisible();
  });

  test('J05: after Disconnect every page shows its own no-account line', async ({ page }) => {
    test.fail(true, 'Not built: the no-account line on every page, Progress included (F166, F169)');
    await openDisconnectable(page);
    for (const tab of ['weaknesses', 'puzzles', 'weakness-analysis', 'long-decisions', 'game-analysis', 'progress']) {
      await page.evaluate((t) => { window.location.hash = t; }, tab);
      await expect.soft(page.getByText(/Connect your Chess\.com account/i).first(), `#${tab} no-account line`).toBeVisible();
    }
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
    test.fail(true, 'Not built: Chess.com check of the username (F64; backend #896)');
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
    test.fail(true, 'Not built: Chess.com check of the username (F64; backend #896)');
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

  test('J05: an import that finds no games says so and offers no "Fetch weaknesses"', async ({ page }) => {
    test.fail(true, 'Not built: "No games found" result (F65; backend #896)');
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
  });

  test('J05: a failed import gives one plain sentence and Retry, without technical text', async ({ page }) => {
    test.fail(true, 'Not built: plain failure message (F66; backend #896)');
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
    test.fail(true, 'Not built: quiet retry with "Reconnecting…" (F68)');
    // 1. The import starts, then the server stops answering.
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.route('**/api/jobs/*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await importAsGuest(page);

    // 2. The page shows "Reconnecting…" instead of an error asking for a refresh.
    await expect(page.getByText('Reconnecting…')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText(/Refresh the page/i)).toHaveCount(0);
  });

  test('J05 signed in: the connected account is shown as fixed text, changed only through Disconnect', async ({ page }) => {
    test.fail(true, 'Not built: signed-in import limited to the connected account (F69)');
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
    await expect(page.getByText('Import Completed Successfully!')).toBeVisible({ timeout: 10_000 });
  });

  test('J05 analysis: Exact-Position Analysis with no games says to import', async ({ page }) => {
    test.fail(true, 'Not built: three empty states on Exact-Position Analysis (F73; backend #897)');
    // 1. A signed-in user with no imported games opens Exact-Position Analysis.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    await scriptAnalysis(page, { state: 'NO_GAMES' });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page says to import games first.
    await expect(page.getByText('Import your games to start.')).toBeVisible();
  });

  test('J05 analysis: games that are not analysed offer "Analyze my games", which starts it', async ({ page }) => {
    test.fail(true, 'Not built: "Analyze my games" on Exact-Position Analysis (F73; backend #897)');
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

  test('J05 analysis: a running analysis shows its progress and survives a reload', async ({ page }) => {
    test.fail(true, 'Not built: analysis progress read from the server (F75; backend #897)');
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
    test.fail(true, 'Not built: new-games notice after an analysis (F76; backend #897)');
    // 1. An analysis finished, then 12 more games were imported.
    await setupJourneyApiMocks(page, { authenticated: true });
    await scriptAnalysis(page, { state: 'ANALYSED', newGamesSinceAnalysis: 12 });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page counts the new games and offers to analyse them.
    await expect(page.getByText('12 new games since the last analysis.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Analyze new games' })).toBeVisible();
  });

  test('J05 analysis: an analysis that stopped can be continued', async ({ page }) => {
    test.fail(true, 'Not built: "Analysis stopped" with Continue (F77; backend #897)');
    // 1. An analysis stopped part-way.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    await scriptAnalysis(page, { state: 'STOPPED', positionsAnalysed: 120, positionsTotal: 300 });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page says so and offers Continue.
    await expect(page.getByText('Analysis stopped.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
  });

  test('J05 analysis: the Weakness Library with games that are not analysed offers "Analyze my games"', async ({ page }) => {
    test.fail(true, 'Not built: "Analyze my games" on the Weakness Library (F74; backend #897)');
    // 1. Games are imported but not analysed, and no clusters exist.
    await setupJourneyApiMocks(page, { authenticated: true, recurringWeaknesses: [] });
    await scriptAnalysis(page, { state: 'NOT_ANALYSED' });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });

    // 2. The library says why there is nothing to build from, with the same button.
    await expect(page.getByText('Your games need analysing before weaknesses can be found.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Analyze my games' })).toBeVisible();
  });

  test('after the import, one quiet line shows the games being prepared for similar-position search', async ({ page }) => {
    test.fail(true, 'Not built: preparation progress after an import (F134; backend #908)');
    // PROVISIONAL (#908): the account's preparation state and counts.
    await setupJourneyApiMocks(page, { authenticated: false, jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await page.route('**/api/similarity/preparation*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'RUNNING', preparedPositions: 120, totalPositions: 300 }) })
    );
    await importAsGuest(page);
    await expect(page.getByText(/Import (Completed Successfully!|finished)/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Getting your games ready for similar-position search: 120 of 300 positions.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Analyze imported positions|Retry analysis/i })).toHaveCount(0);
  });

  test('J05 signed in: signing out mid-import shows no progress, and signing in again follows the running import', async ({ page }) => {
    test.fail(true, 'Not built: a running import is adopted after signing in again (F173, F167; backend #910)');
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], jobStatusSequence: adoptedSequence });
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Start Import/i }).click();
    await expect(page.getByRole('button', { name: /Import Job Active.../i })).toBeVisible();

    // 1. Signing out drops the progress; nothing is carried over.
    await page.getByRole('button', { name: /Sign out/i }).click();
    await expect(page.getByRole('link', { name: /Sign In/i })).toBeVisible();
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

// Runs on the mocked API by default and on the real backend with JOURNEY_BACKEND=real (issue #911).
test.describe('J05 happy path @real', () => {
  test('connect the Chess.com account, import its games, and see the import finish', async ({ page }) => {
    await prepare(page, 'signedIn', { accounts: [], jobStatusSequence: FINISHED_AFTER_ONE_POLL });
    await walkImport(page);
  });
});

// Tests added by the delivery audit (G12): agreed states that had no test. Each is expected to fail until built.
test.describe('Import: agreed states without a test (G12)', () => {
  test('after about a minute of failed status checks the page says it cannot reach ChessProbe, with Try again', async ({ page }) => {
    test.fail(true, 'Not built: "Can\'t reach ChessProbe right now" after a minute of failed checks (F68; G12)');
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.route('**/api/jobs/*', (route) => route.abort('connectionrefused'));
    await page.clock.install();
    await importAsGuest(page);
    await page.clock.fastForward('01:10');
    await expect(page.getByText("Can't reach ChessProbe right now")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('after Disconnect a running import carries on, and connecting the same name again shows it', async ({ page }) => {
    test.fail(true, 'Not built: a running import survives Disconnect and is shown when the name is connected again (F166, F167; G12)');
    const running = { jobId: 'mock-import-job-9', status: 'PROCESSING', gamesImported: 5, gamesSkipped: 0, analysisStatus: 'NOT_STARTED' };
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
    await page.getByRole('button', { name: /Start Import/i }).click();
    await page.getByRole('button', { name: /^Disconnect$/ }).first().click();
    await page.getByLabel('Chess.com Username').fill(DEFAULT_MOCK_ACCOUNT.username);
    await page.getByRole('button', { name: /Connect Chess\.com account/i }).click();
    await expect(page.getByText('An import for this account is already running.')).toBeVisible();
  });
});
