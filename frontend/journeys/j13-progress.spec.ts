import { test, expect } from '@playwright/test';
import { setupJourneyApiMocks } from './fixtures/mockApi';

/*
 * J13 Progress (flowchart 2.6): a header tab where a signed-in user sees whether they are improving on the
 * weaknesses they practise. Mocks follow the #903 (clusters) and #904 (exact positions) endpoints.
 */

test.describe('Journey J13: Progress', () => {
  test('the header has a Progress tab for a signed-in user', async ({ page }) => {
    // 1. A signed-in user opens the app.
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });

    // 2. The header has a Progress tab, and it opens the Progress page.
    await page.getByRole('button', { name: 'Progress', exact: true }).click();
    await expect(page).toHaveURL(/#progress/);
  });

  test('a guest is asked to sign in to see progress', async ({ page }) => {
    // 1. A signed-out visitor opens the Progress tab.
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/#progress', { waitUntil: 'domcontentloaded' });

    // 2. The page says to sign in and offers Sign in and Register.
    await expect(page.getByText('Sign in to see your progress.')).toBeVisible();
    // Scoped to the page: the header has its own "Sign In" link.
    await expect(page.locator('main').getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
    await expect(page.locator('main').getByRole('link', { name: 'Register' })).toBeVisible();
  });

  // #903: one row per practised weakness, biggest change first.
  const CLUSTER_ROWS = [
    { clusterId: 'c-dyn-1', clusterType: 'DYNAMIC', rank: 1, headlineBand: 'BLUNDER', rateBefore: 40, rateNow: 20, change: -50, trend: 'IMPROVING', gamesBefore: 10, gamesAfter: 8, evaluatedOccurrences: 20, unevaluatedOccurrences: 0 },
    { clusterId: 'c-str-1', clusterType: 'STRUCTURAL', rank: 1, headlineBand: 'MISTAKE', rateBefore: 30, rateNow: 36, change: 20, trend: 'WORSE', gamesBefore: 12, gamesAfter: 5, evaluatedOccurrences: 20, unevaluatedOccurrences: 0 },
  ];
  // #904: the exact positions the user has practised (one page).
  const POSITION_ROWS = [
    { positionId: '550e8400-e29b-41d4-a716-446655440099', playerColor: 'WHITE', fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', headlineBand: 'MISTAKE', rateBefore: 33.3, rateNow: 25, change: -25, trend: 'IMPROVING', gamesBefore: 12, gamesAfter: 6 },
  ];

  const POSITION_PAGE = { page: 0, size: 100, totalElements: 1, totalPages: 1, hasNext: false, positions: POSITION_ROWS };
  const CLUSTER_POINT = { inaccuracyRate: 20, mistakeRate: 20, blunderRate: 40, playedWellRate: 20, evaluatedOccurrences: 10, games: 8 };
  const CLUSTER_GRAPH = {
    clusterId: 'c-dyn-1',
    baseline: { ...CLUSTER_POINT, startedAt: '2026-01-01T00:00:00Z' },
    points: [{ ...CLUSTER_POINT, blunderRate: 20, playedWellRate: 40, startedAt: '2026-02-01T00:00:00Z' }],
    currentIntervalState: 'MEASURED_OPEN',
    undatedExcluded: 0,
  };

  async function openProgress(page: import('@playwright/test').Page, clusterRows: object[] = CLUSTER_ROWS) {
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.route('**/api/progress/weaknesses?*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(clusterRows) })
    );
    await page.route('**/api/progress/positions*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(POSITION_PAGE) })
    );
    await page.route('**/api/progress/weaknesses/*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CLUSTER_GRAPH) })
    );
    await page.goto('/#progress', { waitUntil: 'domcontentloaded' });
  }

  test('each practised weakness is a row with its headline rate then and now, its trend and the games measured', async ({ page }) => {
    await openProgress(page);

    // The biggest change first: the Dynamic blunder rate halved, then the Structural mistake rate rose.
    const rows = page.getByRole('listitem').filter({ hasText: /weakness \d/ });
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Dynamic weakness 1');
    await expect(rows.nth(0)).toContainText('Blunder rate 40% → 20%');
    await expect(rows.nth(0)).toContainText('Improving');
    await expect(rows.nth(0)).toContainText('18 games');
    await expect(rows.nth(1)).toContainText('Structural weakness 1');
    await expect(rows.nth(1)).toContainText('Mistake rate 30% → 36%');
    await expect(rows.nth(1)).toContainText('Worse');
  });

  test('a row opens a graph of its intervals, and "Back to Progress" returns', async ({ page }) => {
    await openProgress(page);
    await page.getByRole('listitem').filter({ hasText: 'Dynamic weakness 1' }).getByRole('button').first().click();

    // data-testid="progress-chart" is a test hook the shared progress chart is expected to expose.
    await expect(page.locator('[data-testid="progress-chart"]')).toBeVisible();
    await page.getByRole('button', { name: 'Back to Progress' }).click();
    await expect(page.getByText('Dynamic weakness 1')).toBeVisible();
  });

  for (const row of ['Dynamic weakness 1', 'Mistake rate 33.3% → 25%']) {
    test(`"Practise" on a row opens the shared practice view, and "Back to Progress" returns (PO-DEC-30, #956): ${row}`, async ({ page }) => {
      await openProgress(page);
      await page.getByRole('listitem').filter({ hasText: row }).getByRole('button', { name: 'Practise' }).click();
      await expect(page).toHaveURL(/#puzzles/);
      await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
      await page.getByRole('button', { name: 'Back to Progress' }).click();
      await expect(page).toHaveURL(/#progress/);
      await expect(page.getByText('Dynamic weakness 1')).toBeVisible();
    });
  }

  test('leaving Progress while a weakness is opening does not pull you into practice (#956)', async ({ page }) => {
    await openProgress(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/puzzles?*clusterId=*', async (route) => {
      await held;
      await route.fallback();
    });
    await page.getByRole('listitem').filter({ hasText: 'Dynamic weakness 1' }).getByRole('button', { name: 'Practise' }).click();
    await page.getByRole('button', { name: 'Weakness Library', exact: true }).click();
    await expect(page).toHaveURL(/#weaknesses/);
    release();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/#weaknesses/);
  });

  test('the exact positions you have practised are a second section', async ({ page }) => {
    await openProgress(page);
    await expect(page.getByRole('heading', { name: 'Exact positions' })).toBeVisible();
    await expect(page.getByText('Mistake rate 33.3% → 25%')).toBeVisible();
  });

  test('the trend is Steady within 10 percent and "Too early to tell" with fewer than 5 games', async ({ page }) => {
    // #903: trend is STEADY within 10 percent, INSUFFICIENT_DATA under 5 measured games on a side.
    await openProgress(page, [
      { clusterId: 'c-a', clusterType: 'DYNAMIC', rank: 1, headlineBand: 'MISTAKE', rateBefore: 30, rateNow: 31, change: 3, trend: 'STEADY', gamesBefore: 10, gamesAfter: 10, evaluatedOccurrences: 20, unevaluatedOccurrences: 0 },
      { clusterId: 'c-b', clusterType: 'STRUCTURAL', rank: 1, headlineBand: 'BLUNDER', rateBefore: 50, rateNow: 100, change: 100, trend: 'INSUFFICIENT_DATA', gamesBefore: 10, gamesAfter: 2, evaluatedOccurrences: 12, unevaluatedOccurrences: 0 },
    ]);
    const rows = page.getByRole('listitem').filter({ hasText: /weakness \d/ });
    await expect(rows.filter({ hasText: 'Dynamic weakness 1' })).toContainText('Steady');
    const early = rows.filter({ hasText: 'Structural weakness 1' });
    await expect(early).toContainText('Too early to tell');
    await expect(early).toContainText('Blunder rate 50% → 100%');
    await expect(early).not.toContainText('Worse');
  });

  test('unanalysed occurrences are said, and a row with none analysed shows only that line', async ({ page }) => {
    await openProgress(page, [
      { ...CLUSTER_ROWS[0], evaluatedOccurrences: 3, unevaluatedOccurrences: 9 },
      { ...CLUSTER_ROWS[1], headlineBand: null, rateBefore: null, rateNow: null, change: null, trend: 'INSUFFICIENT_DATA', gamesBefore: 0, gamesAfter: 0, evaluatedOccurrences: 0, unevaluatedOccurrences: 12 },
    ]);
    const rows = page.getByRole('listitem').filter({ hasText: /weakness \d/ });
    await expect(rows.nth(0)).toContainText('Blunder rate 40% → 20%');
    await expect(rows.nth(0)).toContainText('9 of 12 not analysed yet');
    await expect(rows.nth(1)).toContainText('12 of 12 not analysed yet');
    await expect(rows.nth(1)).not.toContainText('%');
    await expect(rows.nth(1)).not.toContainText('Too early to tell');
  });

  // Loading, error, empty and no-account states (F169).
  test('Progress says it is loading, then shows the rows', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/progress/weaknesses?*', async (route) => {
      await gate;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CLUSTER_ROWS) });
    });
    await page.route('**/api/progress/positions*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(POSITION_PAGE) }));
    await page.goto('/#progress', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Loading your progress…')).toBeVisible();
    release();
    await expect(page.getByText('Dynamic weakness 1')).toBeVisible();
  });

  test('a failed load says so plainly and Retry loads the rows', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true });
    let failed = false;
    await page.route('**/api/progress/weaknesses?*', (route) => {
      if (!failed) {
        failed = true;
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CLUSTER_ROWS) });
    });
    await page.route('**/api/progress/positions*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(POSITION_PAGE) }));
    await page.goto('/#progress', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText("We couldn't load your progress.")).toBeVisible();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText('Dynamic weakness 1')).toBeVisible();
  });

  test('with no connected account it points to Import', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [] });
    await page.goto('/#progress', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Connect your Chess.com account on the Import page to see your progress.')).toBeVisible();
    await page.getByRole('button', { name: 'Go to Import' }).click();
    await expect(page).toHaveURL(/#import/);
  });

  test('with nothing practised yet it points to the Weakness Library', async ({ page }) => {
    await openProgress(page, []);
    await expect(page.getByText("You haven't practised a weakness yet. Practise one in the Weakness Library to see your progress here.")).toBeVisible();
    await page.getByRole('button', { name: 'Go to Weakness Library' }).click();
    await expect(page).toHaveURL(/#weaknesses/);
  });

  // Added by the delivery audit (G12): agreed states that had no test.
  test('a graph that fails to load says so with Retry', async ({ page }) => {
    await openProgress(page);
    await page.route('**/api/progress/weaknesses/*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await page.getByRole('listitem').filter({ hasText: 'Dynamic weakness 1' }).getByRole('button').first().click();
    await expect(page.getByText(/couldn't load/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  test('an exact-position row opens the per-position progress view, with Back to Progress', async ({ page }) => {
    await openProgress(page);
    const positionId = POSITION_ROWS[0].positionId;
    await page.route(`**/api/positions/${positionId}/progress*`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        positionId, playerColor: 'WHITE',
        baseline: { occurredAt: '2026-01-01T00:00:00Z', mistakeRate: 33.3, winRate: 40, sourceEncounterCount: 12 },
        points: [{ checkpointId: '550e8400-e29b-41d4-a716-446655440001', occurredAt: '2026-02-01T00:00:00Z', mistakeRate: 25, winRate: 50, attempts: 6, open: true }],
        currentIntervalState: 'MEASURED_OPEN', excludedUndatedEncounters: 0, mistakeRateChange: -25, winRateChange: 25,
        assessment: 'You are making fewer mistakes at this position, and your win rate has increased.',
      }) })
    );
    // The row's colour and the lower bound of its Mistake band.
    const request = page.waitForRequest((r) => r.url().includes(`/api/positions/${positionId}/progress`));
    await page.getByRole('region', { name: 'Exact positions' }).getByRole('listitem').first().getByRole('button').first().click();
    const query = new URL((await request).url()).searchParams;
    expect([query.get('playerColor'), query.get('minEvalLoss')]).toEqual(['WHITE', '0.8']);
    await expect(page.locator('[data-testid="progress-chart"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Progress' })).toBeVisible();
  });
});
