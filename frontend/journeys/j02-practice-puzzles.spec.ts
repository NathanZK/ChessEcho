import { test, expect, type Page } from '@playwright/test';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_PUZZLE,
  DEFAULT_MOCK_ACCOUNT,
  BLACK_TO_MOVE_MOCK_PUZZLE,
  DYNAMIC_EVAL_MOCK_PUZZLE,
  WEAKNESS_BACKED_MOCK_PUZZLE,
  type MockOptions,
} from './fixtures/mockApi';
import { playSanMove, playSquareMove } from './support/practiceDom';
import { prepare } from './support/journeyEnv';
import { walkPractice } from './happy/walks';

/*
 * Journey J02: Practice Puzzles (docs/testing/journey-registry.md, flowchart 2.2).
 *
 * The first describe checks the shared practice board as reached from Practice Puzzles (today's behavior). The
 * "weakness queue" describes encode the design the product owner agreed in the #851 walkthrough and are
 * EXPECTED TO FAIL until it lands (findings F42–F44): puzzles come from Structural and Dynamic clusters ranked by
 * cost, labelled with their weakness and criticality, with weakness tags, filters on the practice page, Prev /
 * Next Weakness, and no catalog. A failure there means "not built yet", not a broken test.
 *
 * Tests marked test.fail() fail on purpose; each says what is not built yet. Playwright counts them as passing
 * while they fail and reports them as failures once they pass, which is the signal to remove the marker.
 *
 * Fields and parameters marked PROVISIONAL are the cluster-puzzle contract #888 is expected to
 * add to `GET /api/puzzles` (weakness group, rank, criticality, tags, and filters). Align them with its DTOs
 * once it defines them.
 *
 * Not encoded: "Time's up" counting as a miss (see flowchart 2.3); it needs the Countdown driven by a mocked clock.
 */

test.describe('Journey J02: the shared practice board from Practice Puzzles', () => {
  test('direct practice, hint lifecycle, solve, and challenge mode candidate submission', async ({ page }) => {
    // 1. Setup mocked API boundary with authenticated account and puzzle catalog
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [DEFAULT_MOCK_PUZZLE],
    });

    // 2. Load application on Practice Puzzles tab
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

    // 3. Verify interactive puzzle shell header and attempt counts
    await expect(page.getByText('Puzzle 1 of 1')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Ruy Lopez / Italian Game' })).toBeVisible();
    await expect(page.getByText('Solved: 0')).toBeVisible();

    // 4. Test Hint lifecycle before solving: click Hint button
    const hintButton = page.getByRole('button', { name: /Hint/i });
    await expect(hintButton).toBeEnabled();
    await hintButton.click();

    // Verify hint square is highlighted on the board (d2 square for target move d4)
    const d2Square = page.locator('[data-square="d2"]');
    await expect(d2Square).toBeVisible();

    // 5. Execute target move: d4 (d2 -> d4) to solve puzzle
    const d4Square = page.locator('[data-square="d4"]');
    await d2Square.click();
    await d4Square.click();

    // 6. Verify feedback panel indicates solved status and incremented attempt counter
    await expect(page.getByText('Solved: 1')).toBeVisible();
    const continueButton = page.getByRole('button', { name: /Continue Exploration →/i });
    await expect(continueButton).toBeVisible();

    // 7. Enter Line Exploration
    await continueButton.click();

    // 8. Challenge Mode is reachable from Line Exploration (F15: the test used to pass when it never appeared).
    //    Its candidate input and Finish are covered in j03 step 8.
    const challengeModeButton = page.getByRole('button', { name: /Challenge Mode/i });
    await expect(challengeModeButton).toBeVisible();
    await challengeModeButton.click();
    await expect(page.getByText(/Challenge Mode — find a strong candidate move/i)).toBeVisible();

    // 9. Exit exploration back to the solved puzzle.
    await page.getByTitle(/Exit Exploration/i).click();
    await expect(page.getByText('Solved: 1')).toBeVisible();
  });

  /**
   * Ported from the retired model-based practice suite (Path 1). Truthfulness of
   * the answer (INV-03) and mistake rejection are application behavior, not model
   * behavior, so they are asserted here directly.
   */
  test('hides the solution before solving and rejects a mistake with a clean reset', async ({
    page,
  }) => {
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [DEFAULT_MOCK_PUZZLE],
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

    const boardArea = page.locator('[data-testid="practice-board-area"]');
    await expect(boardArea).toBeVisible();

    // INV-03: target move and exploration controls stay hidden before solving.
    await expect(page.getByRole('button', { name: /Continue Exploration →/i })).not.toBeVisible();
    await expect(page.getByText('d4 is the recommended move')).not.toBeVisible();

    await playSquareMove(page, 'a2', 'a3');

    await expect(page.getByRole('heading', { name: /Not the Recommended Move/i })).toBeVisible();
    await expect(page.getByText(/Failed:\s*1\b/i)).toBeVisible();

    await page.locator('button[title="Reset Position"]').first().click();
    await expect(boardArea).toHaveAttribute('data-board-fen', DEFAULT_MOCK_PUZZLE.fen);
    await expect(page.getByText(/Failed:\s*1\b/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Start Practice/i })).not.toBeVisible();
  });

  /**
   * Ported from the retired model-based practice suite (Path 3): navigating away
   * while a move evaluation is still in flight must not corrupt the next view.
   */
  test('stays on discovery when navigating away during an in-flight evaluation', async ({
    page,
  }) => {
    let releaseEvaluation: () => void = () => {};
    const evaluationGate = new Promise<void>((resolve) => {
      releaseEvaluation = resolve;
    });
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [DYNAMIC_EVAL_MOCK_PUZZLE],
    });
    await page.route('**/api/puzzles/evaluate-move*', async (route) => {
      await evaluationGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'CORRECT', evalLoss: 0.0 }),
      });
    });

    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    // Direct entry has no return context, so no circular back button.
    await expect(page.getByRole('button', { name: /Back to/i })).toHaveCount(0);

    await playSanMove(page, DYNAMIC_EVAL_MOCK_PUZZLE.fen, 'd4');

    await page.getByRole('button', { name: /Browse Puzzles/i }).click();
    await expect(page.getByRole('button', { name: /Start Practice/i })).toBeVisible();

    releaseEvaluation();
    await page.waitForTimeout(150);

    await expect(page.getByRole('button', { name: /Start Practice/i })).toBeVisible();
    await expect(page.locator('[data-testid="practice-board-area"]')).not.toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  /**
   * Ported from the retired model-based practice suite (Path 5): a server error
   * surfaces an actionable retry and a successful retry advances the puzzle.
   */
  test('shows the evaluation error banner and recovers through retry after HTTP 500', async ({
    page,
  }) => {
    const mockHandle = await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [DYNAMIC_EVAL_MOCK_PUZZLE],
      evaluateMoveFault: { fault: 'server_error_500' },
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();

    await playSanMove(page, DYNAMIC_EVAL_MOCK_PUZZLE.fen, 'd4');

    await expect(page.getByText('Move Evaluation Failed')).toBeVisible();
    await expect(page.getByRole('button', { name: /Retry evaluation/i })).toBeVisible();

    mockHandle.setEvaluateMoveFault(undefined);
    await page.getByRole('button', { name: /Retry evaluation/i }).click();

    await expect(page.getByRole('button', { name: /Continue Exploration →/i })).toBeVisible();
    await expect(page.getByText(/Solved:\s*1\b/i)).toBeVisible();
    await expect(page.getByText('Move Evaluation Failed')).not.toBeVisible();
  });

  /**
   * Ported from the retired model-based practice suite (Path 6): a malformed
   * evaluation payload is reported and the user can leave for discovery cleanly.
   */
  test('a position with no comparable score says so and the attempt is not scored', async ({ page }) => {
    test.fail(true, 'Not built: the forced-mate notice and an unscored attempt (PO-DEC-05, F170)');
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], puzzles: [DYNAMIC_EVAL_MOCK_PUZZLE] });
    // The engine has no score for the move (an inconclusive mate defence): the loss is 0 and the move acceptable.
    await page.route('**/api/puzzles/evaluate-move*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ fen: DYNAMIC_EVAL_MOCK_PUZZLE.fen, move: 'd4', bestMove: 'd4', bestEvalCp: 9990, evalCp: null, evalLoss: 0, maxEvalLoss: 0.8, threshold: 0.8, acceptable: true }),
      })
    );
    const recorded: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/api\/puzzles\/(attempt|events)/.test(request.url())) recorded.push(request.url());
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();

    await playSanMove(page, DYNAMIC_EVAL_MOCK_PUZZLE.fen, 'd4');

    await expect(page.getByText("The engine can't compare moves here. A forced mate is on the board.")).toBeVisible();
    await expect(page.getByText('Puzzle Solved')).toHaveCount(0);
    expect(recorded, 'attempts recorded').toEqual([]);
  });

  test('reports a malformed evaluation payload and returns to discovery', async ({ page }) => {
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [DYNAMIC_EVAL_MOCK_PUZZLE],
      evaluateMoveFault: { fault: 'malformed_json' },
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();

    await playSanMove(page, DYNAMIC_EVAL_MOCK_PUZZLE.fen, 'd4');
    await expect(page.getByText('Move Evaluation Failed')).toBeVisible();

    await page.getByRole('button', { name: /Browse Puzzles/i }).click();
    await expect(page.getByRole('button', { name: /Start Practice/i })).toBeVisible();
    await expect(page.locator('[data-testid="practice-board-area"]')).not.toBeVisible();
  });

  /**
   * Ported from the retired model-based practice suite (Path 7): the board is
   * oriented for the side to move in a black-to-move corpus position.
   */
  test('orients the board for a black-to-move puzzle', async ({ page }) => {
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [BLACK_TO_MOVE_MOCK_PUZZLE],
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

    const d2 = page.locator('[data-square="d2"]');
    const d7 = page.locator('[data-square="d7"]');
    await expect(d7).toBeVisible({ timeout: 10_000 });

    const d2Box = await d2.boundingBox();
    const d7Box = await d7.boundingBox();
    expect(d2Box).not.toBeNull();
    expect(d7Box).not.toBeNull();
    expect(d7Box!.y).toBeGreaterThan(d2Box!.y);
  });

  /**
   * Ported from the retired model-based practice suite (Path 4): board flip,
   * hint highlighting, timer mode cycling, blindfold entry/exit, and exploration
   * history navigation remain available alongside solving.
   */
  test('supports flip, hint, timer modes, blindfold, and history navigation', async ({ page }) => {
    test.fail(true, 'Not built: paired Previous / Next Move in vs ChessProbe (F17)');
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [WEAKNESS_BACKED_MOCK_PUZZLE],
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

    const d2 = page.locator('[data-square="d2"]');
    const d7 = page.locator('[data-square="d7"]');
    await expect(d2).toBeVisible();

    // Flip the board: rank 2 moves below rank 7.
    const beforeFlip = (await d2.boundingBox())!;
    const beforeFlipD7 = (await d7.boundingBox())!;
    await page.locator('button[title*="Flip"]').first().click();
    expect(beforeFlip.y).toBeGreaterThan(beforeFlipD7.y);
    await expect
      .poll(async () => {
        const flippedD2 = await d2.boundingBox();
        const flippedD7 = await d7.boundingBox();
        return flippedD2 && flippedD7 ? flippedD7.y > flippedD2.y : false;
      })
      .toBe(true);
    await page.locator('button[title*="Flip"]').first().click();

    // Hint highlights the origin square of the target move.
    await page.getByRole('button', { name: /Hint/i }).first().click();
    const hasHintHighlight = await d2.evaluate((node) => {
      const isAmber = (element: Element) =>
        (element as HTMLElement).style?.backgroundColor?.includes('245, 158, 11') ?? false;
      return isAmber(node) || Array.from(node.querySelectorAll('*')).some(isAmber);
    });
    expect(hasHintHighlight).toBe(true);

    // Timer mode cycles: stopwatch -> countdown -> off. The settings control and
    // the timer modes are part of the journey, so their absence must fail the test.
    const settingsButton = page.getByRole('button', { name: /Puzzle Settings/i }).first();
    await expect(settingsButton).toBeVisible();
    if ((await settingsButton.getAttribute('aria-expanded')) !== 'true') {
      await settingsButton.click();
    }
    await expect(settingsButton).toHaveAttribute('aria-expanded', 'true');
    const stopwatch = page.getByRole('button', { name: /^Stopwatch$/i }).first();
    await expect(stopwatch).toBeVisible();
    await stopwatch.click();
    await page.getByRole('button', { name: /^Countdown$/i }).first().click();
    await page.getByRole('button', { name: /^Off$/i }).first().click();

    // Solve, then run one blindfold round and exit back to feedback.
    await playSanMove(page, WEAKNESS_BACKED_MOCK_PUZZLE.fen, 'd4');
    await expect(page.getByRole('button', { name: /Continue Exploration →/i })).toBeVisible();

    await page.getByRole('button', { name: /Train Blindfold/i }).first().click();
    await expect(page.locator('[data-testid="blindfold-board"]')).toBeVisible();
    await page.locator('button[aria-label="Reveal board"]').last().click({ force: true });
    await expect(page.locator('button[aria-label="Hide board"]').last()).toBeVisible();
    await page.getByRole('button', { name: /^Exit$/i }).last().click({ force: true });
    await expect(page.getByRole('button', { name: /Continue Exploration →/i })).toBeVisible();

    // Enter exploration and walk the history backwards and forwards.
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    const boardArea = page.locator('[data-testid="practice-board-area"]');
    const solvedFen = await boardArea.getAttribute('data-board-fen');
    const previousMove = page.locator('button[title*="Previous Move"]').first();
    await expect(previousMove).toBeEnabled();
    await previousMove.click();
    await expect(boardArea).toHaveAttribute('data-board-fen', WEAKNESS_BACKED_MOCK_PUZZLE.fen);
    const nextMove = page.locator('button[title*="Next Move"]').first();
    await expect(nextMove).toBeEnabled();
    await nextMove.click();
    await expect(boardArea).toHaveAttribute('data-board-fen', solvedFen!);

    await page.getByTitle(/Exit Exploration/i).first().click();
    await expect(page.getByRole('button', { name: /Browse Puzzles/i })).toBeVisible();
    await page.getByRole('button', { name: /Browse Puzzles/i }).click();
    await expect(page.getByRole('button', { name: /Start Practice/i })).toBeVisible();
  });

  test('moving to the next puzzle with the same starting position remounts the board for the new puzzle', async ({ page }) => {
    const PUZZLE_A = { ...DEFAULT_MOCK_PUZZLE, puzzleId: 'puzzle-same-fen-a', targetMove: 'd4' };
    const PUZZLE_B = { ...DEFAULT_MOCK_PUZZLE, puzzleId: 'puzzle-same-fen-b', targetMove: 'Bc4', acceptableMoves: [] };
    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [PUZZLE_A, PUZZLE_B],
    });
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

    const boardArea = page.locator('[data-testid="practice-board-area"]');
    await expect(boardArea).toHaveAttribute('data-puzzle-id', PUZZLE_A.puzzleId);
    await expect(boardArea).toHaveAttribute('data-target-move', 'd4');

    await page.getByRole('button', { name: /Next Puzzle/i }).first().click();
    await expect(boardArea).toHaveAttribute('data-puzzle-id', PUZZLE_B.puzzleId);
    await expect(boardArea).toHaveAttribute('data-target-move', 'Bc4');
    await expect(boardArea).toHaveAttribute('data-board-fen', DEFAULT_MOCK_PUZZLE.fen);

    await playSquareMove(page, 'f1', 'c4');
    await expect(boardArea).toHaveAttribute('data-feedback-status', 'CORRECT');
  });
});

// --- Weakness queue (agreed, not built yet) ---

// PROVISIONAL: each puzzle names the cluster it belongs to, its rank within its type, the cluster's criticality
// (EvaluationLossPolicy band of its typical loss), and its weakness tags.
const DYNAMIC_PUZZLE = {
  ...WEAKNESS_BACKED_MOCK_PUZZLE,
  puzzleId: 'puzzle-dyn-1',
  weakness: { clusterId: 'cluster-uuid-2', clusterType: 'DYNAMIC', rank: 1, criticality: 'BLUNDER' },
  tags: ['LOSS', 'DECISION_TIME'],
};
const DYNAMIC_PUZZLE_2 = {
  ...BLACK_TO_MOVE_MOCK_PUZZLE,
  puzzleId: 'puzzle-dyn-2',
  weakness: { clusterId: 'cluster-uuid-2', clusterType: 'DYNAMIC', rank: 1, criticality: 'BLUNDER' },
  tags: ['DECISION_TIME'],
};
const STRUCTURAL_PUZZLE = {
  ...DEFAULT_MOCK_PUZZLE,
  puzzleId: 'puzzle-str-1',
  weakness: { clusterId: 'cluster-uuid-1', clusterType: 'STRUCTURAL', rank: 1, criticality: 'MISTAKE' },
  tags: [],
};
// Ranked by cost across types: Dynamic weakness 1 first, then Structural weakness 1.
const QUEUE = [DYNAMIC_PUZZLE, DYNAMIC_PUZZLE_2, STRUCTURAL_PUZZLE];

async function openQueue(page: Page, puzzles = QUEUE, extra: MockOptions = {}) {
  await setupJourneyApiMocks(page, { authenticated: true, accounts: [DEFAULT_MOCK_ACCOUNT], puzzles, ...extra });
  // PROVISIONAL (#887 AC1): whether clusters have been built, and when.
  await page.route(/\/api\/weaknesses\/recurring\/freshness(\?|$)/, async (route) => {
    const built = puzzles.length > 0;
    await route.fulfill({ json: { built, completedAt: built ? freshness.completedAt : null, newAnalyzedGames: 0 } });
  });
  await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
}

// Lets a test simulate a rebuild finishing (#887): a later build time.
const freshness = { completedAt: '2026-11-30T12:00:00Z' };

test.describe('Journey J02: weakness queue', () => {
  test('step 1: Practice Puzzles opens on puzzle 1 of the most important weakness, labelled with its type, rank and criticality', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    await expect(page.locator('[data-testid="practice-board-area"]')).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
    await expect(page.getByText('Puzzle 1 of 2 · Dynamic weakness 1 · Blunder')).toBeVisible();
    // No catalog: browsing weaknesses is the Weakness Library (J01).
    await expect(page.getByRole('button', { name: /Browse Puzzles/i })).toHaveCount(0);
  });

  test('step 1: no engine name or depth is shown while solving', async ({ page }) => {
    test.fail(true, 'Not built: engine label removed while solving (F42)');
    await openQueue(page);
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    // F42: today a fixed "Live Archive • Stockfish 16.1 depth 22" label shows here.
    await expect(page.getByText(/Stockfish|depth \d+/i)).toHaveCount(0);
  });

  test('step 1: each puzzle shows its weakness tags', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    await expect(page.getByText('Loss weakness')).toBeVisible();
    await expect(page.getByText('Decision timing weakness')).toBeVisible();
  });

  test('step 3: Next and Prev Weakness move between weaknesses', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    const board = page.locator('[data-testid="practice-board-area"]');
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE_2.puzzleId);
    await expect(page.getByText('Puzzle 2 of 2 · Dynamic weakness 1 · Blunder')).toBeVisible();

    await page.getByRole('button', { name: /^Next Weakness/i }).click();
    await expect(board).toHaveAttribute('data-puzzle-id', STRUCTURAL_PUZZLE.puzzleId);
    await expect(page.getByText('Puzzle 1 of 1 · Structural weakness 1 · Mistake')).toBeVisible();
    await page.getByRole('button', { name: /^Prev Weakness/i }).click();
    await expect(board).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
  });

  test('step 4: the practice page filters by type, weakness tag, speed, side and minimum mistakes, with no threshold', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();

    for (const label of ['Filter by Type', 'Filter by Weakness', 'Filter by Speed', 'Filter by Min Mistakes']) {
      await expect(page.getByLabel(label)).toBeVisible();
    }
    for (const side of ['Both Sides', 'White', 'Black']) {
      await expect(page.getByRole('button', { name: side, exact: true })).toBeVisible();
    }
    await expect(page.getByLabel('Filter by Threshold')).toHaveCount(0);

    // PROVISIONAL query parameters (#888).
    const structuralOnly = page.waitForRequest((r) => /\/api\/puzzles\?/.test(r.url()) && r.url().includes('clusterType=STRUCTURAL'));
    await page.getByLabel('Filter by Type').selectOption('STRUCTURAL');
    await structuralOnly;
    const tagged = page.waitForRequest((r) => /\/api\/puzzles\?/.test(r.url()) && r.url().includes('tag=DECISION_TIME'));
    await page.getByLabel('Filter by Weakness').selectOption('DECISION_TIME');
    await tagged;
    const rapid = page.waitForRequest((r) => /\/api\/puzzles\?/.test(r.url()) && r.url().includes('timeControl=RAPID'));
    await page.getByLabel('Filter by Speed').selectOption('RAPID');
    await rapid;
  });
});

// Two more puzzles of Structural weakness 1, for end-of-weakness, miss and reload checks.
const STRUCTURAL_PUZZLE_2 = { ...STRUCTURAL_PUZZLE, puzzleId: 'puzzle-str-2' };
const STRUCTURAL_ONLY = [STRUCTURAL_PUZZLE, STRUCTURAL_PUZZLE_2];
const board = (page: Page) => page.locator('[data-testid="practice-board-area"]');

test.describe('Journey J02: moving through the queue', () => {
  test('step 4: Next Puzzle continues into the next weakness, and the end of the queue shows a finish screen', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE_2.puzzleId);
    // The last puzzle of Dynamic weakness 1 continues to Structural weakness 1.
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', STRUCTURAL_PUZZLE.puzzleId);
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(page.getByText("You've practised every weakness.")).toBeVisible();
    await expect(page.getByRole('button', { name: /^Start again$/ })).toBeVisible();
    await page.getByRole('button', { name: /^Go to Weakness Library$/ }).click();
    await expect(page).toHaveURL(/#weaknesses/);
  });

  test('step 4: a missed puzzle comes back at the end of its weakness, before the next weakness', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
    await playSquareMove(page, 'a2', 'a3');
    await expect(page.getByRole('heading', { name: /Not the Recommended Move|Recurring Weakness Detected/i })).toBeVisible();
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE_2.puzzleId);
    // Today the queue moves on to Structural weakness 1; the missed puzzle should come back first.
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
  });

  test('step 4: your game\'s move is a miss even if you solve on Try again', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    await playSquareMove(page, 'h2', 'h4');
    await expect(page.getByRole('heading', { name: /Recurring Weakness Detected/i })).toBeVisible();
    await page.getByRole('button', { name: /^Try again$/i }).click();
    await playSquareMove(page, 'd2', 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
  });

  test('step 4: a solve after pressing Hint is a miss', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page);
    await page.getByRole('button', { name: /Hint/i }).click();
    await playSquareMove(page, 'd2', 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
  });

  test('step 4: a position in two weaknesses appears under each', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888 AC4)');
    const shared = { ...STRUCTURAL_PUZZLE, puzzleId: 'puzzle-shared', weakness: DYNAMIC_PUZZLE.weakness };
    const sharedStructural = { ...STRUCTURAL_PUZZLE, puzzleId: 'puzzle-shared' };
    await openQueue(page, [shared, sharedStructural]);
    await expect(page.getByText('Puzzle 1 of 1 · Dynamic weakness 1 · Blunder')).toBeVisible();
    await page.getByRole('button', { name: /^Next Weakness/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', 'puzzle-shared');
    await expect(page.getByText('Puzzle 1 of 1 · Structural weakness 1 · Mistake')).toBeVisible();
  });

  test('step 5: filters that match nothing offer Clear filters; filters survive a tab switch but not a reload', async ({ page }) => {
    test.fail(true, 'Not built: J02 filters on the practice page (F43; backend #888)');
    await openQueue(page);
    await page.route(/\/api\/puzzles\?/, async (route) => {
      const bullet = route.request().url().includes('timeControl=BULLET');
      await route.fulfill({ json: bullet ? [] : QUEUE });
    });
    await page.getByLabel('Filter by Speed').selectOption('BULLET');
    await expect(page.getByText('No puzzles match these filters.')).toBeVisible();

    await page.getByRole('button', { name: /My Games/i }).first().click();
    await page.getByRole('button', { name: /Practice Puzzles/i }).first().click();
    await expect(page.getByLabel('Filter by Speed')).toHaveValue('BULLET');

    await page.getByRole('button', { name: /^Clear filters$/ }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
    await page.getByLabel('Filter by Speed').selectOption('BULLET');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByLabel('Filter by Speed')).not.toHaveValue('BULLET');
  });

  test('reload returns to the puzzle you were on, unsolved', async ({ page }) => {
    // Today's behavior: the place in the list survives a reload (PO-DEC-02).
    await openQueue(page, STRUCTURAL_ONLY);
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', STRUCTURAL_PUZZLE_2.puzzleId);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(board(page)).toHaveAttribute('data-puzzle-id', STRUCTURAL_PUZZLE_2.puzzleId);
    await expect(board(page)).not.toHaveAttribute('data-feedback-status', 'CORRECT');
  });

  test('a rebuild that finishes mid-puzzle refreshes the queue when you move on', async ({ page }) => {
    test.fail(true, 'Not built: J02 queue refresh after a rebuild (backend #887)');
    await openQueue(page);
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
    freshness.completedAt = '2026-12-01T18:00:00Z';
    // The current puzzle stays until you move on.
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await expect(page.getByText('Your weaknesses were rebuilt.')).toBeVisible();
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DYNAMIC_PUZZLE.puzzleId);
    freshness.completedAt = '2026-11-30T12:00:00Z';
  });
});

test.describe('Journey J02: opened from the Weakness Library', () => {
  test('a queue opened on one weakness stays on it, and Done returns to the Weakness Library', async ({ page }) => {
    test.fail(true, 'Not built: J01 practice through a scoped J02 queue (flowchart 2.2; backend #888)');
    await openQueue(page, STRUCTURAL_ONLY);
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="weakness-cluster-card"]').first().getByRole('button', { name: /^Practice$/ }).click();
    await expect(page).toHaveURL(/#puzzles/);
    await expect(page.getByRole('button', { name: /Next Weakness|Prev Weakness/i })).toHaveCount(0);
    await page.getByRole('button', { name: /^Next Puzzle/i }).click();
    await page.getByRole('button', { name: /^Done$/ }).click();
    await expect(page).toHaveURL(/#weaknesses/);
  });
});

test.describe('Journey J02: nothing to practise', () => {
  test('with no games imported the page points to Import Games', async ({ page }) => {
    test.fail(true, 'Not built: separate "no games" and "no weaknesses" empty states (flowchart 2.2)');
    await openQueue(page, [], { games: [] });
    await expect(page.getByText('Import your games to start practising.')).toBeVisible();
    await page.getByRole('button', { name: /^Import Your Games Now$/ }).click();
    await expect(page).toHaveURL(/#import/);
  });

  test('with games but no weaknesses the page points to the Weakness Library, and offers no exact-position puzzles', async ({ page }) => {
    test.fail(true, 'Not built: J02 weakness queue from clusters (F43; backend #888)');
    await openQueue(page, []);
    await expect(page.getByText('No weaknesses to practise yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Browse Puzzles|Build/i })).toHaveCount(0);
    await page.getByRole('button', { name: /^Go to Weakness Library$/ }).click();
    await expect(page).toHaveURL(/#weaknesses/);
  });
});

// Runs on the mocked API by default and on the real backend with JOURNEY_BACKEND=real (issue #911).
test.describe('J02 happy path @real', () => {
  test('the first puzzle is the backend\'s, solving it is recorded, and a reload keeps the place', async ({ page }) => {
    await prepare(page, 'clustered', { accounts: [DEFAULT_MOCK_ACCOUNT], puzzles: [DEFAULT_MOCK_PUZZLE] });
    await walkPractice(page);
  });
});

// Added by the delivery audit (G12): an agreed state that had no test.
test.describe('Practice: agreed states without a test (G12)', () => {
  test('a reload whose puzzle has left the queue opens puzzle 1 of the most costly weakness', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('chessecho_puzzle_id', 'a-puzzle-that-is-no-longer-in-the-queue'));
    await openQueue(page, STRUCTURAL_ONLY);
    await expect(board(page)).toHaveAttribute('data-puzzle-id', STRUCTURAL_ONLY[0].puzzleId);
  });
});
