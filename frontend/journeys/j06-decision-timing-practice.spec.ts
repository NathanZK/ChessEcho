import { test, expect } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_LONG_DECISION, DEFAULT_MOCK_ACCOUNT } from './fixtures/mockApi';

test.describe('Journey J06: Decision Timing Practice & Return Flow', () => {
  test('user opens decision timing, launches practice outlier, verifies continuous stopwatch, and exits back to decision timing', async ({
    page,
  }) => {
    // 1. Declare and setup mocked API boundary with long decision outliers
    await setupJourneyApiMocks(page, {
      authenticated: true,
      longDecisions: [DEFAULT_MOCK_LONG_DECISION],
    });

    // 2. Navigate to decision timing tab
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });

    // 3. Verify Decision Timing header and populated cards
    await expect(page.getByRole('heading', { name: 'Decision Timing', level: 2 })).toBeVisible();
    const practiceButton = page.getByRole('button', { name: /Practice this decision/i });
    await expect(practiceButton).toBeVisible();

    // 4. Click the timed practice action to enter the practice shell
    await practiceButton.click();

    // 5. Verify transition to practice puzzles tab in practice mode
    await expect(page).toHaveURL(/#puzzles/);
    const boardArea = page.locator('[data-testid="practice-board-area"]');
    await expect(boardArea).toBeVisible();

    // 6. Verify continuous stopwatch timer is active and running
    await expect(page.getByText(/0:0[0-9]/).first()).toBeVisible({ timeout: 5000 });

    // 7. Verify pre-attempt secrecy: played move is concealed before move attempt
    await expect(page.getByText('Original Game Move:')).toHaveCount(0);

    // 8. Exit exploration back to originating tab
    // One way back, "Back to …" (F122, R06); exiting an exploration returns to the solved position instead (F123).
    const backButton = page.getByRole('button', { name: /^Back to / }).first();
    await expect(backButton).toBeVisible();
    await backButton.click();

    // 9. Verify return to originating Decision Timing tab
    await expect(page).toHaveURL(/#long-decisions/);
    await expect(page.getByRole('heading', { name: 'Decision Timing', level: 2 })).toBeVisible();
  });

  /*
   * Agreed J06 behavior (flowchart 3.1). The request parameters are PROVISIONAL until backend #905 defines them:
   * `minSeverity` (at least that band, for each decision's own speed) and an optional `timeControl` (omitted means
   * all speeds). Tests marked test.fail() fail on purpose; each says what is not built yet.
   */
  const LONG_DECISION_REQUEST = /\/api\/positions\/long-decisions/;

  test('the page opens on all speeds and "Significant and above", and asks the server for exactly that', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    const request = page.waitForRequest(
      (r) => LONG_DECISION_REQUEST.test(r.url()) && r.url().includes('minSeverity=SIGNIFICANT') && !r.url().includes('timeControl=')
    );
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await request;
    await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('speed chips and the severity menu are sent to the server together', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    for (const name of ['All', 'Bullet', 'Blitz', 'Rapid', 'Classical']) {
      await expect(page.getByRole('button', { name, exact: true }), name).toBeVisible();
    }
    await expect(page.getByLabel('Severity').locator('option')).toHaveText(['Significant and above', 'Minor and above', 'Critical only']);

    const request = page.waitForRequest(
      (r) => LONG_DECISION_REQUEST.test(r.url()) && r.url().includes('timeControl=RAPID') && r.url().includes('minSeverity=CRITICAL')
    );
    await page.getByRole('button', { name: 'Rapid', exact: true }).click();
    await page.getByLabel('Severity').selectOption({ label: 'Critical only' });
    await request;
  });

  test('a line under the filters says what the bands mean for the chosen speed', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Rapid', exact: true }).click();
    await expect(page.getByText('Rapid: Significant from 60 s, Critical from 120 s')).toBeVisible();
  });

  test('a card has "View game" and its clock time, and the page has no counter, toggle or eyebrow', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('link', { name: 'View game' })).toBeVisible();
    await expect(page.getByText('15.4 s').first()).toBeVisible();

    const main = page.locator('main');
    await expect(main).not.toContainText('TEMPO ANALYSIS');
    await expect(main).not.toContainText(/Loaded:/);
    await expect(page.getByRole('button', { name: /^(Grid|List)$/ })).toHaveCount(0);
    await expect(page.getByText(/not move quality/i)).toHaveCount(1);
  });

  test('with nothing to show it says so and offers "Clear filters"', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('No long decisions found with these filters.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear filters' })).toBeVisible();
  });

  test('a decision card has "Find similar positions"', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Find similar positions' }).first()).toBeVisible();
  });

  test("a signed-in user asks only for the connected account's decisions", async ({ page }) => {
    // The server refuses other accounts (F121; backend #905); the page must never ask for one.
    const asked: string[] = [];
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    page.on('request', (request) => {
      if (request.url().includes('/api/positions/long-decisions')) asked.push(new URL(request.url()).searchParams.get('accountId') ?? '');
    });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /Practice this decision/i })).toBeVisible();
    expect(asked.length).toBeGreaterThan(0);
    for (const id of asked) expect(id).toBe(String(DEFAULT_MOCK_ACCOUNT.id));
  });

  test('a signed-out visitor is offered Sign in beside Go to Import, and nothing is asked', async ({ page }) => {
    const asked: string[] = [];
    await setupJourneyApiMocks(page, { authenticated: false });
    page.on('request', (request) => {
      if (LONG_DECISION_REQUEST.test(request.url())) asked.push(request.url());
    });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Sign in to see your positions.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to Import' })).toBeVisible();
    expect(asked).toHaveLength(0);
  });

  test('returning from practice keeps the speed, the severity and the place in the list', async ({ page }) => {
    const longDecisions = Array.from({ length: 12 }, (_, i) => ({ ...DEFAULT_MOCK_LONG_DECISION, id: `6ba7b810-9dad-11d1-80b4-00c04fd430${10 + i}`, opponentUsername: `opponent-${i}` }));
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Rapid', exact: true }).click();
    await page.getByLabel('Severity').selectOption({ label: 'Critical only' });
    const card = page.getByTestId('board-card').filter({ has: page.getByText('Opponent: opponent-11', { exact: true }) });
    await card.getByRole('button', { name: 'Practice this decision' }).click();
    await expect(page).toHaveURL(/#puzzles/);
    await page.getByRole('button', { name: 'Back to Decision Timing' }).click();
    await expect(page.getByRole('button', { name: 'Rapid', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Severity')).toHaveValue('CRITICAL');
    await expect(card).toBeInViewport();
  });

  test('"Find similar positions" searches that position, and Back returns', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    const search = page.waitForRequest((r) => r.url().includes('/api/positions/similar'));
    await page.getByRole('button', { name: 'Find similar positions' }).click();
    await expect(page).toHaveURL(/#similar-positions\?fen=/);
    expect(new URL((await search).url()).searchParams.get('fen')).toBe(DEFAULT_MOCK_LONG_DECISION.fen);
    await expect(page.getByLabel('FEN Position')).toHaveValue(DEFAULT_MOCK_LONG_DECISION.fen);
    await page.getByRole('button', { name: 'Back to Decision Timing' }).click();
    await expect(page).toHaveURL(/#long-decisions/);
  });

  // Loading, error and no-account states use the Exact-Position wording (F120, F169).
  test('Decision Timing says it is loading, then shows the decisions', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/positions/long-decisions*', async (route) => {
      await gate;
      await route.fallback();
    });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Loading your positions…')).toBeVisible();
    release();
    await expect(page.getByRole('button', { name: /Practice this decision/i })).toBeVisible();
  });

  test('a failed load says so plainly and Retry loads the decisions', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    let failed = false;
    await page.route('**/api/positions/long-decisions*', (route) => {
      if (!failed) {
        failed = true;
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      }
      return route.fallback();
    });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText("We couldn't load your positions.")).toBeVisible();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('button', { name: /Practice this decision/i })).toBeVisible();
  });

  test('with no connected account it points to Import', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Connect your Chess.com account on the Import page to see your positions.')).toBeVisible();
    await page.getByRole('button', { name: 'Go to Import' }).click();
    await expect(page).toHaveURL(/#import/);
  });
});
