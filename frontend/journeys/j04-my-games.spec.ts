import { test, expect, type Page } from '@playwright/test';
import { setupJourneyApiMocks, type MockOptions } from './fixtures/mockApi';
import { prepare } from './support/journeyEnv';
import { walkMyGames } from './happy/walks';

/*
 * Journey J04: My Games, game analysis (docs/testing/journey-registry.md, flowchart 2.4).
 *
 * The "today" describe checks behavior that exists. The "agreed" describes encode the design the product owner
 * agreed in the #851 walkthrough (findings F46–F50): analysis only on request, opening at once with progress
 * and each mistake as it is found, cards with opening, length, analysed status and mistake / blunder counts, band-named losses and
 * threshold, plain think-time labels, and the played move shown on the board.
 *
 * Tests marked test.fail() fail on purpose; each says what is not built yet. Playwright counts them as passing
 * while they fail and reports them as failures once they pass, which is the signal to remove the marker.
 *
 * Fields marked PROVISIONAL are the game-list contract #889 is expected to add (analysis status, counts,
 * opening, analysis as a background job, and reading stored or partial analysis). Test hooks marked PROVISIONAL are ones the new board is expected to
 * expose. Align them once #889 and the frontend define them.
 */

const MOCK_GAMES = [
  {
    id: 'game-101',
    platformGameId: 'chesscom-101',
    timeControl: 'RAPID',
    playedAt: '2026-11-01T12:00:00Z',
    result: 'win',
    whiteUsername: 'carlsen',
    blackUsername: 'nakamura',
    chessComUrl: 'https://www.chess.com/game/live/101',
    pgn: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6',
  },
  {
    id: 'game-102',
    platformGameId: 'chesscom-102',
    timeControl: 'BLITZ',
    playedAt: '2026-11-02T15:30:00Z',
    result: 'loss',
    whiteUsername: 'carlsen',
    blackUsername: 'GrandmasterBlitz',
    chessComUrl: 'https://www.chess.com/game/live/102',
    pgn: '1. d4 d5 2. c4 c6',
  },
  {
    id: 'game-103',
    platformGameId: 'chesscom-103',
    timeControl: 'BULLET',
    playedAt: '2026-11-03T18:45:00Z',
    result: 'win',
    whiteUsername: 'BulletWizard',
    blackUsername: 'carlsen',
    chessComUrl: 'https://www.chess.com/game/live/103',
    pgn: '1. e4 c5 2. Nf3 d6',
  },
  {
    id: 'game-104',
    platformGameId: 'chesscom-104',
    timeControl: 'CLASSICAL',
    playedAt: '2026-11-04T09:00:00Z',
    result: 'draw',
    whiteUsername: 'carlsen',
    blackUsername: 'DeepMind',
    chessComUrl: null,
    pgn: '1. e4 e6 2. d4 d5',
  },
];

// Bc4 loses 1.25 pawns (a mistake) after a normal 12 s think; d3 loses 2.2 (a blunder) after 75 s, a
// Significant think for Rapid under DecisionTimingPolicy (60 s+).
const MOCK_GAME_ANALYSIS = {
  gameId: 'game-101',
  whiteUsername: 'carlsen',
  blackUsername: 'nakamura',
  timeControl: 'RAPID',
  playedAt: '2026-11-01T12:00:00Z',
  result: 'win',
  analysisStatus: 'COMPLETE',
  plies: [
    {
      plyNumber: 5,
      movePlayed: 'Bc4',
      playerColor: 'WHITE',
      preMoveFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      postMoveFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
      bestMove: 'Bb5',
      evalCp: 40,
      bestEvalCp: 165,
      evalLoss: 1.25,
      weaknessSeverity: 'MISTAKE',
      decisionTimeMs: 12_000,
      decisionSeverity: 'NO_CONCERN',
      hasEvaluation: true,
      hasTiming: true,
    },
    {
      plyNumber: 9,
      movePlayed: 'd3',
      playerColor: 'WHITE',
      preMoveFen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
      postMoveFen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R b KQkq - 0 4',
      bestMove: 'O-O',
      evalCp: -160,
      bestEvalCp: 60,
      evalLoss: 2.2,
      weaknessSeverity: 'BLUNDER',
      decisionTimeMs: 75_000,
      decisionSeverity: 'SIGNIFICANT',
      hasEvaluation: true,
      hasTiming: true,
    },
  ],
};

const MOCK_STRUCTURAL_SIMILAR = [
  {
    rank: 1,
    score: 0.94,
    staticScore: 0.94,
    dynamicScore: 0.0,
    positionId: 'sim-struct-1',
    fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R b KQkq - 5 4',
    canonicalFen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R b KQkq -',
    searchStatus: 'COMPLETED',
    achievedDepth: 16,
    principalVariations: [{ rank: 1, moves: ['Bc5'], achievedDepth: 16 }],
    occurrences: [
      {
        id: 'occ-struct-1',
        platformGameId: 'other-game-801',
        playedAt: '2026-10-14T10:00:00Z',
        plyNumber: 8,
        playedMove: 'Bc5',
        playerColor: 'BLACK',
        opponentUsername: 'GrandmasterA',
        timeControl: 'blitz',
        gameResult: 'win',
        chessComUrl: null,
      },
    ],
  },
  {
    rank: 2,
    score: 0.91,
    staticScore: 0.91,
    dynamicScore: 0.0,
    positionId: 'sim-struct-2',
    fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5',
    canonicalFen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq -',
    searchStatus: 'COMPLETED',
    achievedDepth: 16,
    principalVariations: [{ rank: 1, moves: ['d3'], achievedDepth: 16 }],
    occurrences: [
      {
        id: 'occ-struct-2',
        platformGameId: 'other-game-802',
        playedAt: '2026-10-18T14:30:00Z',
        plyNumber: 10,
        playedMove: 'd3',
        playerColor: 'WHITE',
        opponentUsername: 'TacticianB',
        timeControl: 'rapid',
        gameResult: 'loss',
        chessComUrl: null,
      },
    ],
  },
];

const MOCK_DYNAMIC_SIMILAR = [
  {
    rank: 1,
    score: 0.89,
    staticScore: 0.0,
    dynamicScore: 0.89,
    positionId: 'sim-dyn-1',
    fen: 'r2qk2r/ppp2ppp/2n1bn2/3pp3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 1 6',
    canonicalFen: 'r2qk2r/ppp2ppp/2n1bn2/3pp3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq -',
    searchStatus: 'COMPLETED',
    achievedDepth: 16,
    principalVariations: [{ rank: 1, moves: ['exd5'], achievedDepth: 16 }],
    occurrences: [
      {
        id: 'occ-dyn-1',
        platformGameId: 'other-game-901',
        playedAt: '2026-10-25T16:00:00Z',
        plyNumber: 12,
        playedMove: 'exd5',
        playerColor: 'WHITE',
        opponentUsername: 'DynamicMaster',
        timeControl: 'blitz',
        gameResult: 'win',
        chessComUrl: null,
      },
    ],
  },
];

const MOCKS: MockOptions = {
  authenticated: true,
  games: MOCK_GAMES,
  gameAnalysis: MOCK_GAME_ANALYSIS,
  similarPositions: MOCK_STRUCTURAL_SIMILAR,
};

const ANALYZE_REQUEST = /\/api\/games\/[^/]+\/analyze$/;
const carlsenNakamura = (page: Page) => page.locator('[data-testid="game-card"]').filter({ hasText: 'nakamura' });

/** Sets a range input the way a user drag would, so React sees the change. */
async function setSlider(page: Page, label: string, value: string) {
  await page.getByLabel(label).evaluate((el, v) => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function openMyGames(page: Page, mocks: MockOptions = MOCKS) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupJourneyApiMocks(page, mocks);
  await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'My Games' })).toBeVisible();
}

async function openAnalysis(page: Page, mocks: MockOptions = MOCKS) {
  await openMyGames(page, mocks);
  await page.getByRole('button', { name: /Analyze/i }).first().click();
  await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
}

test.describe('Journey J04: today', () => {
  test('step 1: speed tabs filter the list', async ({ page }) => {
    await openMyGames(page);
    await expect(page.getByText('nakamura')).toBeVisible();
    await page.getByRole('button', { name: /^Blitz$/i }).click();
    await expect(page.getByText('GrandmasterBlitz')).toBeVisible();
    await expect(page.getByText('nakamura')).not.toBeVisible();
    await page.getByRole('button', { name: /^All$/i }).click();
    await expect(page.getByText('nakamura')).toBeVisible();
  });

  test('steps 3–6: open a game, inspect a mistake, practise it, and come back to the same analysis', async ({ page }) => {
    await openAnalysis(page);
    await expect(page.getByText(/Back to My Games/i)).toBeVisible();
    await expect(page.getByText(/carlsen vs nakamura/i)).toBeVisible();
    await expect(page.getByText('Bc4').first()).toBeVisible();

    await page.getByRole('button', { name: /Practice this mistake/i }).click();
    await expect(page).toHaveURL(/#puzzles/);
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    await page.getByRole('button', { name: /Back to Game Analysis/i }).click();
    await expect(page).toHaveURL(/#game-analysis/);
    await expect(page.getByRole('button', { name: /Practice this mistake/i })).toBeVisible();
  });

  test('step 6: Structural and Dynamic similar positions, and practice from one returns to the analysis', async ({ page }) => {
    await openAnalysis(page);
    await page.getByRole('button', { name: /Structural Similarities/i }).click();
    await expect(page.getByText('GrandmasterA')).toBeVisible();
    await expect(page.getByText('TacticianB')).toBeVisible();

    await page.route('**/api/positions/similar*mode=DYNAMIC*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          queryFen: MOCK_GAME_ANALYSIS.plies[0].preMoveFen,
          candidatesEvaluated: 40,
          shortlistedCandidatesCount: MOCK_DYNAMIC_SIMILAR.length,
          engineCompletedCount: MOCK_DYNAMIC_SIMILAR.length,
          dynamicSimilarityApplied: true,
          fallbackReason: null,
          queryStatus: 'COMPLETED',
          queryAchievedDepth: 16,
          queryPrincipalVariations: [],
          results: MOCK_DYNAMIC_SIMILAR,
        }),
      });
    });

    await page.getByRole('button', { name: /Dynamic Similarities/i }).click();
    await expect(page.getByText('DynamicMaster')).toBeVisible();

    await page.getByRole('button', { name: /^Practice$/i }).first().click();
    await expect(page).toHaveURL(/#puzzles/);
    await page.getByRole('button', { name: /Back to Game Analysis/i }).click();
    await expect(page).toHaveURL(/#game-analysis/);
    await expect(page.getByText('GrandmasterA')).toBeVisible();
  });

  test('no games: the page points to Import Games', async ({ page }) => {
    await openMyGames(page, { authenticated: true, games: [] });
    await expect(page.getByText('No games found')).toBeVisible();
  });
});

test.describe('Journey J04: agreed game list', () => {
  test('step 1: no engine name on My Games', async ({ page }) => {
    test.fail(true, 'Not built: engine name removed from My Games (F46)');
    await openMyGames(page);
    await expect(page.getByText(/Stockfish/i)).toHaveCount(0);
  });

  test('step 2: a card shows the opening and length, and "Not analysed yet" with Analyze', async ({ page }) => {
    test.fail(true, 'Not built: opening, length and analysis status on game cards (F47; backend #889)');
    // PROVISIONAL (#889): analysis status and opening per game.
    const games = MOCK_GAMES.map((g) => (g.id === 'game-101' ? { ...g, analysisStatus: 'NOT_ANALYZED', openingName: 'Ruy Lopez', moveCount: 3 } : g));
    await openMyGames(page, { ...MOCKS, games });
    const card = carlsenNakamura(page);
    await expect(card.getByText('Ruy Lopez')).toBeVisible();
    await expect(card.getByText('3 moves')).toBeVisible();
    await expect(card.getByText('Not analysed yet')).toBeVisible();
    await expect(card.getByRole('button', { name: /^Analyze$/ })).toBeVisible();
  });

  test('step 2: an analysed game shows its mistake and blunder counts, and View analysis does not analyse again', async ({ page }) => {
    test.fail(true, 'Not built: analysed status and counts on game cards, and reading stored analysis (F47; backend #889)');
    // PROVISIONAL (#889): counts of your moves in each band, and stored analysis read without analysing.
    const games = MOCK_GAMES.map((g) => (g.id === 'game-101' ? { ...g, analysisStatus: 'ANALYZED', mistakeCount: 1, blunderCount: 1 } : g));
    await openMyGames(page, { ...MOCKS, games });
    await page.route(/\/api\/games\/game-101\/analysis$/, (route) => route.fulfill({ json: MOCK_GAME_ANALYSIS }));
    const analyzeCalls: string[] = [];
    page.on('request', (r) => { if (ANALYZE_REQUEST.test(r.url())) analyzeCalls.push(r.url()); });

    const card = carlsenNakamura(page);
    await expect(card.getByText('1 mistake · 1 blunder')).toBeVisible();
    await card.getByRole('button', { name: /^View analysis$/ }).click();
    await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
    expect(analyzeCalls).toHaveLength(0);
  });

  test('step 3: Analyze opens the page at once with progress, and the first mistake opens before the rest arrive', async ({ page }) => {
    test.fail(true, 'Not built: progressive analysis with progress (F48; backend #889)');
    // PROVISIONAL (#889): analysis runs as a job; the stored-analysis read returns what is ready so far.
    let calls = 0;
    const partial = { ...MOCK_GAME_ANALYSIS, analysisStatus: 'IN_PROGRESS', analyzedMoves: 12, totalMoves: 40, plies: [MOCK_GAME_ANALYSIS.plies[0]] };
    const complete = { ...MOCK_GAME_ANALYSIS, analysisStatus: 'COMPLETE', analyzedMoves: 40, totalMoves: 40 };
    await openMyGames(page);
    await page.route(ANALYZE_REQUEST, (route) => route.fulfill({ status: 202, json: { gameId: 'game-101', analysisStatus: 'IN_PROGRESS' } }));
    await page.route(/\/api\/games\/game-101\/analysis$/, (route) => {
      calls += 1;
      return route.fulfill({ json: calls < 3 ? partial : complete });
    });

    await page.getByRole('button', { name: /Analyze/i }).first().click();
    await expect(page.getByText(/Analysing your game… 12 of 40 moves/)).toBeVisible();
    // The first mistake is shown and opened while analysis continues.
    await expect(page.getByRole('button', { name: /Practice this mistake/i })).toBeVisible();
    await expect(page.getByText('Bc4').first()).toBeVisible();
    // When the rest arrive, the progress goes and the later mistake appears.
    await expect(page.getByText(/Analysing your game…/)).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText('d3').first()).toBeVisible();
  });
});

test.describe('Journey J04: agreed analysis page', () => {
  test('step 4: the threshold slider names the band as it moves', async ({ page }) => {
    test.fail(true, 'Not built: band label on the threshold slider (flowchart 2.4)');
    await openAnalysis(page);
    for (const [value, band] of [['0.5', 'Inaccuracy'], ['1.25', 'Mistake'], ['2.5', 'Blunder']] as const) {
      await setSlider(page, 'Eval Loss Threshold', value);
      await expect(page.locator('[data-testid="threshold-band"]')).toHaveText(band);
    }
  });

  test('step 5: each move shows its loss band and think time, with no raw labels', async ({ page }) => {
    test.fail(true, 'Not built: band and plain think-time labels in the move list (F49)');
    await openAnalysis(page, { ...MOCKS });
    await setSlider(page, 'Eval Loss Threshold', '0.8');
    const bc4 = page.locator('[data-testid="analysis-ply"]').filter({ hasText: 'Bc4' });
    const d3 = page.locator('[data-testid="analysis-ply"]').filter({ hasText: 'd3' });
    await expect(bc4).toContainText('Mistake');
    await expect(bc4).toContainText('12 s');
    await expect(bc4).not.toContainText(/Significant|Critical/);
    await expect(d3).toContainText('Blunder');
    await expect(d3).toContainText('75 s');
    await expect(d3).toContainText('Significant');
    await expect(page.getByText(/NO_CONCERN|SIGNIFICANT|\(WHITE\)/)).toHaveCount(0);
  });

  test('step 6: the board shows the move played, highlighted, with its symbol', async ({ page }) => {
    test.fail(true, 'Not built: played move shown on the analysis board (F50)');
    await openAnalysis(page);
    await page.locator('[data-testid="analysis-ply"]').filter({ hasText: 'Bc4' }).click();
    const board = page.locator('[data-testid="analysis-board"]');
    // PROVISIONAL test hooks on the analysis board.
    await expect(board).toHaveAttribute('data-board-fen', MOCK_GAME_ANALYSIS.plies[0].postMoveFen);
    await expect(board.locator('[data-square="f1"][data-highlight="played"]')).toHaveCount(1);
    await expect(board.locator('[data-square="c4"][data-highlight="played"]')).toHaveCount(1);
    await expect(board.locator('[data-square="c4"] [data-testid="move-annotation"]')).toHaveText('?');
  });
});

test.describe('Journey J04: agreed analysis lifecycle', () => {
  // PROVISIONAL (#889): per-game status while analysing, and partial analysis reads.
  const inProgress = { ...MOCK_GAME_ANALYSIS, analysisStatus: 'IN_PROGRESS', analyzedMoves: 12, totalMoves: 40, plies: [MOCK_GAME_ANALYSIS.plies[0]] };
  const withStatus = (status: Record<string, unknown>) =>
    MOCK_GAMES.map((g) => (g.id === 'game-101' ? { ...g, ...status } : g));

  test('leaving or reloading during analysis keeps its progress and the mistakes found so far', async ({ page }) => {
    test.fail(true, 'Not built: analysis progress kept across tab switches and reloads (backend #889)');
    await openMyGames(page, { ...MOCKS, games: withStatus({ analysisStatus: 'IN_PROGRESS', analyzedMoves: 12, totalMoves: 40 }) });
    await page.route(/\/api\/games\/game-101\/analysis$/, (route) => route.fulfill({ json: inProgress }));
    await expect(carlsenNakamura(page).getByText('Analysing… 12 of 40 moves')).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(carlsenNakamura(page).getByText('Analysing… 12 of 40 moves')).toBeVisible();
    await carlsenNakamura(page).click();
    await expect(page.getByText(/Analysing your game… 12 of 40 moves/)).toBeVisible();
    await expect(page.getByText('Bc4').first()).toBeVisible();
  });

  test('a partly analysed game offers Continue analysis', async ({ page }) => {
    test.fail(true, 'Not built: "Partly analysed" with "Continue analysis" (F52; backend #889)');
    await openMyGames(page, { ...MOCKS, games: withStatus({ analysisStatus: 'PARTLY_ANALYZED', analyzedMoves: 18, totalMoves: 40 }) });
    const card = carlsenNakamura(page);
    await expect(card.getByText('Partly analysed · 18 of 40 moves')).toBeVisible();
    await expect(card.getByRole('button', { name: /^View analysis$/ })).toBeVisible();
    const started = page.waitForRequest((r) => ANALYZE_REQUEST.test(r.url()) && r.method() === 'POST');
    await card.getByRole('button', { name: /^Continue analysis$/ }).click();
    await started;
  });

  test('Analyze on a second game while one runs queues it', async ({ page }) => {
    test.fail(true, 'Not built: queued analysis (backend #889)');
    await openMyGames(page, { ...MOCKS, games: withStatus({ analysisStatus: 'IN_PROGRESS', analyzedMoves: 12, totalMoves: 40 }) });
    const blitz = page.locator('[data-testid="game-card"]').filter({ hasText: 'GrandmasterBlitz' });
    await blitz.getByRole('button', { name: /^Analyze$/ }).click();
    await expect(blitz.getByText('Waiting…')).toBeVisible();
  });
});

test.describe('Journey J04: agreed analysis details', () => {
  test('no mistakes at the threshold says so and offers Show inaccuracies', async ({ page }) => {
    test.fail(true, 'Not built: empty move list message with "Show inaccuracies" (flowchart 2.4)');
    await openAnalysis(page);
    await setSlider(page, 'Eval Loss Threshold', '3');
    await expect(page.getByText(/No mistakes at 3\.00 pawns/)).toBeVisible();
    await page.getByRole('button', { name: /^Show inaccuracies$/ }).click();
    await expect(page.getByLabel('Eval Loss Threshold')).toHaveValue('0.3');
  });

  test('a game with nothing at 0.30 or more says it was clean', async ({ page }) => {
    test.fail(true, 'Not built: clean-game message (flowchart 2.4)');
    await openAnalysis(page, { ...MOCKS, gameAnalysis: { ...MOCK_GAME_ANALYSIS, plies: [] } });
    await expect(page.getByText('No inaccuracies, mistakes or blunders in this game.')).toBeVisible();
  });

  test('the thinking-time chips are All, Significant and Critical', async ({ page }) => {
    test.fail(true, 'Not built: renamed thinking-time chips (flowchart 2.4)');
    await openAnalysis(page);
    for (const name of ['All', 'Significant', 'Critical']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: /^(Minor|None)$/ })).toHaveCount(0);
  });

  test('the best move shows without a placeholder when its evaluation is missing', async ({ page }) => {
    test.fail(true, 'Not built: best move without placeholder (F51)');
    const noBestEval = { ...MOCK_GAME_ANALYSIS, plies: [{ ...MOCK_GAME_ANALYSIS.plies[0], bestEvalCp: null }, MOCK_GAME_ANALYSIS.plies[1]] };
    await openAnalysis(page, { ...MOCKS, gameAnalysis: noBestEval });
    await expect(page.getByText('Best move: Bb5')).toBeVisible();
    await expect(page.getByText(/\(-\)/)).toHaveCount(0);
  });
});

test.describe('Journey J04: agreed list size and guests', () => {
  test('games are newest first, and Load more games fetches the next 50', async ({ page }) => {
    test.fail(true, 'Not built: newest-first order and "Load more games" (F56)');
    const many = Array.from({ length: 50 }, (_, i) => ({ ...MOCK_GAMES[0], id: `game-${i}`, platformGameId: `chesscom-${i}` }));
    // PROVISIONAL: order by date played, newest first.
    const first = page.waitForRequest((r) => /\/api\/games\?/.test(r.url()) && r.url().includes('sort=playedAt'));
    await openMyGames(page, { ...MOCKS, games: many });
    await first;
    const next = page.waitForRequest((r) => /\/api\/games\?/.test(r.url()) && r.url().includes('page=1'));
    await page.getByRole('button', { name: /^Load more games$/ }).click();
    await next;
  });

  test('a guest who imported games analyses them by username', async ({ page }) => {
    test.fail(true, 'Not built: guest game analysis (F55; backend #889)');
    await page.addInitScript(() => window.localStorage.setItem('chessecho_username', 'guestplayer'));
    await openMyGames(page, { ...MOCKS, authenticated: false });
    await page.getByRole('button', { name: /Analyze/i }).first().click();
    await expect(page.getByText(/Connect your Chess.com account/i)).toHaveCount(0);
    await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
  });

  test('the analysis uses the practice board and side panel, with a large board', async ({ page }) => {
    test.fail(true, 'Not built: practice workspace layout on the analysis page (F100)');
    // 1. Open a game's analysis at a desktop size.
    await openAnalysis(page);

    // 2. The board area and side panel are the practice ones, and the board is as large as in practice (680 px).
    const board = page.locator('[data-testid="practice-board-area"]');
    await expect(board).toBeVisible();
    await expect(page.locator('[data-testid="practice-sidebar-panel"]')).toBeVisible();
    const box = await board.boundingBox();
    expect(box && box.width, 'board width').toBeGreaterThanOrEqual(600);
  });

  test('each similar-positions search has its own count, 5 to begin with', async ({ page }) => {
    test.fail(true, 'Not built: number of similar positions to fetch, per type (F101)');
    // 1. Open Structural similarities on a move: the default asks for 5.
    await openAnalysis(page);
    const similar = (mode: string, limit: number) =>
      page.waitForRequest((r) => /\/api\/positions\/similar/.test(r.url()) && r.url().includes(`mode=${mode}`) && r.url().includes(`limit=${limit}`));
    const firstStructural = similar('STRUCTURAL', 5);
    await page.getByRole('button', { name: /Structural Similarities/i }).click();
    await firstStructural;

    // 2. Asking for 10 Structural results fetches 10, and Dynamic still asks for 5.
    const tenStructural = similar('STRUCTURAL', 10);
    await page.getByLabel('Number of structural results').selectOption('10');
    await tenStructural;
    const fiveDynamic = similar('DYNAMIC', 5);
    await page.getByRole('button', { name: /Dynamic Similarities/i }).click();
    await fiveDynamic;
  });

  test('above the list, one line shows which moves get similar positions and how many, with a Change link', async ({ page }) => {
    test.fail(true, 'Not built: similar-positions choice next to Analyze (F102)');
    // 1. Open My Games.
    await openMyGames(page);

    // 2. The line shows the defaults, and Change opens them.
    await expect(page.getByText('Similar positions: Mistakes and worse · 5 structural · 5 dynamic')).toBeVisible();
    await page.getByRole('button', { name: 'Change' }).click();
    await expect(page.getByLabel('Find similar positions for')).toBeVisible();
    await expect(page.getByLabel('Structural results')).toHaveValue('5');
    await expect(page.getByLabel('Dynamic results')).toHaveValue('5');
  });

  test('"Blunders only" finds similar positions for the blunder alone, and the game is still analysed in full', async ({ page }) => {
    test.fail(true, 'Not built: similar positions found for the moves at or above the threshold chosen at Analyze (F102)');
    // 1. Choose Blunders only, then press Analyze.
    const looked = new Set<string>();
    await page.route('**/api/positions/similar*', async (route) => {
      looked.add(new URL(route.request().url()).searchParams.get('fen') ?? '');
      await route.fallback();
    });
    await openMyGames(page);
    await page.getByRole('button', { name: 'Change' }).click();
    await page.getByLabel('Find similar positions for').selectOption({ label: 'Blunders only' });
    await page.getByRole('button', { name: /Analyze/i }).first().click();

    // 2. Both moves are analysed, but only the blunder (d3) has similar positions looked up.
    const [bc4, d3] = MOCK_GAME_ANALYSIS.plies;
    await expect(page.getByText('Bc4').first()).toBeVisible();
    await expect.poll(() => looked.has(d3.preMoveFen)).toBe(true);
    expect(looked.has(bc4.preMoveFen)).toBe(false);
  });

  test('at most the 10 costliest moves are searched, and the page says so', async ({ page }) => {
    test.fail(true, 'Not built: cap on moves searched at Analyze (F102)');
    // 1. A game with 12 blunders.
    const plies = Array.from({ length: 12 }, (_, i) => ({
      ...MOCK_GAME_ANALYSIS.plies[1],
      plyNumber: 9 + i * 2,
      movePlayed: `d${i + 3}`,
      evalLoss: 2 + i * 0.1,
      preMoveFen: `r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 ${4 + i}`,
    }));
    const looked = new Set<string>();
    await page.route('**/api/positions/similar*', async (route) => {
      looked.add(new URL(route.request().url()).searchParams.get('fen') ?? '');
      await route.fallback();
    });

    // 2. Press Analyze with the defaults.
    await openMyGames(page, { ...MOCKS, gameAnalysis: { ...MOCK_GAME_ANALYSIS, plies } });
    await page.getByRole('button', { name: /Analyze/i }).first().click();

    // 3. The page says 10 of the 12 moves were searched, and only 10 positions were looked up.
    await expect(page.getByText('Searching the 10 costliest of 12 moves')).toBeVisible();
    await expect.poll(() => looked.size).toBe(10);
  });

  test('a move in the list shows how many similar positions were found', async ({ page }) => {
    test.fail(true, 'Not built: similar-position counts in the move list (F102)');
    // 1. Analyse with the defaults; both moves qualify.
    await openAnalysis(page);

    // 2. Each move shows its counts once found.
    await expect(page.getByText(/Structural \d+ · Dynamic \d+/).first()).toBeVisible();
  });

  test('the sidebar has Moves and Similar tabs', async ({ page }) => {
    test.fail(true, 'Not built: Moves and Similar tabs in the analysis sidebar (F103)');
    await openAnalysis(page);
    const sidebar = page.locator('[data-testid="practice-sidebar-panel"]');
    await expect(sidebar.getByRole('tab', { name: 'Moves' })).toBeVisible();
    await expect(sidebar.getByRole('tab', { name: 'Similar' })).toBeVisible();
  });

  test('Next and Previous mistake, and the arrow keys, move between the mistakes', async ({ page }) => {
    test.fail(true, 'Not built: stepping between mistakes (F104)');
    // 1. Two mistakes; the first (Bc4, best move Bb5) is open.
    await openAnalysis(page);
    await expect(page.getByText(/\bBb5\b/)).toBeVisible();

    // 2. Next mistake opens the second (d3, best move O-O); the left arrow key goes back.
    await page.getByRole('button', { name: 'Next mistake' }).click();
    await expect(page.getByText(/\bO-O\b/)).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByText(/\bBb5\b/)).toBeVisible();
  });

  test('"Whole game" steps through every move, and a move without an evaluation says so', async ({ page }) => {
    test.fail(true, 'Not built: Whole game switch and "Not evaluated" (F104, F107)');
    // 1. One move in the game has no engine evaluation.
    const plies = [
      ...MOCK_GAME_ANALYSIS.plies,
      { ...MOCK_GAME_ANALYSIS.plies[0], plyNumber: 11, movePlayed: 'Nc3', evalLoss: null, evalCp: null, bestEvalCp: null, weaknessSeverity: 'UNEVALUATED', hasEvaluation: false },
    ];
    await openAnalysis(page, { ...MOCKS, gameAnalysis: { ...MOCK_GAME_ANALYSIS, plies } });

    // 2. The Whole game switch lists every move, and the unevaluated one says "Not evaluated".
    await page.getByRole('switch', { name: 'Whole game' }).click();
    await expect(page.getByText('Not evaluated')).toBeVisible();
  });

  test('the board has an eval bar, a best-move arrow switch and a flip button', async ({ page }) => {
    test.fail(true, 'Not built: eval bar, best-move arrow and flip on the analysis board (F105)');
    await openAnalysis(page);
    // data-testid="eval-bar" is a test hook the shared EvalBar is expected to expose.
    await expect(page.locator('[data-testid="eval-bar"]')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Show best move' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Flip board' })).toBeVisible();
  });

  test('reloading returns to the same game and the same move', async ({ page }) => {
    test.fail(true, 'Not built: reload keeps the game and move (F106)');
    // 1. Open the second mistake (d3, best move O-O).
    await openAnalysis(page);
    await page.getByText('d3').first().click();
    await expect(page.getByText(/\bO-O\b/)).toBeVisible();

    // 2. After a reload the same game and move are open.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/\bO-O\b/)).toBeVisible();
  });

  test('while the analysis runs, new moves arrive without changing your selection or the list', async ({ page }) => {
    test.fail(true, 'Not built: analysis as a background job with partial results (F106; backend #889)');
    // 1. PROVISIONAL (#889): starting returns at once, and reading the analysis returns the moves analysed so far.
    let moves = 1;
    await openMyGames(page);
    await page.route('**/api/games/*/analyze', (route) =>
      route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ status: 'RUNNING' }) })
    );
    await page.route('**/api/games/*/analysis', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...MOCK_GAME_ANALYSIS,
          analysisStatus: 'IN_PROGRESS',
          movesAnalysed: moves * 12,
          movesTotal: 40,
          plies: MOCK_GAME_ANALYSIS.plies.slice(0, moves),
        }),
      })
    );
    await page.getByRole('button', { name: /Analyze/i }).first().click();

    // 2. The first mistake (Bc4, best move Bb5) is open while the analysis shows its progress.
    await expect(page.getByText('Analysing your game… 12 of 40 moves')).toBeVisible();
    await expect(page.getByText(/\bBb5\b/)).toBeVisible();

    // 3. A second mistake arrives: a quiet note appears, the open move stays, and the list keeps its order.
    moves = 2;
    await expect(page.getByText('1 new move')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/\bBb5\b/)).toBeVisible();
    await expect(page.getByText(/\bO-O\b/)).toHaveCount(0);
  });

  test('a game opens at a given move from a link', async ({ page }) => {
    test.fail(true, 'Not built: opening a game at a move (F107); the link format is provisional');
    // 1. PROVISIONAL link: the game and the move number, as the Exact-Position "Analyze" link would build it.
    await setupJourneyApiMocks(page, MOCKS);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#game-analysis?game=game-101&ply=9', { waitUntil: 'domcontentloaded' });

    // 2. The game opens on that move: the second mistake (d3, best move O-O).
    await expect(page.getByText(/carlsen vs nakamura/i)).toBeVisible();
    await expect(page.getByText(/\bO-O\b/)).toBeVisible();
  });

  test('the board faces your side, and flip turns it', async ({ page }) => {
    test.fail(true, 'Not built: board facing your side with a flip button on the analysis board (F105)');
    // 1. A game you played as Black.
    const asBlack = { ...MOCK_GAME_ANALYSIS, plies: MOCK_GAME_ANALYSIS.plies.map((ply) => ({ ...ply, playerColor: 'BLACK' })) };
    await openAnalysis(page, { ...MOCKS, gameAnalysis: asBlack });

    // 2. The first square drawn (top left) is h1, which is how a board faces Black; Flip board turns it to a8.
    const firstSquare = () => page.locator('[data-testid="practice-board-area"] [data-square]').first().getAttribute('data-square');
    await expect.poll(firstSquare).toBe('h1');
    await page.getByRole('button', { name: 'Flip board' }).click();
    await expect.poll(firstSquare).toBe('a8');
  });

  test('a move has "Find similar positions", which opens Similar Positions at that position and returns', async ({ page }) => {
    test.fail(true, 'Not built: Find similar positions on a move in My Games (F132)');
    await openAnalysis(page);
    await page.getByRole('button', { name: 'Find similar positions' }).click();
    await expect(page).toHaveURL(/#similar-positions/);
    await page.getByRole('button', { name: /^Back to Game Analysis$|^Back to My Games$/ }).click();
    await expect(page).toHaveURL(/#game-analysis/);
  });

  test('every game card has a "View game" link', async ({ page }) => {
    test.fail(true, 'Not built: "View game" on every game card (F110)');
    await openMyGames(page);
    const card = carlsenNakamura(page);
    await expect(card.getByRole('link', { name: 'View game' })).toBeVisible();
  });

  test('when the engine is at capacity the page says so in plain words and Try again recovers', async ({ page }) => {
    test.fail(true, 'Not built: plain capacity message with Try again, no engine name (F172)');
    // The server answers 429 CAPACITY_EXCEEDED with Retry-After: 5 and what is available so far.
    let busy = true;
    await openMyGames(page);
    await page.route(ANALYZE_REQUEST, (route) =>
      busy
        ? route.fulfill({
            status: 429,
            headers: { 'Retry-After': '5' },
            json: { ...MOCK_GAME_ANALYSIS, analysisStatus: 'CAPACITY_EXCEEDED' },
          })
        : route.fulfill({ json: { ...MOCK_GAME_ANALYSIS, analysisStatus: 'COMPLETE' } })
    );
    await page.getByRole('button', { name: /Analyze/i }).first().click();

    await expect(page.getByText('The engine is busy. Showing the moves evaluated so far. Try again in a few seconds.')).toBeVisible();
    await expect(page.getByText(/Stockfish/i)).toHaveCount(0);
    busy = false;
    await page.getByRole('button', { name: 'Try again' }).click({ timeout: 8_000 });
    await expect(page.getByText(/engine is busy/i)).toHaveCount(0);
  });
});

// Runs on the mocked API by default and on the real backend with JOURNEY_BACKEND=real (issue #911).
test.describe('J04 happy path @real', () => {
  test('the list is the backend\'s, and analysing a game shows its mistakes', async ({ page }) => {
    await prepare(page, 'imported', MOCKS);
    await walkMyGames(page);
  });
});
