import { test, expect, type Page } from '@playwright/test';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_WEAKNESS,
  DEFAULT_MOCK_GAME_ANALYSIS,
  occurrencePage,
} from './fixtures/mockApi';

test.describe('Journey J09: Exact-Position Analysis', () => {
  test('Explore / Tools opens Exact-Position Analysis, and the colour filter narrows the positions', async ({ page }) => {
    // 1. Two positions, one played as White.
    await setupJourneyApiMocks(page, {
      authenticated: true,
      weaknesses: [
        DEFAULT_MOCK_WEAKNESS,
        {
          ...DEFAULT_MOCK_WEAKNESS,
          positionId: 'pos-w-2',
          playerColor: 'WHITE',
          fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
          mistakeCount: 5,
        },
      ],
    });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });

    // 2. Open it from the Explore / Tools menu.
    await page.getByRole('button', { name: /Explore \/ Tools/i }).first().click();
    await page.getByRole('menuitem', { name: /^Exact-Position Analysis$/i }).click();
    await expect(page).toHaveURL(/#weakness-analysis/);
    await expect(page.getByRole('heading', { name: /Exact-Position Analysis/i })).toBeVisible();

    // 3. The filters are there and both positions show.
    for (const name of [/Filter by Phase/i, /Filter by Speed/i, /Filter by Threshold/i, /Filter by Min Mistakes/i]) {
      await expect(page.getByRole('combobox', { name })).toBeVisible();
    }
    const practice = page.getByRole('button', { name: 'Practice', exact: true });
    await expect(practice).toHaveCount(2);

    // 4. White narrows the list to one position; Both Sides brings the other back.
    await page.getByRole('button', { name: /^White$/i }).click();
    await expect(practice).toHaveCount(1);
    await page.getByRole('button', { name: /^Both Sides$/i }).click();
    await expect(practice).toHaveCount(2);
  });

  test('user selects weakness, solves puzzle, enters exploration, and exits back to weaknesses tab', async ({ page }) => {
    // 1. Declare and setup mocked API boundary
    await setupJourneyApiMocks(page, {
      authenticated: true,
      weaknesses: [DEFAULT_MOCK_WEAKNESS],
    });

    // 2. Load application at exact-position analysis
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 3. Verify Position Analysis displays populated cards
    const practiceButton = page.getByRole('button', { name: /^Practice$/ });
    await expect(practiceButton).toBeVisible();

    // 4. Click Practice Position to enter shared practice shell
    await practiceButton.click();

    // 5. Verify practice mode mounted on puzzles tab
    await expect(page).toHaveURL(/#puzzles/);

    // 6. Execute move: Nc6 (b8 -> c6)
    // react-chessboard supports click-to-move or drag
    const b8Square = page.locator('[data-testid="practice-board-area"] [data-square="b8"]');
    const c6Square = page.locator('[data-testid="practice-board-area"] [data-square="c6"]');
    await expect(b8Square).toBeVisible();
    await b8Square.click();
    await c6Square.click();

    // 7. Verify feedback panel shows solve confirmation and continuation button
    const continueButton = page.getByRole('button', { name: /Continue Exploration →/i });
    await expect(continueButton).toBeVisible();

    // 8. Enter Line Exploration
    await continueButton.click();

    // 9. Exit Line Exploration via exit button
    const exitButton = page.getByTitle(/Exit Exploration/i);
    await expect(exitButton).toBeVisible();
    await exitButton.click();

    // 10. Verify practice puzzle context is preserved in #puzzles
    await expect(page).toHaveURL(/#puzzles/);
    const backButton = page.getByRole('button', { name: /Back to (Weaknesses|Exact-Position Analysis)/i });
    await expect(backButton).toBeVisible();

    // 11. Explicitly click the back button to return to previous tab
    await backButton.click();
    await expect(page).toHaveURL(/#weakness-analysis/);
    await expect(page.getByRole('button', { name: /^Practice$/ })).toBeVisible();
  });

  test('the threshold filter is named for the loss bands, with Mistake selected', async ({ page }) => {
    // 1. Open Exact-Position Analysis.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The threshold filter has three choices named for the loss bands, and Mistake is selected.
    const threshold = page.getByLabel('Filter by Threshold');
    await expect(threshold.locator('option')).toHaveText([
      'Inaccuracy (0.30+ pawns)',
      'Mistake (0.80+ pawns)',
      'Blunder (1.50+ pawns)',
    ]);
    await expect(threshold.locator('option:checked')).toHaveText('Mistake (0.80+ pawns)');
  });

  test('the minimum-mistakes filter and the header carry no jargon', async ({ page }) => {
    // 1. Open Exact-Position Analysis.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The minimum-mistakes choices are plain numbers.
    await expect(page.getByLabel('Filter by Min Mistakes').locator('option')).toHaveText([
      '1',
      '3',
      '5+',
    ]);

    // 3. There is no page counter and no sentence about a training priority queue.
    await expect(page.getByText(/Loaded Page/)).toHaveCount(0);
    await expect(page.getByText(/training priority queue/i)).toHaveCount(0);
  });

  test('with a phase and a speed chosen, the filters go to the server and the card shows the matching figures', async ({ page }) => {
    // 1. PROVISIONAL (#902): the weaknesses request takes phase and timeControl; for Opening and Blitz together the
    // position was reached twice with one mistake, while all of its games add up to 12 times and 4 mistakes.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await page.route('**/api/positions/weaknesses*', (route) => {
      const params = new URL(route.request().url()).searchParams;
      const filtered = params.get('phase') === 'OPENING' && params.get('timeControl') === 'BLITZ';
      const row = filtered ? { ...DEFAULT_MOCK_WEAKNESS, timesReached: 2, mistakeCount: 1, mistakeRate: 50 } : DEFAULT_MOCK_WEAKNESS;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([row]) });
    });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. Choosing Opening and Blitz asks for both, and the card shows the figures for those games only.
    const filteredRequest = page.waitForRequest((r) => /\/api\/positions\/weaknesses/.test(r.url()) && r.url().includes('phase=OPENING') && r.url().includes('timeControl=BLITZ'));
    await page.getByLabel('Filter by Phase').selectOption('OPENING');
    await page.getByLabel('Filter by Speed').selectOption('BLITZ');
    await filteredRequest;
    await expect(page.getByText('Mistake rate 50.0% (1 of 2)')).toBeVisible();
  });

  test('a card carries the "Exact position" badge', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Exact position', { exact: true })).toBeVisible();
  });

  test('there is one card layout and no "View Progress" button on a card', async ({ page }) => {
    // 1. Open Exact-Position Analysis with a position.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /^Practice$/ }).first()).toBeVisible();

    // 2. No Grid/List toggle, and progress is not a button on the card.
    await expect(page.getByRole('button', { name: /^(Grid|List)$/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /View Progress/i })).toHaveCount(0);
  });

  test('a card names its rate for the chosen threshold', async ({ page }) => {
    // 1. A position reached 12 times with 4 mistakes at the default threshold, Mistake.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The card names the rate for that threshold, with the counts in words.
    await expect(page.getByText('Mistake rate 33.3% (4 of 12)')).toBeVisible();
  });

  test('with nothing for the filters it says so and offers "Clear filters"', async ({ page }) => {
    // 1. No position matches.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page says so and offers to clear the filters.
    await expect(page.getByText('No recurring weaknesses found with these filters.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear filters' })).toBeVisible();
  });

  test('more positions load with "Load more positions"', async ({ page }) => {
    // 1. The first page has 20 positions and the second has 3.
    await setupJourneyApiMocks(page, { authenticated: true });
    const position = (n: number) => ({ ...DEFAULT_MOCK_WEAKNESS, positionId: `pos-page-${n}` });
    await page.route('**/api/positions/weaknesses*', (route) => {
      const pageNumber = Number(new URL(route.request().url()).searchParams.get('page') ?? '0');
      const rows = pageNumber === 0 ? Array.from({ length: 20 }, (_, i) => position(i)) : [position(20), position(21), position(22)];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    const cards = page.getByRole('button', { name: /^Practice$/ });
    await expect(cards).toHaveCount(20);

    // 2. The button loads the rest.
    await page.getByRole('button', { name: 'Load more positions' }).click();
    await expect(cards).toHaveCount(23);
  });

  test('with no connected account it points to Import', async ({ page }) => {
    // 1. A signed-in user has not connected a Chess.com account.
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The page says what to do and the button opens Import.
    await expect(page.getByText('Connect your Chess.com account on the Import page to see your positions.').filter({ visible: true })).toBeVisible();
    await page.getByRole('button', { name: 'Go to Import' }).click();
    await expect(page).toHaveURL(/#import/);
  });

  test('a failed load says so plainly and Retry loads the positions', async ({ page }) => {
    // 1. The first request fails; later ones succeed.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    let failed = false;
    await page.route('**/api/positions/weaknesses*', (route) => {
      if (!failed) {
        failed = true;
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      }
      return route.fallback();
    });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The message is plain; Retry brings the position back.
    await expect(page.getByText("We couldn't load your positions.")).toBeVisible();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('button', { name: /^Practice$/ })).toBeVisible();
  });

  test('exit from practice is "Back to Exact-Position Analysis" and keeps your filters', async ({ page }) => {
    // 1. Two positions; narrow to White.
    await setupJourneyApiMocks(page, {
      authenticated: true,
      weaknesses: [DEFAULT_MOCK_WEAKNESS, { ...DEFAULT_MOCK_WEAKNESS, positionId: 'pos-w-2', playerColor: 'WHITE' }],
    });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^White$/i }).click();
    const cards = page.getByRole('button', { name: /^Practice$/ });
    await expect(cards).toHaveCount(1);

    // 2. Practise it and exit.
    await cards.click();
    await expect(page).toHaveURL(/#puzzles/);
    await page.getByRole('button', { name: 'Back to Exact-Position Analysis' }).click();

    // 3. You are back with White still chosen.
    await expect(page).toHaveURL(/#weakness-analysis/);
    await expect(cards).toHaveCount(1);
  });

  test('the games list has "View game" links and no link to another analysis site', async ({ page }) => {
    // 1. A position that came up in one game.
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /View Games/i }).first().click();

    // 2. The game is one "View game" link to Chess.com, and nothing points to 6chess.
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('link', { name: 'View game' })).toHaveCount(1);
    await expect(dialog.getByRole('link', { name: /6chess/i })).toHaveCount(0);
  });

  test('a card shows when you last played the position and lists every time, good moves included', async ({ page }) => {
    // 1. A position reached 12 times. PROVISIONAL (#901): GET /api/positions/{id}/occurrences lists every time, with
    // date, move played, loss and band, served newest first; the newest is a good move and the oldest a blunder.
    const bands = ['NO_CONCERN', 'MISTAKE', 'BLUNDER'];
    const occurrences = Array.from({ length: 12 }, (_, i) => ({
      gameId: `game-${i}`,
      platformGameId: `https://www.chess.com/game/live/${9000 + i}`,
      plyNumber: 6,
      playedAt: `2026-03-${String(i + 10).padStart(2, '0')}`,
      movePlayed: i === 11 ? 'Nc6' : 'a3',
      severity: i === 11 ? 'NO_CONCERN' : bands[i % 3 === 0 ? 2 : 1],
    }));
    await setupJourneyApiMocks(page, {
      authenticated: true,
      weaknesses: [{ ...DEFAULT_MOCK_WEAKNESS, lastSeenAt: '2026-03-21T10:00:00Z' }],
    });
    await page.route('**/api/positions/*/occurrences*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(occurrencePage([...occurrences].reverse())) })
    );
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

    // 2. The card says when you last played it, and the button opens every time, newest first.
    await expect(page.getByText(/Last played/i)).toBeVisible();
    await page.getByRole('button', { name: 'Show all 12 times' }).click();
    const rows = page.getByRole('listitem').filter({ hasText: /Played well|Mistake|Blunder|Inaccuracy/ });
    await expect(rows).toHaveCount(12);
    await expect(rows.first()).toContainText('Played well');
    await expect(rows.last()).toContainText('Blunder');
  });

  test('each game in the list can be analysed in ChessProbe, and each time you played it is coloured by its band', async ({ page }) => {
    // 1. PROVISIONAL (#901): the occurrences of the position, with the game id, the move and the band.
    const occurrences = [
      { gameId: 'game-101', platformGameId: 'https://www.chess.com/game/live/10001', plyNumber: 9, playedAt: '2026-03-20', movePlayed: 'd3', severity: 'BLUNDER' },
      { gameId: 'game-102', platformGameId: 'https://www.chess.com/game/live/10002', plyNumber: 9, playedAt: '2026-03-12', movePlayed: 'Nc3', severity: 'NO_CONCERN' },
    ];
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [{ ...DEFAULT_MOCK_WEAKNESS, timesReached: 2, gameUrls: [occurrences[0].platformGameId] }] });
    await page.route('**/api/positions/*/occurrences*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(occurrencePage(occurrences)) })
    );
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /View Games/i }).first().click();

    // 2. Each game has an Analyze link that opens it in My Games at that move.
    const dialog = page.getByRole('dialog');
    const analyze = dialog.getByRole('link', { name: /^(Analyze|View analysis)$/ });
    await expect(analyze).toHaveCount(2);
    await analyze.first().click();
    await expect(page).toHaveURL(/#game-analysis/);

    // 3. Back on the list, a row's colour follows its band. data-band is a test hook on each row.
    await page.goBack();
    await page.getByRole('button', { name: 'Show all 2 times' }).click();
    await expect(page.locator('[data-band="BLUNDER"]').first()).toBeVisible();
    await expect(page.locator('[data-band="NO_CONCERN"]').first()).toBeVisible();
  });
});

// Tests added by the delivery audit (G12): agreed states that had no test.
test.describe('Exact-Position Analysis: agreed states without a test (G12)', () => {
  const TWO = [DEFAULT_MOCK_WEAKNESS, { ...DEFAULT_MOCK_WEAKNESS, positionId: 'pos-w-2', playerColor: 'WHITE' }];

  test('a reload resets the filters', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: TWO });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    const cards = page.getByRole('button', { name: /^Practice$/ });
    await page.getByRole('button', { name: /^White$/i }).click();
    await expect(cards).toHaveCount(1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(cards).toHaveCount(2);
  });

  test('minimum mistakes is 3 when the page opens', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: TWO });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await expect(page.getByLabel('Filter by Min Mistakes')).toHaveValue('3');
    await expect(page.getByLabel('Filter by Min Mistakes').locator('option:checked')).toHaveText('3');
  });

  test('the Analyze link opens the game at that move, and reads "View analysis" once the game is analysed', async ({ page }) => {
    // PROVISIONAL (#901): each occurrence says whether its game has been analysed.
    const occurrences = [
      { gameId: 'game-101', platformGameId: 'https://www.chess.com/game/live/10001', plyNumber: 9, playedAt: '2026-03-20', movePlayed: 'd3', severity: 'BLUNDER', gameAnalysed: true },
    ];
    // The analysed game has the move the link asks for (ply 9, d3), as well as the default ply 5.
    const ply9 = {
      plyNumber: 9, movePlayed: 'd3', playerColor: 'WHITE', preMoveFen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
      bestMove: 'O-O', evalCp: -160, bestEvalCp: 60, evalLoss: 2.2, weaknessSeverity: 'BLUNDER', decisionTimeMs: 75_000, decisionSeverity: 'NO_CONCERN',
    };
    await setupJourneyApiMocks(page, {
      authenticated: true,
      weaknesses: [{ ...DEFAULT_MOCK_WEAKNESS, gameUrls: [occurrences[0].platformGameId] }],
      gameAnalysis: { ...DEFAULT_MOCK_GAME_ANALYSIS, plies: [...DEFAULT_MOCK_GAME_ANALYSIS.plies, ply9] },
    });
    await page.route('**/api/positions/*/occurrences*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(occurrencePage(occurrences)) }));
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /View Games/i }).first().click();
    const link = page.getByRole('dialog').getByRole('link', { name: 'View analysis' });
    await expect(link).toHaveCount(1);
    await link.click();
    await expect(page).toHaveURL(/#game-analysis/);
    await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
    await expect(page.locator('[data-selected-ply="9"]')).toBeVisible();
  });

  test("a position's board takes the colour of its worst band", async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [{ ...DEFAULT_MOCK_WEAKNESS, headlineBand: 'BLUNDER' }] });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    const card = page.locator('[data-band="BLUNDER"]').first();
    await expect(card).toBeVisible();
    const hue = await card.evaluate((el) => {
      const [r, g, b] = getComputedStyle(el).borderTopColor.match(/\d+/g)!.map((n) => Number(n) / 255);
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return h * 60;
    });
    expect(hue < 15 || hue > 345, 'a blunder is red').toBe(true);
  });
});

test.describe('Exact-Position Analysis: states and lists', () => {
  const open = (page: Page) => page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });

  test('a card shows the results in your games', async ({ page }) => {
    const practicalEvidence = { wins: 5, draws: 1, losses: 4, scoreRate: 0.55, eligibleGames: 10, candidateGames: 11 };
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [{ ...DEFAULT_MOCK_WEAKNESS, practicalEvidence }] });
    await open(page);
    await expect(page.getByText('Wins 5 · Draws 1 · Losses 4')).toBeVisible();
    await expect(page.getByText('55.0% score rate · 10 eligible games')).toBeVisible();
    // "View Games (n)" counts every game that reached the position, not only the mistake games in gameUrls.
    await expect(page.getByRole('button', { name: 'View Games (11)' })).toBeVisible();
  });

  test('says "Loading positions…" while the first page is held', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/positions/weaknesses*', async (route) => { await gate; await route.fallback(); });
    await open(page);
    await expect(page.getByText('Loading positions…')).toBeVisible();
    release();
    await expect(page.getByRole('button', { name: /^Practice$/ })).toBeVisible();
  });

  test('a failed second page says so, and Retry loads it', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: true });
    const position = (n: number) => ({ ...DEFAULT_MOCK_WEAKNESS, positionId: `pos-page-${n}` });
    let failed = false;
    await page.route('**/api/positions/weaknesses*', (route) => {
      const pageNumber = Number(new URL(route.request().url()).searchParams.get('page') ?? '0');
      if (pageNumber === 1 && !failed) {
        failed = true;
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      }
      const rows = pageNumber === 0 ? Array.from({ length: 20 }, (_, i) => position(i)) : [position(20)];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    });
    await open(page);
    const cards = page.getByRole('button', { name: /^Practice$/ });
    await expect(cards).toHaveCount(20);
    await page.getByTestId('board-grid-sentinel').scrollIntoViewIfNeeded();
    await expect(page.getByText("We couldn't load more positions.")).toBeVisible();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(cards).toHaveCount(21);
  });

  test('"Show all" reads every page of a position played more than 50 times', async ({ page }) => {
    const row = (i: number) => ({ gameId: `g-${i}`, platformGameId: `https://www.chess.com/game/live/${i + 1}`, plyNumber: 4, playedAt: null, movePlayed: 'a3', severity: i === 0 ? 'UNEVALUATED' : 'MISTAKE' });
    await setupJourneyApiMocks(page, { authenticated: true, weaknesses: [{ ...DEFAULT_MOCK_WEAKNESS, timesReached: 120 }] });
    await page.route('**/api/positions/*/occurrences*', (route) => {
      const pageNumber = Number(new URL(route.request().url()).searchParams.get('page') ?? '0');
      const rows = Array.from({ length: pageNumber === 0 ? 100 : 20 }, (_, i) => row(pageNumber * 100 + i));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(occurrencePage(rows, pageNumber, pageNumber === 0)) });
    });
    await open(page);
    await page.getByRole('button', { name: 'Show all 120 times' }).click();
    await expect(page.locator('li[data-band]')).toHaveCount(120);
    await expect(page.locator('li[data-band="UNEVALUATED"]')).toContainText('Not analysed');
  });

  test('a guest who imported by username sees their positions', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('chessecho_username', 'carlsen'));
    await setupJourneyApiMocks(page, { authenticated: false, weaknesses: [DEFAULT_MOCK_WEAKNESS] });
    await open(page);
    await expect(page.getByRole('button', { name: /^Practice$/ })).toBeVisible();
    await expect(page.getByText('Sign in to see your positions.')).toHaveCount(0);
  });
});

// Decision from the whole-app review (PO-DEC-18).
test.describe('Exact-Position Analysis: a signed-out visitor (F182)', () => {
  test('the empty state offers Sign in beside Go to Import', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Sign in to see your positions.').filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' }).or(page.getByRole('button', { name: 'Sign in' })).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to Import' })).toBeVisible();
  });
});

