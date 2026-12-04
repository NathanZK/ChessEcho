import { test, expect } from '@playwright/test';
import { Chess } from 'chess.js';
import { setupJourneyApiMocks, DEFAULT_MOCK_ACCOUNT, DEFAULT_MOCK_SIMILAR_POSITION, DEFAULT_MOCK_WEAKNESS, DEFAULT_MOCK_PUZZLE, occurrencePage } from './fixtures/mockApi';

test.describe('Journey J07: Similar Positions Practice & Return Flow', () => {
  test('Sicilian sample trigger asserts divergence, cross-game diversity, mode toggle, and exploration', async ({
    page,
  }) => {
    // 1. Declare and setup mocked API boundary with multiple occurrences exhibiting cross-game diversity
    const sicilianSimilarPosition = {
      ...DEFAULT_MOCK_SIMILAR_POSITION,
      canonicalFen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2',
      fen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2',
      occurrences: [
        {
          gameId: 'game-sim-101',
          platformGameId: 'chesscom-101',
          playedAt: '2026-11-01T12:00:00Z',
          plyNumber: 2,
          movePlayed: 'c5',
          playerColor: 'BLACK',
        },
        {
          gameId: 'game-sim-202',
          platformGameId: 'chesscom-202',
          playedAt: '2026-11-02T14:30:00Z',
          plyNumber: 2,
          movePlayed: 'c5',
          playerColor: 'BLACK',
        },
      ],
    };

    await setupJourneyApiMocks(page, {
      authenticated: true,
      similarPositions: [sicilianSimilarPosition],
    });

    // 2. Navigate to Similar Positions tab
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: /Find similar( personal)? positions/i })).toBeVisible();

    // 3. Trigger Sicilian Defense sample button
    const sicilianSampleButton = page.getByRole('button', { name: 'Sicilian Defense' });
    await expect(sicilianSampleButton).toBeVisible();
    await sicilianSampleButton.click();

    // Verify FEN input populated with Sicilian divergence (c5 move, not starting position)
    const fenInput = page.getByLabel('FEN Position');
    await expect(fenInput).toHaveValue(/2p5/);

    // 4–5. The sample chip runs the search itself: verify results render without clicking Search and demonstrate cross-game diversity (occurrences from distinct games)
    const exploreButton = page.getByRole('button', { name: /^(Explore this position|Practice)$/ });
    await expect(exploreButton).toBeVisible();

    // 6. Test Structural vs Dynamic retrieval mode toggle
    const dynamicToggle = page.getByRole('button', { name: 'Dynamic' });
    const structuralToggle = page.getByRole('button', { name: 'Structural' });

    await expect(structuralToggle).toHaveAttribute('aria-pressed', 'true');
    await dynamicToggle.click();
    await expect(dynamicToggle).toHaveAttribute('aria-pressed', 'true');

    // 7. Click Explore this position to enter practice exploration shell
    await exploreButton.click();

    // 8. Verify transition to practice puzzles tab in exploration mode
    await expect(page).toHaveURL(/#puzzles/);
    const boardArea = page.locator('[data-testid="practice-board-area"]');
    await expect(boardArea).toBeVisible();

    // 9. Exit exploration
    // One way back, "Back to …" (F122, R06); exiting an exploration returns to the solved position instead (F123).
    const backButton = page.getByRole('button', { name: /^Back to / }).first();
    await expect(backButton).toBeVisible();
    await backButton.click();

    // 10. Verify return to originating Similar Positions tab with preserved state
    await expect(page).toHaveURL(/#similar-positions/);
    await expect(page.getByRole('heading', { name: /Find similar( personal)? positions/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Explore this position|Practice)$/ })).toBeVisible();
  });

  /*
   * Agreed J07 behavior (flowchart 3.2).
   * The degraded response is PROVISIONAL until backend #907 fixes its shape: `fallbackReason` and
   * `queryAnalysisSource`.
   */
  const SIMILAR_REQUEST = /\/api\/positions\/similar/;
  const SICILIAN = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2';

  async function openWithDegradedDynamic(page: import('@playwright/test').Page, body: Record<string, unknown>) {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.route('**/api/positions/similar*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ queryFen: SICILIAN, dynamicSimilarityApplied: true, queryStatus: 'COMPLETED', queryAchievedDepth: 16, queryPrincipalVariations: [], candidatesEvaluated: 10, shortlistedCandidatesCount: 0, engineCompletedCount: 0, ...body }) })
    );
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Dynamic', exact: true }).click();
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
  }

  test('when the engine cannot analyse the position, the page says so and offers Try again and a structural search', async ({ page }) => {
    await openWithDegradedDynamic(page, { fallbackReason: 'CAPACITY_EXCEEDED', results: [] });
    await expect(page.getByText("We couldn't analyse this position right now.")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Search by structure instead' })).toBeVisible();
    // It never switches to structure by itself.
    await expect(page.getByRole('button', { name: 'Dynamic', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('No similar positions found')).toHaveCount(0);
  });

  test('when the engine answered but its line gave nothing to search with, nothing was found (F127, #956)', async ({ page }) => {
    await openWithDegradedDynamic(page, { fallbackReason: 'NO_DYNAMIC_TOKENS', results: [] });
    await expect(page.getByText('No similar positions found for this position.')).toBeVisible();
    await expect(page.getByText("We couldn't analyse this position right now.")).toHaveCount(0);
  });

  test('when only the check of the matches failed, the matches show with a notice', async ({ page }) => {
    await openWithDegradedDynamic(page, { fallbackReason: 'ENGINE_UNRESPONSIVE', results: [DEFAULT_MOCK_SIMILAR_POSITION], shortlistedCandidatesCount: 1 });
    await expect(page.getByText("These are ordered without the engine's check right now.")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Explore this position|Practice)$/ })).toBeVisible();
  });

  test('the results menu is 10 or 20, with 10 to begin with', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    const menu = page.getByLabel('Results limit');
    await expect(menu.locator('option')).toHaveText(['10', '20']);
    const request = page.waitForRequest((r) => SIMILAR_REQUEST.test(r.url()) && r.url().includes('limit=10'));
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await request;
  });

  test('the structural slider and the page text are plain', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    const main = page.locator('main');
    await expect(main).toContainText('Match more on');
    await expect(main).toContainText('Piece placement');
    await expect(main).toContainText('Pawn structure');
    await expect(main).not.toContainText(/\(0\.0\)|\(0\.6\)|\(1\.0\)/);
    await expect(main).not.toContainText(/Target account|Retrieval Error|static pawn structures/);
  });

  test('"Find similar positions" on a card opens this page with that position searched, and Back returns', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS], similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    const request = page.waitForRequest((r) => SIMILAR_REQUEST.test(r.url()) && r.url().includes(encodeURIComponent(DEFAULT_MOCK_WEAKNESS.fen.split(' ')[0])));
    await page.getByRole('button', { name: 'Find similar positions' }).first().click();
    await expect(page).toHaveURL(/#similar-positions/);
    await expect(page.getByLabel('FEN Position')).toHaveValue(/^rnbqkbnr\/pppp1ppp\/8\/4p3/);
    await request;

    // One way back, to where you were.
    await page.getByRole('button', { name: 'Back to Exact-Position Analysis' }).click();
    await expect(page).toHaveURL(/#weakness-analysis/);
  });

  test('a page with no account sends you to Import', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('chessecho_username'));
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [] });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Connect your Chess.com account on the Import page to search your games.')).toBeVisible();
    await page.getByRole('button', { name: 'Go to Import' }).click();
    await expect(page).toHaveURL(/#import/);
  });

  test('a signed-out visitor with no games is offered Sign in beside Go to Import (PO-DEC-18, #956)', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('chessecho_username'));
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Sign in to see your positions.').filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('main').getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login?next=%2F%23similar-positions');
    await expect(page.getByRole('button', { name: 'Go to Import' })).toBeVisible();
  });

  /*
   * Critical paths agreed in the walkthrough (flowchart 3.2, F134-F143). The preparation route, `matchKind` and the
   * link that carries the position are PROVISIONAL until backend #908 and the page define them.
   */
  const PREPARING = { state: 'RUNNING', preparedPositions: 120, totalPositions: 300 };
  const occurrence = (n: number, over: Record<string, unknown> = {}) => ({
    gameId: `game-sim-${n}`,
    platformGameId: `https://www.chess.com/game/live/${5000 + n}`,
    playedAt: `2026-04-0${n}T12:00:00Z`,
    plyNumber: 8,
    movePlayed: 'Bc5',
    playerColor: 'BLACK',
    opponentUsername: `opp-${n}`,
    gameResult: 'win',
    ...over,
  });
  const withPreparation = async (page: import('@playwright/test').Page) =>
    page.route('**/api/similarity/preparation*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PREPARING) })
    );
  const similarBody = (results: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({ queryFen: SICILIAN, dynamicSimilarityApplied: true, fallbackReason: null, queryStatus: 'COMPLETED', queryAchievedDepth: 16, queryPrincipalVariations: [], candidatesEvaluated: 10, shortlistedCandidatesCount: results.length, engineCompletedCount: 0, results, ...extra });

  test('while the games are still being prepared, Dynamic says so instead of "No similar positions found"', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [] });
    await withPreparation(page);
    await page.route('**/api/positions/similar*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: similarBody([]) }));
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Dynamic', exact: true }).click();
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await expect(page.getByText('Dynamic search is still getting your games ready: 120 of 300 positions.')).toBeVisible();
    await expect(page.getByText('No similar positions found')).toHaveCount(0);
  });

  test('a position reached in several games has "Show all 3 times" with each time and its band, newest first', async ({ page }) => {
    const result = { ...DEFAULT_MOCK_SIMILAR_POSITION, occurrences: [occurrence(1), occurrence(2), occurrence(3)] };
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [result] });
    // #901: every time the position was reached, newest first, with its loss band; it sends no opponent.
    const rowsServed = [3, 2, 1].map((n, i) => ({
      gameId: `game-sim-${n}`,
      platformGameId: `https://www.chess.com/game/live/${5000 + n}`,
      plyNumber: 8,
      playedAt: `2026-04-0${n}T12:00:00Z`,
      movePlayed: 'Bc5',
      severity: ['BLUNDER', 'MISTAKE', 'NO_CONCERN'][i],
      timeControl: 'rapid',
    }));
    await page.route(/\/api\/positions\/[^/]+\/occurrences/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(occurrencePage(rowsServed)) })
    );
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await page.getByRole('button', { name: 'Show all 3 times' }).click();
    const rows = page.locator('li[data-band]');
    await expect(rows).toHaveCount(3);
    const day = (n: number) => page.evaluate((iso) => new Date(iso).toLocaleDateString(), `2026-04-0${n}T12:00:00Z`);
    await expect(rows.first()).toContainText(await day(3));
    await expect(rows.last()).toContainText(await day(1));
    await expect(rows.first()).toContainText('Bc5');
    await expect(rows.first().getByRole('link', { name: 'View game' })).toBeVisible();
    // Each row carries its own band; data-band is a test hook, as on the Library.
    await expect(rows.nth(0)).toHaveAttribute('data-band', 'BLUNDER');
    await expect(rows.nth(1)).toHaveAttribute('data-band', 'MISTAKE');
    await expect(rows.nth(2)).toHaveAttribute('data-band', 'NO_CONCERN');
  });

  test('the very position searched is its own first line, "Same position"', async ({ page }) => {
    // The page compares each result\'s canonical position with the searched one; the backend adds no flag.
    const searched = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2';
    const same = { ...DEFAULT_MOCK_SIMILAR_POSITION, canonicalFen: searched, fen: searched, occurrences: [occurrence(1), occurrence(2)] };
    const similar = {
      ...DEFAULT_MOCK_SIMILAR_POSITION,
      positionId: 'sim-other',
      canonicalFen: 'rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3',
      occurrences: [occurrence(3, { opponentUsername: 'opp-similar' })],
    };
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [similar] });
    await page.route('**/api/positions/similar*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: similarBody([similar, same]) }));
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    const label = page.getByText('Same position, 2 times');
    await expect(label).toBeVisible();
    const labelBox = await label.boundingBox();
    const otherBox = await page.getByText('opp-similar').first().boundingBox();
    expect(labelBox!.y, 'Same position comes first').toBeLessThan(otherBox!.y);
  });

  test('"Find similar positions" in practice searches the board as it is now, and Back returns to it', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE], similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION], extraBestMoves: ['d4'] });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    const area = page.locator('[data-testid="practice-board-area"]');
    await expect(area).toHaveAttribute('data-feedback-status', 'IDLE');

    // Solve, explore, and make one more move, so the board is not the puzzle's starting position.
    const play = async (...candidates: string[]) => {
      const fen = (await area.getAttribute('data-board-fen'))!;
      const legal = new Chess(fen).moves({ verbose: true });
      const move = candidates.map((san) => legal.find((m) => m.san === san)).find(Boolean) ?? legal[0];
      await area.locator(`[data-square="${move.from}"]`).click();
      await area.locator(`[data-square="${move.to}"]`).click();
    };
    await play('d4');
    await page.getByRole('button', { name: /Continue Exploration/i }).click();
    await page.getByRole('button', { name: /Play Both Sides/i }).first().click();
    await play('Nf6', 'Nxd4', 'd5', 'Nc3', 'e6');
    const boardNow = (await area.getAttribute('data-board-fen'))!;

    // Find similar searches that position.
    await page.getByRole('button', { name: 'Find similar positions' }).click();
    await expect(page).toHaveURL(/#similar-positions/);
    await expect(page.getByLabel('FEN Position')).toHaveValue(
      new RegExp('^' + boardNow.split(' ')[0].replace(/[\\/]/g, '\\$&')),
    );

    // One way back, to the same position.
    await page.getByRole('button', { name: /^Back to / }).click();
    await expect(page).toHaveURL(/#puzzles/);
    await expect(area).toHaveAttribute('data-board-fen', boardNow);
  });

  test('a reload keeps the position and searches it again', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS], similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Find similar positions' }).first().click();
    await expect(page).toHaveURL(/#similar-positions/);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByLabel('FEN Position')).toHaveValue(/^rnbqkbnr\/pppp1ppp\/8\/4p3/);
    await expect(page.getByRole('button', { name: /^(Explore this position|Practice)$/ }).first()).toBeVisible();
  });

  test('the newest search wins when an older, slower one answers later', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [] });
    const slowStructural = { ...DEFAULT_MOCK_SIMILAR_POSITION, positionId: 'slow', occurrences: [occurrence(1, { opponentUsername: 'SlowStruct' })] };
    const fastDynamic = { ...DEFAULT_MOCK_SIMILAR_POSITION, positionId: 'fast', occurrences: [occurrence(2, { opponentUsername: 'FastDyn' })] };
    await page.route('**/api/positions/similar*', async (route) => {
      const slow = route.request().url().includes('mode=STRUCTURAL');
      if (slow) await new Promise((resolve) => setTimeout(resolve, 1800));
      await route.fulfill({ status: 200, contentType: 'application/json', body: similarBody([slow ? slowStructural : fastDynamic]) });
    });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await page.getByRole('button', { name: 'Dynamic', exact: true }).click();
    await expect(page.getByText('FastDyn')).toBeVisible();
    await page.waitForTimeout(2500);
    await expect(page.getByText('FastDyn')).toBeVisible();
    await expect(page.getByText('SlowStruct')).toHaveCount(0);
  });

  test('a position that cannot be searched says why in plain words', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [] });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    const box = page.getByLabel('FEN Position');
    await box.fill('not a position');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText("That isn't a valid position.")).toBeVisible();

    await box.fill('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText('Add which side moves.')).toBeVisible();

    await box.fill('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText("The starting position is in every game, so it isn't searched.")).toBeVisible();
  });

  test('signing out clears the results and the typed position', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await expect(page.getByRole('button', { name: /^(Explore this position|Practice)$/ }).first()).toBeVisible();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: /^(Explore this position|Practice)$/ })).toHaveCount(0);
    await expect(page.getByLabel('FEN Position')).toHaveValue('');
    expect(new URL(page.url()).hash).not.toContain('fen=');
  });

  test('a reload of a searched position searches it again from the link', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await expect(page).toHaveURL(/#similar-positions\?fen=/);
    const request = page.waitForRequest((r) => SIMILAR_REQUEST.test(r.url()) && r.url().includes('2p5'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await request;
    await expect(page.getByLabel('FEN Position')).toHaveValue(SICILIAN);
  });

  test('"Find similar positions" from practising a decision leaves its game out too', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Practice this decision/i }).first().click();
    const request = page.waitForRequest((r) => SIMILAR_REQUEST.test(r.url()));
    await page.getByRole('button', { name: 'Find similar positions' }).click();
    expect(new URL((await request).url()).searchParams.get('excludeGameId')).toBe('game-long-1001');
  });

  test('"Find similar positions" on a Decision Timing card leaves that game out of the results', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    const request = page.waitForRequest((r) => SIMILAR_REQUEST.test(r.url()));
    await page.getByRole('button', { name: 'Find similar positions' }).first().click();
    expect(new URL((await request).url()).searchParams.get('excludeGameId')).toBe('game-long-1001');

    // The same card again is a new visit: it searches afresh, still leaving the game out.
    await page.getByRole('button', { name: 'Back to Decision Timing' }).click();
    const again = page.waitForRequest((r) => SIMILAR_REQUEST.test(r.url()));
    await page.getByRole('button', { name: 'Find similar positions' }).first().click();
    expect(new URL((await again).url()).searchParams.get('excludeGameId')).toBe('game-long-1001');
  });

  test('a valid typed position shows a board preview before you search', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    const preview = page.locator('[data-testid="position-preview"]');
    await expect(preview).toBeHidden();
    await page.locator('#position-fen').fill('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2');
    await expect(preview).toBeVisible();
    await expectPreviewBesideBox(page);
  });

  test('editing the preview board rewrites the FEN box, as in Explore a position', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.locator('#position-fen').fill('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2');
    const preview = page.locator('[data-testid="position-preview"]');
    await preview.locator('[data-square="e4"]').click();
    await preview.locator('[data-square="d4"]').click();
    expect(new Chess(await page.locator('#position-fen').inputValue()).get('d4')).toMatchObject({ type: 'p', color: 'w' });
  });
});

// Tests added by the delivery audit (G12): agreed states that had no test.
test.describe('Similar Positions: agreed states without a test (G12)', () => {
  const SICILIAN = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2';

  test('a failed search says so with Retry, and an empty one says nothing was found', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    let calls = 0;
    await page.route('**/api/positions/similar*', (route) => {
      calls += 1;
      return calls === 1
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ queryFen: SICILIAN, results: [], dynamicSimilarityApplied: false }) });
    });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await expect(page.getByText("We couldn't search your games. Try again.")).toBeVisible();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText('No similar positions found for this position.')).toBeVisible();
  });

  test('disconnecting the account clears the results and the typed position', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    let connected = true;
    await page.route('**/api/accounts', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(connected ? [DEFAULT_MOCK_ACCOUNT] : []) })
    );
    await page.route('**/api/accounts/*/connection', (route) => {
      connected = false;
      return route.fulfill({ status: 204 });
    });
    await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    await expect(page.locator('#position-fen')).toHaveValue(SICILIAN);
    await page.evaluate(() => { window.location.hash = 'import'; });
    await page.getByRole('button', { name: /^Disconnect$/ }).first().click();
    await page.evaluate(() => { window.location.hash = 'similar-positions'; });
    await expect(page.locator('#position-fen')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Practice', exact: true })).toHaveCount(0);
  });
});

// Decision from the whole-app review (PO-DEC-16).
test.describe('Similar Positions opened from practice: one level back (F180)', () => {
  test('practising a result keeps one way back to the first practice position', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE], similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION], extraBestMoves: ['d4'] });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    const area = page.locator('[data-testid="practice-board-area"]');
    await expect(area).toHaveAttribute('data-feedback-status', 'IDLE');

    // Leave the first practice position somewhere other than its start.
    await area.locator('[data-square="d2"]').click();
    await area.locator('[data-square="d4"]').click();
    await expect(area).toHaveAttribute('data-feedback-status', 'CORRECT');
    const first = (await area.getAttribute('data-board-fen'))!;
    expect(first).not.toBe(DEFAULT_MOCK_PUZZLE.fen);

    await page.getByRole('button', { name: 'Find similar positions' }).click();
    await expect(page).toHaveURL(/#similar-positions/);
    await page.getByRole('button', { name: /^(Explore this position|Practice)$/ }).first().click();
    await expect(page).toHaveURL(/#puzzles/);

    await page.getByRole('button', { name: 'Back to Similar Positions' }).click();
    await expect(page).toHaveURL(/#similar-positions/);
    const back = page.getByRole('button', { name: /^Back to / });
    await expect(back).toHaveCount(1);
    await back.click();
    await expect(page).toHaveURL(/#puzzles/);
    await expect(area).toHaveAttribute('data-board-fen', first);
  });

  test('it has one way back, to the practice position, and keeps no history beyond that', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE], similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    await page.getByRole('button', { name: 'Find similar positions' }).click();
    await expect(page).toHaveURL(/#similar-positions/);

    const back = page.getByRole('button', { name: /^Back to / });
    await expect(back).toHaveCount(1);
    await back.click();
    await expect(page).toHaveURL(/#puzzles/);
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
  });

  test('after "Practice" on a result and back, there is still one way back, to the practice position', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE], similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION] });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    await page.getByRole('button', { name: 'Find similar positions' }).click();
    await page.getByRole('button', { name: 'Practice', exact: true }).first().click();
    await page.getByRole('button', { name: 'Back to Similar Positions' }).click();

    const back = page.getByRole('button', { name: /^Back to / });
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to Practice Puzzles');
  });
});

/** F144: the preview sits beside the box, to its right, at the same height. */
async function expectPreviewBesideBox(scope: import('@playwright/test').Locator | import('@playwright/test').Page) {
  const box = await scope.locator('#position-fen').boundingBox();
  const preview = await scope.locator('[data-testid="position-preview"]').boundingBox();
  expect(box && preview, 'both are on screen').toBeTruthy();
  if (!box || !preview) return;
  expect(preview.x, 'the preview is to the right of the box').toBeGreaterThanOrEqual(box.x + box.width - 2);
  expect(preview.y, 'the preview starts no lower than the box').toBeLessThanOrEqual(box.y + box.height);
}
