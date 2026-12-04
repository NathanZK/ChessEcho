import { test, expect, type Page } from '@playwright/test';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_ACCOUNT,
  DEFAULT_MOCK_PUZZLE,
  DEFAULT_MOCK_RECURRING_WEAKNESS,
  DEFAULT_MOCK_DYNAMIC_RECURRING_WEAKNESS,
  DEFAULT_MOCK_CLUSTER_POSITION,
  DEFAULT_MOCK_PUZZLE_WEAKNESS,
  type MockOptions,
} from './fixtures/mockApi';
import { buildExactPlyChessComUrl } from '../src/utils/urlUtils';
import { prepare, REAL, expectDeterministicBuilds } from './support/journeyEnv';
import { walkLibrary } from './happy/walks';

/*
 * Journey J01: Weakness Library (docs/testing/journey-registry.md, flowchart 2.1).
 *
 * EXPECTED TO FAIL until the J01 frontend changes listed on #851 land. These specs encode the behavior the
 * product owner agreed in the #851 walkthrough, not the current UI, so a failure here means "not built yet",
 * not a broken test. The real backend needs #886 (ranking, criticality, rates, occurrences) and #887 (build
 * and rebuild of both types, freshness, finding a running build).
 *
 * Test titles name the journey steps posted on #851: 1 open the library · 2 build · 3 the ranked list ·
 * 4 a card · 5 variations · 6 practise (through J02) · 7 rebuild after new games · 8 come back.
 *
 * Names marked PROVISIONAL are contracts #886, #887 and #888 are expected to add. Align them with those
 * issues' DTOs once they define them.
 *
 * Not encoded: per-variation Solved / Attempted status (proposed), and weakness identity across rebuilds
 * (PO-DEC-09, resolved: a weakness has no identity across rebuilds).
 */

const REP_FEN = DEFAULT_MOCK_RECURRING_WEAKNESS.representativeFen;

// Three variations of the structural cluster.
const VARIATION_A = {
  ...DEFAULT_MOCK_CLUSTER_POSITION,
  positionId: 'pos-rec-1',
  fen: REP_FEN,
  // PROVISIONAL (#886)
  occurrenceCount: 1,
  occurrences: [{ gameId: 'game-a1', platformGameId: 'https://www.chess.com/game/live/1001', plyNumber: 5 }],
};
const VARIATION_B = {
  ...DEFAULT_MOCK_CLUSTER_POSITION,
  positionId: 'pos-rec-2',
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
  playerColor: 'BLACK',
  movePlayed: 'h6',
  targetMove: 'Nf6',
  acceptableMoves: [{ move: 'Nf6', evalLoss: 0.0 }],
  plyNumber: 6,
  occurrenceCount: 3,
  // PROVISIONAL (#886): every time the position was played, good moves included, with date, move played, loss and
  // its band (INACCURACY / MISTAKE / BLUNDER, or NO_CONCERN for a good move).
  occurrences: [
    { gameId: 'game-b1', platformGameId: 'https://www.chess.com/game/live/2001', plyNumber: 6, playedAt: '2026-03-12', movePlayed: 'h6', evalLoss: 1.8, severity: 'BLUNDER' },
    { gameId: 'game-b2', platformGameId: 'https://www.chess.com/game/live/2002', plyNumber: 6, playedAt: '2026-03-20', movePlayed: 'h6', evalLoss: 0.9, severity: 'MISTAKE' },
    { gameId: 'game-b3', platformGameId: 'https://www.chess.com/game/live/2003', plyNumber: 6, playedAt: '2026-04-02', movePlayed: 'Nf6', evalLoss: 0.0, severity: 'NO_CONCERN', gameAnalysed: true },
  ],
};
const VARIATION_C = {
  ...DEFAULT_MOCK_CLUSTER_POSITION,
  positionId: 'pos-rec-3',
  fen: 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
  playerColor: 'BLACK',
  movePlayed: 'Bc5',
  targetMove: 'a6',
  acceptableMoves: [{ move: 'a6', evalLoss: 0.0 }],
  plyNumber: 6,
  occurrenceCount: 1,
  occurrences: [{ gameId: 'game-c1', platformGameId: 'https://www.chess.com/game/live/3001', plyNumber: 6 }],
};

// PROVISIONAL (#886): criticality is the EvaluationLossPolicy band of the mean mistake loss, the list is ranked
// by that loss, and rates are the share of occurrences that were an inaccuracy, a mistake or a blunder.
const STRUCTURAL_CLUSTER = {
  ...DEFAULT_MOCK_RECURRING_WEAKNESS,
  memberPositionCount: 3,
  totalOccurrences: 5,
  meanMistakeLoss: 1.1,
  criticality: 'MISTAKE',
  rates: { inaccuracy: 20, mistake: 40, blunder: 20 },
  // PROVISIONAL (#886, #898): the shares of every occurrence for the bar, adding up to 100.
  evalLossPercentages: { NO_CONCERN: 20, INACCURACY: 20, MISTAKE: 40, BLUNDER: 20 },
  // PROVISIONAL (#886): results in your actual games where the cluster's positions occurred.
  results: { wins: 4, draws: 1, losses: 5, scoreRate: 45 },
  // Severities follow DecisionTimingPolicy: Rapid >= 120 s is CRITICAL.
  timeControlDecisionStats: [{ timeControl: 'RAPID', occurrences: 5, averageDecisionTimeMs: 125_000, decisionSeverity: 'CRITICAL' }],
};
const DYNAMIC_CLUSTER = {
  ...DEFAULT_MOCK_DYNAMIC_RECURRING_WEAKNESS,
  meanMistakeLoss: 2.2,
  criticality: 'BLUNDER',
  rates: { inaccuracy: 10, mistake: 25, blunder: 35 },
  // Blitz 30–60 s is SIGNIFICANT under DecisionTimingPolicy.
  timeControlDecisionStats: [{ timeControl: 'BLITZ', occurrences: 18, averageDecisionTimeMs: 35_000, decisionSeverity: 'SIGNIFICANT' }],
};
// Ranked by cost: Dynamic (2.2 pawns) before Structural (1.1 pawns).
const RANKED = [DYNAMIC_CLUSTER, STRUCTURAL_CLUSTER];

// A weakness's puzzles, as GET /api/puzzles serves them scoped with clusterId.
const STRUCTURAL_PUZZLE = {
  ...DEFAULT_MOCK_PUZZLE,
  puzzleId: VARIATION_A.positionId,
  weakness: { ...DEFAULT_MOCK_PUZZLE_WEAKNESS, clusterId: STRUCTURAL_CLUSTER.clusterId },
  tags: [],
};

function libraryMocks(overrides: MockOptions = {}): MockOptions {
  return {
    authenticated: true,
    recurringWeaknesses: RANKED,
    recurringWeaknessResolver: () => RANKED,
    clusterPositionsByCluster: { [STRUCTURAL_CLUSTER.clusterId]: [VARIATION_A, VARIATION_B, VARIATION_C] },
    puzzles: [STRUCTURAL_PUZZLE],
    extraBestMoves: ['Bb5', 'Nf6', 'a6'],
    ...overrides,
  };
}

const LIST_REQUEST = /\/api\/weaknesses\/recurring\?/;
const weaknessCards = (page: Page) => page.locator('[data-testid="weakness-cluster-card"]');
const structuralCard = (page: Page) => weaknessCards(page).filter({ hasText: 'Structural' });
const progressBanner = (page: Page) => page.getByText('Discovering Recurring Weaknesses...');
const buildButton = (page: Page) => page.getByRole('button', { name: /^Build clusters$/ });

async function openLibrary(page: Page) {
  await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: /Recurring Weakness Library/i })).toBeVisible();
}

function holdResponse() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

test.describe('Journey J01: Weakness Library', () => {
  test('step 1: the Weakness Library header item shows no count badge and opens the library', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    // Wait for Weakness Analysis to load its weaknesses, so a shared count badge would have been set.
    await expect(page.getByRole('heading', { name: 'Exact-Position Analysis' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Practice', exact: true }).first()).toBeVisible();
    const libraryTab = page.getByRole('button', { name: 'Weakness Library', exact: true });
    await expect(libraryTab).not.toHaveText(/\d/);
    await libraryTab.click();
    await expect(page.getByRole('heading', { name: /Recurring Weakness Library/i })).toBeVisible();
    await expect(libraryTab).not.toHaveText(/\d/);
  });

  test('step 3: a card shows the results of your games in the same words as Exact-Position Analysis', async ({ page }) => {
    // 1. One cluster has 10 games on record: 4 won, 1 drawn, 5 lost.
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);

    // 2. The card shows them as Exact-Position Analysis does, with the score rate over the games.
    const card = structuralCard(page);
    await expect(card).toContainText('Wins 4 · Draws 1 · Losses 5');
    await expect(card).toContainText('45.0% score rate');
  });

  test('step 3: one list ranks Structural and Dynamic weaknesses together by cost, with no type picker or filters', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    const listRequest = page.waitForRequest((r) => LIST_REQUEST.test(r.url()));
    await openLibrary(page);
    const url = new URL((await listRequest).url());

    await expect(weaknessCards(page)).toHaveCount(2);
    await expect(weaknessCards(page).nth(0)).toContainText('Dynamic');
    await expect(weaknessCards(page).nth(0)).toContainText('Blunder');
    await expect(weaknessCards(page).nth(1)).toContainText('Structural');
    await expect(weaknessCards(page).nth(1)).toContainText('Mistake');

    await expect(page.getByRole('button', { name: /Structural Weakness Clusters|Dynamic Weakness Clusters/i })).toHaveCount(0);
    for (const label of ['Filter by Phase', 'Filter by Speed', 'Filter by Threshold', 'Filter by Min Mistakes']) {
      await expect(page.getByLabel(label)).toHaveCount(0);
    }
    // Both types in one request, with no filters.
    for (const param of ['clusterType', 'minEvalLoss', 'playerColor', 'phase', 'timeControl', 'minMistakeCount']) {
      expect(url.searchParams.has(param), param).toBe(false);
    }
  });

  test('step 4: a card shows the representative, criticality, the bar of shares, and per-speed decision time', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    const card = structuralCard(page);

    await expect(card.getByText('Representative position')).toBeVisible();
    await expect(card.getByText(/3 variations/i)).toBeVisible();
    await expect(card.getByText('Mistake', { exact: true })).toBeVisible();
    await expect(card.getByText(/Rapid:\s*125\s*s,\s*Critical/i)).toBeVisible();

    // One bar shows every share at once, good moves included; there is no selector.
    await expect(card.getByText('Played well 20% · Inaccuracy 20% · Mistake 40% · Blunder 20%')).toBeVisible();
    await expect(card.getByRole('radio')).toHaveCount(0);

    await expect(card.getByText(/speed profile/i)).toHaveCount(0);
    await expect(card.getByRole('button', { name: /Inspect Evidence|Practice This Weakness/i })).toHaveCount(0);
    await expect(card.getByRole('button', { name: /See variations/i })).toBeVisible();
    await expect(card.getByRole('button', { name: /^Practice$/ })).toBeVisible();
  });

  test('step 5: the variations modal centres the representative and lists occurrences and per-occurrence game links', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();

    const modal = page.getByRole('dialog');
    await expect(modal.getByText('Representative position')).toBeVisible();
    await expect(modal.getByRole('button', { name: /Practice position/i })).toHaveCount(3);
    await expect(modal.getByText(/^1 time$/)).toHaveCount(2);
    await expect(modal.getByText(/^3 times$/)).toHaveCount(1);

    // "Show all 3 times" lists every time the position was played, newest first, good moves included: the date,
    // the move played, its band, and one "View game" link to Chess.com at the exact ply.
    // data-variation-id is a test hook the new modal is expected to expose per small board.
    const variationB = modal.locator('[data-variation-id="pos-rec-2"]');
    await variationB.getByRole('button', { name: /Show all 3 times/i }).click();
    const rows = variationB.getByRole('listitem');
    await expect(rows).toHaveCount(3);
    const newestFirst = [...VARIATION_B.occurrences].reverse();
    const bandNames: Record<string, string> = { NO_CONCERN: 'Played well', MISTAKE: 'Mistake', BLUNDER: 'Blunder', INACCURACY: 'Inaccuracy' };
    for (const [index, occurrence] of newestFirst.entries()) {
      await expect(rows.nth(index)).toContainText(occurrence.movePlayed);
      await expect(rows.nth(index)).toContainText(bandNames[occurrence.severity]);
      const href = buildExactPlyChessComUrl(occurrence.platformGameId, occurrence.plyNumber);
      expect(href).not.toBeNull();
      await expect(rows.nth(index).getByRole('link', { name: 'View game' })).toHaveAttribute('href', href as string);
      // J09: the same Analyze / View analysis link as Exact-Position's games, opening My Games at that move (#956).
      const analysed = 'gameAnalysed' in occurrence && occurrence.gameAnalysed;
      await expect(rows.nth(index).getByRole('link', { name: analysed ? 'View analysis' : 'Analyze', exact: true }))
        .toHaveAttribute('href', `#game-analysis?game=${occurrence.gameId}&ply=${occurrence.plyNumber}`);
    }
  });

  test('step 5: each variation is coloured by its worst band, and so is each time you played it', async ({ page }) => {
    // 1. PROVISIONAL (#886): each variation carries its headlineBand, the most severe band among its occurrences.
    const bands = { 'pos-rec-1': 'NO_CONCERN', 'pos-rec-2': 'BLUNDER', 'pos-rec-3': 'MISTAKE', 'pos-rec-4': 'INACCURACY' };
    const INACCURATE = { ...VARIATION_C, positionId: 'pos-rec-4' };
    const withBand = [VARIATION_A, VARIATION_B, VARIATION_C, INACCURATE].map((v) => ({ ...v, headlineBand: bands[v.positionId as keyof typeof bands] }));
    await setupJourneyApiMocks(page, libraryMocks({ clusterPositionsByCluster: { [STRUCTURAL_CLUSTER.clusterId]: withBand } }));
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();

    // 2. One ramp, read as hue ranges so the exact shade is free to change: red Blunder, orange Mistake, yellow
    //    Inaccuracy, green Played well; the band's name is written beside the colour. data-band is a test hook.
    const hueOf = (id: string) =>
      page.getByRole('dialog').locator(`[data-variation-id="${id}"]`).evaluate((el) => {
        const [r, g, b] = getComputedStyle(el).borderTopColor.match(/\d+/g)!.map((n) => Number(n) / 255);
        const max = Math.max(r, g, b);
        const d = max - Math.min(r, g, b);
        const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return { band: el.getAttribute('data-band'), hue: h * 60, text: el.textContent ?? '' };
      });
    const blunder = await hueOf('pos-rec-2');
    const mistake = await hueOf('pos-rec-3');
    const inaccuracy = await hueOf('pos-rec-4');
    const played = await hueOf('pos-rec-1');
    expect(blunder.band).toBe('BLUNDER');
    expect(blunder.hue < 15 || blunder.hue > 345, 'blunder is red').toBe(true);
    expect(mistake.band).toBe('MISTAKE');
    expect(mistake.hue > 18 && mistake.hue < 44, 'mistake is orange').toBe(true);
    expect(inaccuracy.band).toBe('INACCURACY');
    expect(inaccuracy.hue >= 44 && inaccuracy.hue < 70, 'inaccuracy is yellow').toBe(true);
    expect(played.band).toBe('NO_CONCERN');
    expect(played.hue > 90 && played.hue < 160, 'played well is green').toBe(true);
    expect(mistake.text).toContain('Mistake');

    // The band's name is written in the band's colour too (J01, #956).
    const labelHue = await page.getByRole('dialog').locator('[data-variation-id="pos-rec-3"]').getByText('Mistake', { exact: true })
      .evaluate((el) => {
        const [r, g, b] = getComputedStyle(el).color.match(/\d+/g)!.map((n) => Number(n) / 255);
        const max = Math.max(r, g, b);
        const d = max - Math.min(r, g, b);
        const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return h * 60;
      });
    expect(labelHue > 18 && labelHue < 44, 'the Mistake label is orange').toBe(true);
  });

  test('step 5: each variation has "Find similar positions"', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Find similar positions' })).toHaveCount(3);
  });

  test('step 5: a variation you always played well says so', async ({ page }) => {
    // 1. A variation whose one occurrence was a good move.
    const wellPlayed = {
      ...VARIATION_A,
      occurrences: [{ ...VARIATION_A.occurrences[0], playedAt: '2026-04-02', movePlayed: 'Nf6', evalLoss: 0.0, severity: 'NO_CONCERN' }],
    };
    await setupJourneyApiMocks(page, libraryMocks({ clusterPositionsByCluster: { [STRUCTURAL_CLUSTER.clusterId]: [wellPlayed, VARIATION_B, VARIATION_C] } }));
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();

    // 2. The variation says "Played well 1 of 1", and its last time is shown.
    const variation = page.getByRole('dialog').locator('[data-variation-id="pos-rec-1"]');
    await expect(variation).toContainText('Played well 1 of 1');
    await expect(variation).toContainText(/Last played/i);
  });

  test('step 5: a variation says how many of its times you played well, not only when all were (#956)', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();
    await expect(page.getByRole('dialog').locator('[data-variation-id="pos-rec-2"]')).toContainText('Played well 1 of 3');
  });

  test('step 5: clicking the card board opens the same variations modal', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await structuralCard(page).getByText('Representative position').locator('..').locator('[data-square]').first().click();
    await expect(page.getByRole('dialog').getByRole('button', { name: /Practice position/i })).toHaveCount(3);
  });

  test('step 6: Practice on a card opens the Practice Puzzles queue on that weakness, and Back to Weakness Library returns to the list', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    // The queue is scoped to the weakness with clusterId.
    const scoped = page.waitForRequest((r) => /\/api\/puzzles\?/.test(r.url()) && r.url().includes(`clusterId=${STRUCTURAL_CLUSTER.clusterId}`));
    await structuralCard(page).getByRole('button', { name: /^Practice$/ }).click();
    await scoped;
    await expect(page).toHaveURL(/#puzzles/);
    await expect(page.getByText(/Structural weakness 1 · Mistake/)).toBeVisible();
    // No cluster puzzle list: J02 is the only practice queue.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // F14: the numbers are the queue's own evidence, never invented ones (a 100% rate over one game).
    await expect(page.getByText(`${STRUCTURAL_PUZZLE.mistakeRate.toFixed(1)}%`)).toBeVisible();
    await expect(page.getByText('100.0%')).toHaveCount(0);

    await page.getByRole('button', { name: 'Back to Weakness Library', exact: true }).click();
    await expect(page).toHaveURL(/#weaknesses/);
    await expect(weaknessCards(page)).toHaveCount(2);
  });

  test('step 6: Practice position on a variation opens the queue at that position, and Back to Weakness Library returns to the modal', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Practice position/i }).first().click();
    await expect(page).toHaveURL(/#puzzles/);
    await expect(page.locator('[data-testid="practice-board-area"]')).toHaveAttribute('data-puzzle-id', VARIATION_A.positionId);

    await page.getByRole('button', { name: 'Back to Weakness Library', exact: true }).click();
    await expect(page).toHaveURL(/#weaknesses/);
    const modal = page.getByRole('dialog');
    await expect(modal.getByText('Representative position')).toBeVisible();
    await expect(modal.getByRole('button', { name: /Practice position/i })).toHaveCount(3);
  });
});

test.describe('Journey J01: the queue opened on one weakness (#919)', () => {
  const board = (page: Page) => page.locator('[data-testid="practice-board-area"]');
  const practise = (page: Page) => structuralCard(page).getByRole('button', { name: /^Practice$/ }).click();

  test("step 6: opening a weakness resets the page's filters and does not apply them", async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Filter by Speed').selectOption('RAPID');
    await page.getByRole('button', { name: 'Weakness Library' }).first().click();

    const scoped = page.waitForRequest((r) => /\/api\/puzzles\?/.test(r.url()) && r.url().includes('clusterId='));
    await practise(page);
    expect(new URL((await scoped).url()).searchParams.has('timeControl')).toBe(false);
    await expect(board(page)).toHaveAttribute('data-puzzle-id', STRUCTURAL_PUZZLE.puzzleId);
    await expect(page.getByLabel('Filter by Speed')).toHaveCount(0);

    await page.getByRole('button', { name: 'Practice Puzzles' }).first().click();
    await expect(page.getByLabel('Filter by Speed')).toHaveValue('');
  });

  test('step 11: after Find similar positions and back, the same puzzle still leads back to the Library', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await practise(page);
    await expect(board(page)).toHaveAttribute('data-puzzle-id', STRUCTURAL_PUZZLE.puzzleId);

    await page.getByRole('button', { name: 'Find similar positions' }).click();
    await expect(page).toHaveURL(/#similar-positions/);
    await page.getByRole('button', { name: 'Back to Practice Puzzles' }).click();

    await expect(board(page)).toHaveAttribute('data-puzzle-id', STRUCTURAL_PUZZLE.puzzleId);
    await page.getByRole('button', { name: 'Back to Weakness Library', exact: true }).click();
    await expect(page).toHaveURL(/#weaknesses/);
    await expect(weaknessCards(page)).toHaveCount(2);
  });
});

test.describe('Journey J01: a weakness with nothing to practise', () => {
  test('step 6: a weakness with no playable position says "Nothing to practise yet" instead of Practice', async ({ page }) => {
    // PROVISIONAL (#886): how many member positions have an engine best move.
    const unplayable = { ...STRUCTURAL_CLUSTER, playablePositionCount: 0 };
    await setupJourneyApiMocks(page, libraryMocks({ recurringWeaknessResolver: () => [DYNAMIC_CLUSTER, unplayable] }));
    await openLibrary(page);
    const card = structuralCard(page);
    await expect(card.getByText('Nothing to practise yet')).toBeVisible();
    await expect(card.getByRole('button', { name: /^Practice$/ })).toHaveCount(0);
  });
});

test.describe('Journey J01: loading and errors', () => {
  test('the list: a loading message, then the cards', async ({ page }) => {
    const hold = holdResponse();
    await setupJourneyApiMocks(page, libraryMocks({ routeFaults: { recurringWeaknesses: { gate: hold.gate } } }));
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Loading Weakness Clusters...')).toBeVisible();
    hold.release();
    await expect(weaknessCards(page)).toHaveCount(2);
  });

  test('the list: a load error offers Retry', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks({ routeFaults: { recurringWeaknesses: { fault: 'server_error_500', failureCount: 1 } } }));
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/Failed to load recurring weaknesses/)).toBeVisible();
    await page.getByRole('button', { name: /^Retry$/ }).click();
    await expect(weaknessCards(page)).toHaveCount(2);
  });

  test('variations modal: loading, then an error with Retry', async ({ page }) => {
    const hold = holdResponse();
    await setupJourneyApiMocks(
      page,
      libraryMocks({ routeFaults: { clusterPositions: { gate: hold.gate, fault: 'server_error_500', failureCount: 1 } } })
    );
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();
    const modal = page.getByRole('dialog');
    await expect(modal.getByText(/Loading variations/i)).toBeVisible();
    hold.release();
    await expect(modal.getByText(/Failed to load variations/i)).toBeVisible();
    await modal.getByRole('button', { name: /^Retry$/ }).click();
    await expect(modal.getByRole('button', { name: /Practice position/i })).toHaveCount(3);
  });
});

// Building and rebuilding: a stateful discovery backend over the shared mocks.

const FRESHNESS_ROUTE = /\/api\/weaknesses\/recurring\/freshness(\?|$)/;
const LIST_ROUTE = /\/api\/weaknesses\/recurring(\?|$)/;
const JOB_ROUTE = /\/api\/weaknesses\/recurring\/jobs\//;
const ACTIVE_JOB_ROUTE = /\/api\/weaknesses\/recurring\/jobs\/active(\?|$)/;
const DISCOVER_ROUTE = '**/api/weaknesses/recurring/discover';
const STAGES = [
  ['INGESTION', 10],
  ['EVALUATION', 30],
  ['CLUSTERING', 60],
  ['PROFILING', 85],
] as const;
// A job ends after its stages plus one poll at the client's 1.5 s interval (about 7.5 s), past expect's default.
const JOB = { timeout: 15_000 };

interface DiscoveryScript {
  /** 'built': clusters exist; 'empty': built, but no cluster of the minimum size; default: never built. */
  state?: 'built' | 'empty';
  /** Analyzed games not yet in the clusters (PROVISIONAL, #887 AC1). */
  newGames?: number;
  /** How each successive job ends; a job past the end of the list completes. */
  outcomes?: Array<'COMPLETED' | 'FAILED' | 'RUNNING'>;
  /** Answer the first discover request with 409 DISCOVERY_JOB_CONFLICT. */
  conflict?: boolean;
}

interface ScriptedJob {
  id: string;
  polls: number;
  outcome: string;
  cancelled: boolean;
  rebuild: boolean;
}

/**
 * Stateful discovery backend layered over setupJourneyApiMocks (later routes take precedence): one job builds
 * both types; no clusters until it completes; each job reports four progress stages; only one job runs per
 * account (a second start gets 409, as from the backend); rebuilt clusters get new ids.
 */
async function scriptDiscovery(page: Page, script: DiscoveryScript, mocks: MockOptions = libraryMocks()) {
  await setupJourneyApiMocks(page, mocks);
  let built = script.state !== undefined;
  let empty = script.state === 'empty';
  let rebuilt = false;
  let newGames = script.newGames ?? 0;
  const discoverBodies: Array<Record<string, unknown>> = [];
  let job: ScriptedJob | null = null;
  const base = { accountId: DEFAULT_MOCK_ACCOUNT.id, warningMessage: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
  const isRunning = (j: ScriptedJob | null): boolean =>
    j !== null && !j.cancelled && (j.outcome === 'RUNNING' || j.polls <= STAGES.length);
  const complete = (j: ScriptedJob) => {
    built = true;
    empty = false;
    newGames = 0;
    if (j.rebuild) rebuilt = true;
  };
  const jobBody = (j: ScriptedJob) => {
    const status = j.cancelled ? 'CANCELLED' : isRunning(j) ? 'PROCESSING' : j.outcome;
    const [stage, percent] = STAGES[Math.min(Math.max(j.polls - 1, 0), STAGES.length - 1)];
    return {
      ...base,
      jobId: j.id,
      status,
      stage: j.cancelled ? 'CANCELLED' : status === 'COMPLETED' ? 'COMPLETE' : status === 'FAILED' ? 'FAILED' : stage,
      progressPercent: status === 'COMPLETED' ? 100 : percent,
      errorMessage: status === 'FAILED' ? 'Clustering generation failed: STRUCTURAL: out of memory' : null,
    };
  };

  await page.route(LIST_ROUTE, async (route) => {
    const clusters = built && !empty ? RANKED : [];
    await route.fulfill({ json: clusters.map((c) => (rebuilt ? { ...c, clusterId: `${String(c.clusterId)}-rebuilt` } : c)) });
  });
  // PROVISIONAL (#887 AC1, AC10): built even when no cluster met the minimum size.
  await page.route(FRESHNESS_ROUTE, async (route) => {
    await route.fulfill({ json: { built, completedAt: built ? '2026-11-30T12:00:00Z' : null, newAnalyzedGames: built ? newGames : 0 } });
  });
  await page.route(DISCOVER_ROUTE, async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    discoverBodies.push(body);
    if ((script.conflict && discoverBodies.length === 1) || isRunning(job)) {
      await route.fulfill({ status: 409, json: { error: 'DISCOVERY_JOB_CONFLICT', message: 'An active discovery job is already in progress' } });
      return;
    }
    const outcome = script.outcomes?.[discoverBodies.length - 1] ?? 'COMPLETED';
    job = { id: `job-${discoverBodies.length}`, polls: 0, outcome, cancelled: false, rebuild: built };
    await route.fulfill({ status: 202, json: { ...base, jobId: job.id, status: 'QUEUED', stage: 'INITIALIZING', progressPercent: 0, errorMessage: null } });
  });
  await page.route(JOB_ROUTE, async (route) => {
    const url = route.request().url();
    // PROVISIONAL (#887 AC9): the account's running build, so a returning or reloaded page can show its progress.
    if (ACTIVE_JOB_ROUTE.test(url)) {
      if (!job || !isRunning(job)) return route.fulfill({ status: 204, body: '' });
      return route.fulfill({ json: jobBody(job) });
    }
    if (!job) return route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
    if (url.endsWith('/cancel')) job.cancelled = true;
    job.polls += 1;
    if (!isRunning(job) && !job.cancelled && job.outcome === 'COMPLETED') complete(job);
    await route.fulfill({ json: jobBody(job) });
  });

  return {
    discoverBodies,
    isBuilt: () => built,
    /** Finishes the running job as if the backend completed it while the page was not watching. */
    finishJob: () => {
      if (!job) return;
      job.outcome = 'COMPLETED';
      job.polls = STAGES.length + 1;
      complete(job);
    },
  };
}

async function startBuild(page: Page) {
  await openLibrary(page);
  await buildButton(page).click();
  await expect(progressBanner(page)).toBeVisible();
}

test.describe('Journey J01: building and rebuilding', () => {
  test('step 2: with nothing built, the library offers Build clusters and builds nothing until it is pressed', async ({ page }) => {
    const backend = await scriptDiscovery(page, {});
    await openLibrary(page);
    await expect(buildButton(page)).toBeVisible();
    // F35: no separate "Find Recurring Weaknesses" button or options modal.
    await expect(page.getByRole('button', { name: /Find Recurring Weaknesses|Run Discovery Now/i })).toHaveCount(0);
    expect(backend.discoverBodies).toHaveLength(0);
  });

  test('step 2: Build clusters builds both types in one job with progress, then shows the ranked list', async ({ page }) => {
    const backend = await scriptDiscovery(page, {});
    await startBuild(page);
    await expect(page.getByText(/\(Stage: (INGESTION|EVALUATION|CLUSTERING|PROFILING)\)/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Cancel Discovery/i })).toBeVisible();
    await expect(weaknessCards(page)).toHaveCount(2, JOB);
    await expect(progressBanner(page)).toHaveCount(0);
    expect(backend.discoverBodies).toHaveLength(1);
    // One job for both types: no cluster type in the request.
    expect(backend.discoverBodies[0].clusterType ?? null).toBeNull();
  });

  test('step 2: while a build runs, Build clusters and Rebuild clusters are disabled and no second job starts', async ({ page }) => {
    const backend = await scriptDiscovery(page, { outcomes: ['RUNNING'] });
    await startBuild(page);
    // F38: today "Run Discovery Now" stays enabled under the banner and every press sends another start request.
    for (const button of await page.getByRole('button', { name: /Run Discovery Now|Build clusters|Rebuild clusters/i }).all()) {
      await expect(button).toBeDisabled();
    }
    expect(backend.discoverBodies).toHaveLength(1);
  });

  test('step 2: Cancel Discovery leaves the clusters unbuilt, and Build clusters starts again', async ({ page }) => {
    const backend = await scriptDiscovery(page, { outcomes: ['RUNNING'] });
    await startBuild(page);
    await page.getByRole('button', { name: /Cancel Discovery/i }).click();
    await expect(progressBanner(page)).toHaveCount(0);
    await expect(page.getByText("Clusters haven't been built yet.")).toBeVisible();
    await buildButton(page).click();
    await expect(weaknessCards(page)).toHaveCount(2, JOB);
    expect(backend.discoverBodies).toHaveLength(2);
  });

  test('step 2: a failed build shows "Discovery Failed"; Retry Discovery builds again and shows the list', async ({ page }) => {
    const backend = await scriptDiscovery(page, { outcomes: ['FAILED', 'COMPLETED'] });
    await startBuild(page);
    const failure = page.locator('[role="alert"]').filter({ hasText: 'Discovery Failed' });
    await expect(failure).toBeVisible(JOB);
    await expect(failure.getByText('Clustering generation failed: STRUCTURAL: out of memory')).toBeVisible();
    await failure.getByRole('button', { name: /Retry Discovery/i }).click();
    await expect(weaknessCards(page)).toHaveCount(2, JOB);
    expect(backend.discoverBodies).toHaveLength(2);
  });

  test('step 2: a dismissed failed build leaves the clusters unbuilt with Build clusters', async ({ page }) => {
    await scriptDiscovery(page, { outcomes: ['FAILED'] });
    await startBuild(page);
    const failure = page.locator('[role="alert"]').filter({ hasText: 'Discovery Failed' });
    await expect(failure).toBeVisible(JOB);
    await failure.getByRole('button', { name: /Dismiss banner/i }).click();
    await expect(page.getByText("Clusters haven't been built yet.")).toBeVisible();
    await expect(buildButton(page)).toBeEnabled();
  });

  test('step 2: a build already running for the account is reported, not swallowed', async ({ page }) => {
    await scriptDiscovery(page, { conflict: true });
    await openLibrary(page);
    await buildButton(page).click();
    await expect(page.locator('[role="alert"]').filter({ hasText: /already running for this account/i })).toBeVisible();
  });

  test('step 2: a build that finds no recurring pattern says so and is not built again', async ({ page }) => {
    const backend = await scriptDiscovery(page, { state: 'empty' });
    await openLibrary(page);
    // F39: today an empty list looks like "never built".
    await expect(page.getByText('No recurring patterns found in your games yet.')).toBeVisible();
    await page.getByRole('button', { name: /My Games/i }).first().click();
    await page.getByRole('button', { name: 'Weakness Library' }).first().click();
    await expect(page.getByText('No recurring patterns found in your games yet.')).toBeVisible();
    await expect(progressBanner(page)).toHaveCount(0);
    expect(backend.discoverBodies).toHaveLength(0);
  });

  test('step 7: new analyzed games offer "Rebuild clusters", which rebuilds both types while the list stays usable', async ({ page }) => {
    const backend = await scriptDiscovery(page, { state: 'built', newGames: 3 });
    await openLibrary(page);
    await expect(weaknessCards(page)).toHaveCount(2);
    await expect(page.getByText('3 new games since these clusters were built.')).toBeVisible();
    await page.getByRole('button', { name: /Rebuild clusters/i }).click();

    await expect(progressBanner(page)).toBeVisible();
    await expect(weaknessCards(page)).toHaveCount(2);
    await expect(progressBanner(page)).toHaveCount(0, JOB);
    expect(backend.discoverBodies).toHaveLength(1);
    expect(backend.discoverBodies[0].clusterType ?? null).toBeNull();
    // PROVISIONAL (#887 AC3): the option that rebuilds clusters that already exist.
    expect(backend.discoverBodies[0].rebuild).toBe(true);
    await expect(page.getByRole('button', { name: /Rebuild clusters/i })).toHaveCount(0);
  });

  test('step 7: clusters that include every analyzed game show no rebuild notice', async ({ page }) => {
    await scriptDiscovery(page, { state: 'built', newGames: 0 });
    await openLibrary(page);
    await expect(weaknessCards(page)).toHaveCount(2);
    await expect(page.getByRole('button', { name: /Rebuild clusters/i })).toHaveCount(0);
  });

  test('step 7: cancelling a rebuild keeps the current clusters', async ({ page }) => {
    const backend = await scriptDiscovery(page, { state: 'built', newGames: 2, outcomes: ['RUNNING'] });
    await openLibrary(page);
    await page.getByRole('button', { name: /Rebuild clusters/i }).click();
    await expect(progressBanner(page)).toBeVisible();
    await page.getByRole('button', { name: /Cancel Discovery/i }).click();
    await expect(progressBanner(page)).toHaveCount(0);
    await expect(weaknessCards(page)).toHaveCount(2);
    await expect(page.getByText('2 new games since these clusters were built.')).toBeVisible();
    expect(backend.isBuilt()).toBe(true);
  });

  test('step 7: Back to Weakness Library after a rebuild replaced the practised weakness lands on the rebuilt list with a note', async ({ page }) => {
    const backend = await scriptDiscovery(page, { state: 'built', newGames: 3, outcomes: ['RUNNING'] });
    await openLibrary(page);
    await page.getByRole('button', { name: /Rebuild clusters/i }).click();
    await expect(progressBanner(page)).toBeVisible();

    await structuralCard(page).getByRole('button', { name: /^Practice$/ }).click();
    await expect(page).toHaveURL(/#puzzles/);
    backend.finishJob();
    await page.getByRole('button', { name: /^Back to / }).first().click();
    await expect(page).toHaveURL(/#weaknesses/);
    await expect(page.getByText('These clusters were rebuilt while you were practising.')).toBeVisible();
    await expect(weaknessCards(page)).toHaveCount(2);
  });

  test('step 8: returning from another tab shows the stored list and starts no job', async ({ page }) => {
    const backend = await scriptDiscovery(page, { state: 'built' });
    await openLibrary(page);
    await expect(weaknessCards(page)).toHaveCount(2);
    await page.getByRole('button', { name: /My Games/i }).first().click();
    await expect(page).toHaveURL(/#game-analysis/);
    await page.getByRole('button', { name: 'Weakness Library' }).first().click();
    await expect(weaknessCards(page)).toHaveCount(2);
    expect(backend.discoverBodies).toHaveLength(0);
  });

  test('step 8: leaving the tab during a build keeps its progress bar when you return', async ({ page }) => {
    const backend = await scriptDiscovery(page, { outcomes: ['RUNNING'] });
    await startBuild(page);
    await page.getByRole('button', { name: /My Games/i }).first().click();
    await expect(page).toHaveURL(/#game-analysis/);
    await page.getByRole('button', { name: 'Weakness Library' }).first().click();
    // F40: today the bar is gone and the next start gets 409.
    await expect(progressBanner(page)).toBeVisible();
    await expect(buildButton(page)).toBeDisabled();
    expect(backend.discoverBodies).toHaveLength(1);
  });

  test('step 8: reloading the page during a build shows its progress bar again', async ({ page }) => {
    const backend = await scriptDiscovery(page, { outcomes: ['RUNNING'] });
    await startBuild(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(progressBanner(page)).toBeVisible();
    expect(backend.discoverBodies).toHaveLength(1);
  });
});

test.describe('Journey J01: no account and guests', () => {
  test('without an account or username, the library asks to connect an account and builds nothing', async ({ page }) => {
    const backend = await scriptDiscovery(page, {}, { authenticated: false });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Sign in to see your positions.').filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' }).last()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to Import' })).toBeVisible();
    await expect(buildButton(page)).toHaveCount(0);
    expect(backend.discoverBodies).toHaveLength(0);
  });

  test('a guest who imported games builds and sees clusters by username', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('chessecho_username', 'guestplayer'));
    const backend = await scriptDiscovery(page, {}, libraryMocks({ authenticated: false }));
    await startBuild(page);
    await expect(weaknessCards(page)).toHaveCount(2, JOB);
    expect(backend.discoverBodies[0].username).toBe('guestplayer');
    expect(backend.discoverBodies[0].accountId ?? null).toBeNull();
  });
});

test.describe('Journey J01: preparation, guests and accounts (#917 AC13)', () => {
  for (const state of ['PARTLY_FAILED', 'NOT_STARTED']) {
    test(`preparation ${state} leaves "Build clusters" enabled`, async ({ page }) => {
      await scriptDiscovery(page, {});
      await page.route('**/api/similarity/preparation*', (route) => route.fulfill({ json: { state, preparedPositions: 0, totalPositions: 300 } }));
      const read = page.waitForResponse(/\/api\/similarity\/preparation/);
      await openLibrary(page);
      await read;
      await expect(buildButton(page)).toBeEnabled();
      // PO-DEC-15, PO-DEC-33: a partly failed preparation has its own notice (#956).
      await expect(page.getByText("Some positions couldn't be prepared for similar-position search.")).toHaveCount(state === 'PARTLY_FAILED' ? 1 : 0);
    });
  }

  test("a guest's running build shows its progress after a reload", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('chessecho_username', 'guestplayer'));
    const backend = await scriptDiscovery(page, { outcomes: ['RUNNING'] }, libraryMocks({ authenticated: false }));
    await startBuild(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(progressBanner(page)).toBeVisible();
    await expect(buildButton(page)).toBeDisabled();
    expect(backend.discoverBodies).toHaveLength(1);
  });

  test('a signed-in user with no connected account is pointed to Import', async ({ page }) => {
    const backend = await scriptDiscovery(page, {}, libraryMocks({ accounts: [] }));
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Connect your Chess.com account on the Import page to see your positions.').filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to Import' })).toBeVisible();
    await expect(buildButton(page)).toHaveCount(0);
    expect(backend.discoverBodies).toHaveLength(0);
  });
});

test.describe('Journey J01: Find similar positions from a variation (#918 AC9)', () => {
  test('searches that position, "Back to Weakness Library" reopens the dialog, and browser Back closes it', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();
    const search = page.waitForRequest((r) => /\/api\/positions\/similar\?/.test(r.url()));
    await page.getByRole('dialog').locator(`[data-variation-id="${VARIATION_B.positionId}"]`).getByRole('button', { name: 'Find similar positions' }).click();
    expect(new URL((await search).url()).searchParams.get('fen')).toBe(VARIATION_B.fen);
    await expect(page).toHaveURL(/#similar-positions/);

    await page.getByRole('button', { name: 'Back to Weakness Library' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: /Practice position/i })).toHaveCount(3);
    await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#weaknesses/);
  });
});

// Runs on the mocked API by default and on the real backend with JOURNEY_BACKEND=real (issue #911).
test.describe('J01 happy path @real', () => {
  test('the weaknesses shown are the backend\'s clusters, both types populated', async ({ page }) => {
    // Setup is strict: on the real backend it must produce clusters of both types.
    // As on a new database: no clusters until the page asks for a build.
    let built = false;
    page.on('request', (request) => {
      if (request.url().endsWith('/api/weaknesses/recurring/discover')) built = true;
    });
    await prepare(page, 'prepared', libraryMocks({ recurringWeaknessResolver: () => (built ? RANKED : []) }));
    await walkLibrary(page);
    if (REAL) await expectDeterministicBuilds(page);
  });
});

// Added by the delivery audit (G12): an agreed state that had no test.
test.describe('Library: agreed states without a test (G12)', () => {
  test('browser Back closes the variations dialog and stays on the Library', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks());
    await openLibrary(page);
    await structuralCard(page).getByRole('button', { name: /See variations/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#weaknesses/);
  });
});

// Decisions from the whole-app review (PO-DEC-14, PO-DEC-15).
test.describe('Library: unanalysed occurrences and preparation (F178, F179)', () => {
  const partlyAnalysed = {
    ...STRUCTURAL_CLUSTER,
    totalOccurrences: 12,
    evaluatedOccurrences: 3,
    unevaluatedOccurrences: 9,
    // PROVISIONAL (#903 AC4): shares over the evaluated occurrences only.
    evalLossPercentages: { NO_CONCERN: 33.3, INACCURACY: 0, MISTAKE: 0, BLUNDER: 66.7 },
  };

  test('a card says how many occurrences are not analysed yet, and its shares are over the analysed ones', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks({ recurringWeaknesses: [partlyAnalysed], recurringWeaknessResolver: () => [partlyAnalysed] }));
    await openLibrary(page);
    const card = structuralCard(page);
    await expect(card).toContainText('9 of 12 not analysed yet');
    await expect(card).toContainText('Blunder 67%');
  });

  test('a card with nothing analysed shows only that line, never a 0% bar', async ({ page }) => {
    const none = { ...partlyAnalysed, evaluatedOccurrences: 0, unevaluatedOccurrences: 12, evalLossPercentages: {} };
    await setupJourneyApiMocks(page, libraryMocks({ recurringWeaknesses: [none], recurringWeaknessResolver: () => [none] }));
    await openLibrary(page);
    const card = structuralCard(page);
    await expect(card).toContainText('12 of 12 not analysed yet');
    await expect(card.getByTestId('loss-share-bar')).toHaveCount(0);
    await expect(card.getByText(/Played well \d+%/)).toHaveCount(0);
  });

  test('"Build clusters" is disabled while the games are being prepared, and enabled when they are ready', async ({ page }) => {
    await setupJourneyApiMocks(page, libraryMocks({ recurringWeaknesses: [], recurringWeaknessResolver: () => [] }));
    // PROVISIONAL (#908): the preparation read of the Similar Positions journey, shared by the Library.
    let state: Record<string, unknown> = { state: 'RUNNING', preparedPositions: 120, totalPositions: 300 };
    await page.route('**/api/similarity/preparation*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) })
    );
    await openLibrary(page);
    await expect(page.getByText('Getting your games ready for similar-position search: 120 of 300 positions.')).toBeVisible();
    await expect(buildButton(page)).toBeDisabled();
    state = { state: 'READY', preparedPositions: 300, totalPositions: 300 };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(buildButton(page)).toBeEnabled();
  });
});

