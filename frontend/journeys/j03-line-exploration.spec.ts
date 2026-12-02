import { test, expect, type Page } from '@playwright/test';
import { Chess } from 'chess.js';
import {
  setupJourneyApiMocks,
  buildContinuationResponse,
  DEFAULT_MOCK_PUZZLE,
  DEFAULT_MOCK_ACCOUNT,
  DYNAMIC_EVAL_MOCK_PUZZLE,
  type MockOptions,
} from './fixtures/mockApi';
import { playSanMove } from './support/practiceDom';

/*
 * Journey J03: line exploration and the shared practice view (docs/testing/journey-registry.md, flowchart 2.3).
 *
 * EXPECTED TO FAIL until the J03 frontend changes listed on #851 land (findings F17–F23): the moves-left
 * counter, SAN display, paired Previous / Next Move, Hint on the user's turn, the Challenge Mode inputs,
 * the toggle blindfold, and the practice panel layout. No backend change is needed: scripted responses are
 * built with `buildContinuationResponse` in the `ContinuationResponse` shape. These specs encode the behavior
 * the product owner agreed in the #851 walkthrough, not the current UI, so a failure means "not built yet".
 * Exact on-screen wording that was not agreed (counter phrasing in exploration, the Challenge prompt) is matched
 * loosely; DOM hooks such as `data-piece` and the hint highlight colour come from the current board.
 *
 * Positions follow the Scotch from the default puzzle: 3. d4 exd4 4. Nxd4 Nxd4 5. Qxd4.
 
 *
 * Tests marked test.fail() fail on purpose; each says what is not built yet. Playwright counts them as passing
 * while they fail and reports them as failures once they pass, which is the signal to remove the marker.
 */

function fenAfter(...sans: string[]): string {
  const game = new Chess(DEFAULT_MOCK_PUZZLE.fen);
  for (const san of sans) game.move(san);
  return game.fen();
}

const F0 = DEFAULT_MOCK_PUZZLE.fen; // White to move; the puzzle's start.
const F1 = fenAfter('d4');
const F2 = fenAfter('d4', 'exd4');
const F4 = fenAfter('d4', 'exd4', 'Nxd4', 'Nxd4');
const AFTER_H4 = fenAfter('h4');
const AFTER_NF6 = fenAfter('d4', 'Nf6');
const AFTER_BC4 = fenAfter('Bc4');

/** The Scotch forcing line from the puzzle start: the user's moves are d4, Nxd4 and Qxd4. */
const THREE_MOVE_SCRIPTS = {
  [F0]: buildContinuationResponse(F0, [{ san: 'd4', evalCp: 40, evalLoss: 0, forcing: ['exd4', 'Nxd4', 'Nxd4', 'Qxd4'] }]),
  [F1]: buildContinuationResponse(F1, [{ san: 'exd4', evalCp: 40, evalLoss: 0, forcing: ['Nxd4', 'Nxd4', 'Qxd4'] }]),
  [F2]: buildContinuationResponse(F2, [{ san: 'Nxd4', evalCp: 40, evalLoss: 0, forcing: ['Nxd4', 'Qxd4'] }]),
  [fenAfter('d4', 'exd4', 'Nxd4')]: buildContinuationResponse(fenAfter('d4', 'exd4', 'Nxd4'), [
    { san: 'Nxd4', evalCp: 40, evalLoss: 0, forcing: ['Qxd4'] },
  ]),
  [F4]: buildContinuationResponse(F4, [{ san: 'Qxd4', evalCp: 40, evalLoss: 0 }]),
  // A different acceptable first move starts a different line: Black's best reply Bc5 leaves one move (c3).
  [AFTER_BC4]: buildContinuationResponse(AFTER_BC4, [{ san: 'Bc5', evalCp: 30, evalLoss: 0, forcing: ['c3'] }]),
};

const board = (page: Page) => page.locator('[data-testid="practice-board-area"]');

/** A one-move puzzle followed by a quiet ChessProbe reply, with Nxd4 as White's best answer. */
function exploreMocks(overrides: MockOptions = {}): MockOptions {
  return {
    authenticated: true,
    accounts: [DEFAULT_MOCK_ACCOUNT],
    puzzles: [DEFAULT_MOCK_PUZZLE],
    extraBestMoves: ['Nxd4', 'Qxd4', 'dxe5'],
    continuationByFen: {
      [F0]: buildContinuationResponse(F0, [{ san: 'd4', evalCp: 40, evalLoss: 0 }]),
      [F1]: buildContinuationResponse(F1, [
        { san: 'exd4', evalCp: 45, evalLoss: 0 },
        { san: 'Nf6', evalCp: 20, evalLoss: 0.25, forcing: ['dxe5', 'Nxe4'] },
        { san: 'Bc5', evalCp: -10, evalLoss: 0.55, forcing: ['dxc5'] },
      ]),
      [F2]: buildContinuationResponse(F2, [{ san: 'Nxd4', evalCp: 40, evalLoss: 0 }]),
      // After the Nf6 alternative, White's best is dxe5, which forces Nxe4: one user move left.
      [AFTER_NF6]: buildContinuationResponse(AFTER_NF6, [{ san: 'dxe5', evalCp: 20, evalLoss: 0, forcing: ['Nxe4'] }]),
    },
    ...overrides,
  };
}

async function openPuzzle(page: Page, mocks: MockOptions) {
  await setupJourneyApiMocks(page, mocks);
  await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
  await expect(board(page)).toHaveAttribute('data-board-fen', F0);
}

/** Solves the default puzzle with d4 and opens exploration in the given mode. */
async function solveAndExplore(page: Page, mode: 'vs ChessProbe' | 'Play Both Sides' | 'Challenge Mode') {
  await playSanMove(page, F0, 'd4');
  await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
  await page.getByRole('button', { name: /Continue Exploration →/i }).click();
  await page.getByRole('button', { name: new RegExp(mode, 'i') }).first().click();
}

test.describe('Journey J03: line exploration and the shared practice view', () => {
  test('step 1: a one-move puzzle shows "1 move left" before the first move', async ({ page }) => {
    test.fail(true, 'Not built: moves-left counter (F23)');
    await openPuzzle(page, exploreMocks());
    await expect(page.getByText(/^1 move left$/)).toBeVisible();
    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
  });

  test('step 1: a three-move forcing puzzle counts down as the user plays every move', async ({ page }) => {
    test.fail(true, 'Not built: moves-left counter (F23)');
    await openPuzzle(page, exploreMocks({ continuationByFen: THREE_MOVE_SCRIPTS }));

    await expect(page.getByText(/^3 moves left$/)).toBeVisible();

    // The user plays each of their moves; the opponent's forced replies are played for them.
    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
    await expect(page.getByText(/^2 moves left$/)).toBeVisible();

    await playSanMove(page, F2, 'Nxd4');
    await expect(board(page)).toHaveAttribute('data-board-fen', F4);
    await expect(page.getByText(/^1 move left$/)).toBeVisible();

    await playSanMove(page, F4, 'Qxd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
  });

  test('step 1: after a different acceptable move the counter is recomputed from a fresh continuation', async ({ page }) => {
    test.fail(true, 'Not built: moves-left counter (F23)');
    await openPuzzle(page, exploreMocks({ continuationByFen: THREE_MOVE_SCRIPTS, extraBestMoves: ['Bc4', 'c3'] }));
    await expect(page.getByText(/^3 moves left$/)).toBeVisible();

    const refetch = page.waitForRequest(
      (r) => r.url().includes('/api/puzzles/continuation') && r.url().includes(encodeURIComponent(AFTER_BC4))
    );
    await playSanMove(page, F0, 'Bc4');
    await refetch;
    await expect(page.getByText(/^1 move left$/)).toBeVisible();
  });

  test('step 1 and 7: Hint is enabled while solving and highlights the target move\'s piece', async ({ page }) => {
    await openPuzzle(page, exploreMocks());
    const hint = page.getByRole('button', { name: /Hint/i });
    await expect(hint).toBeEnabled();
    await hint.click();
    await expect
      .poll(() => page.locator('[data-square="d2"]').evaluate((el) => el.outerHTML))
      .toContain('245, 158, 11');
  });

  test('step 2: playing the game move offers "Try again" and "Explore this decision"', async ({ page }) => {
    test.fail(true, 'Not built: agreed J03 line exploration changes (flowchart 2.3)');
    await openPuzzle(page, exploreMocks({ continuationByFen: THREE_MOVE_SCRIPTS }));

    await playSanMove(page, F0, 'h4');
    await expect(page.getByRole('heading', { name: 'Recurring Weakness Detected!' })).toBeVisible();

    await page.getByRole('button', { name: /Try again/i }).click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);
    await expect(page.getByText(/^3 moves left$/)).toBeVisible();

    await playSanMove(page, F0, 'h4');
    await page.getByRole('button', { name: /Explore this decision/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'EXPLORING');
    await expect(board(page)).toHaveAttribute('data-board-fen', AFTER_H4);
  });

  test('steps 3–6: vs ChessProbe shows replies and alternatives in SAN, and the user plays forcing lines', async ({ page }) => {
    test.fail(true, 'Not built: agreed J03 line exploration changes (flowchart 2.3)');
    await openPuzzle(page, exploreMocks());
    await solveAndExplore(page, 'vs ChessProbe');

    // ChessProbe replies with its best candidate, shown in SAN.
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
    await expect(page.getByText(/ChessProbe played/i)).toContainText('exd4');
    await expect(page.getByText(/\be5d4\b|\bg8f6\b|\bf8c5\b/)).toHaveCount(0);

    // The reply is quiet, so the counter reads 0 of 0.
    await expect(page.getByText(/^0 of 0 moves left$/)).toBeVisible();

    // Alternatives are listed in SAN with their forcing-line length.
    const alternatives = page.getByText('Alternative responses').locator('..');
    await expect(alternatives.getByText('Nf6')).toBeVisible();
    await expect(alternatives.getByText(/0\.25/)).toBeVisible();
    await expect(alternatives.getByText(/\+2 plies/)).toBeVisible();
    await expect(alternatives.getByText('Bc5')).toBeVisible();
    await expect(alternatives.getByText(/0\.55/)).toBeVisible();

    // Following the Nf6 alternative moves the evaluation bar, and its forcing line is left for the user to play.
    const evalLabel = page.getByText(/^[+-]\d+\.\d{2}$/).first();
    const evalBefore = await evalLabel.textContent();
    await alternatives.getByText('Nf6').click();
    await expect(board(page)).toHaveAttribute('data-board-fen', AFTER_NF6);
    await expect(evalLabel).not.toHaveText(evalBefore ?? '');
    // Exploration may phrase the counter as "1 move left" or "1 of N moves left".
    await expect(page.getByText(/^1( of \d+)? moves? left$/)).toBeVisible();
  });

  test('step 5: move feedback names the best move, or the loss for any other move, and the bar follows', async ({ page }) => {
    test.fail(true, 'Not built: agreed J03 line exploration changes (flowchart 2.3)');
    await openPuzzle(page, exploreMocks());
    await solveAndExplore(page, 'Play Both Sides');
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);

    const evalLabel = page.getByText(/^[+-]\d+\.\d{2}$/).first();
    const evalBefore = await evalLabel.textContent();
    await playSanMove(page, F2, 'Bc4');
    await expect(page.getByText(/loses 1\.60 pawns/i)).toBeVisible();
    await expect(evalLabel).not.toHaveText(evalBefore ?? '');

    await page.getByRole('button', { name: /Previous Move/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
    await playSanMove(page, F2, 'Nxd4');
    await expect(page.getByText(/best move/i).first()).toBeVisible();
    await expect(page.getByText(/loses \d/i)).toHaveCount(0);

    // Play Both Sides lets the user move Black too, and the bar follows Black's move as well.
    const afterNxd4 = fenAfter('d4', 'exd4', 'Nxd4');
    await expect(board(page)).toHaveAttribute('data-board-fen', afterNxd4);
    const evalAfterWhite = await evalLabel.textContent();
    await playSanMove(page, afterNxd4, 'Nxd4');
    await expect(board(page)).toHaveAttribute('data-board-fen', F4);
    await expect(evalLabel).not.toHaveText(evalAfterWhite ?? '');
  });

  test("step 7: Hint is enabled on the user's turn in exploration and highlights the best move's piece", async ({ page }) => {
    test.fail(true, 'Not built: Hint on the user\'s turn in exploration (F21)');
    await openPuzzle(page, exploreMocks());
    await solveAndExplore(page, 'vs ChessProbe');
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);

    const hint = page.getByRole('button', { name: /Hint/i });
    await expect(hint).toBeEnabled();
    await hint.click();
    // White's best move at F2 is Nxd4, played by the knight on f3.
    await expect
      .poll(() => page.locator('[data-square="f3"]').evaluate((el) => el.outerHTML))
      .toContain('245, 158, 11');
  });

  test('step 8: Challenge Mode asks for N candidates, one input at a time, and Finish returns to the solved puzzle', async ({ page }) => {
    test.fail(true, 'Not built: Challenge Mode one input at a time (F19)');
    await openPuzzle(
      page,
      exploreMocks({
        continuationByFen: {
          [F0]: buildContinuationResponse(F0, [{ san: 'd4', evalCp: 40, evalLoss: 0 }]),
          [F1]: buildContinuationResponse(F1, [
            { san: 'exd4', evalCp: 45, evalLoss: 0 },
            { san: 'Nf6', evalCp: 35, evalLoss: 0.1 },
            { san: 'Bc5', evalCp: 30, evalLoss: 0.15 },
          ]),
          // Whether ChessProbe replies before a mode is chosen was not agreed; script both starting positions.
          [F2]: buildContinuationResponse(F2, [
            { san: 'Nxd4', evalCp: 40, evalLoss: 0 },
            { san: 'Bc4', evalCp: 35, evalLoss: 0.05 },
            { san: 'c3', evalCp: 30, evalLoss: 0.1 },
          ]),
        },
      })
    );
    await solveAndExplore(page, 'Challenge Mode');

    await expect(page.getByText(/Find 3 strong candidate moves/i)).toBeVisible();
    await expect(page.getByText(/up to/i)).toHaveCount(0);

    const inputs = page.getByRole('textbox', { name: /candidate/i });
    const submit = page.getByRole('button', { name: /Submit Candidates/i });
    const addCandidate = page.getByRole('button', { name: /\+ Add candidate move/i });

    await expect(inputs).toHaveCount(1);
    await expect(submit).toBeDisabled();

    const startFen = await board(page).getAttribute('data-board-fen');
    const candidates = startFen === F2 ? ['Nxd4', 'Bc4', 'c3'] : ['exd4', 'Nf6', 'Bc5'];
    await inputs.nth(0).fill(candidates[0]);
    await expect(submit).toBeDisabled();
    await addCandidate.click();
    await expect(inputs).toHaveCount(2);
    await inputs.nth(1).fill(candidates[1]);
    await expect(submit).toBeDisabled();
    await addCandidate.click();
    await inputs.nth(2).fill(candidates[2]);
    await expect(addCandidate).toBeHidden();
    await expect(submit).toBeEnabled();

    await submit.click();
    await expect(page.getByText(/You found all 3 strong candidates/i)).toBeVisible();
    await page.getByRole('button', { name: /Finish Challenge/i }).click();
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await expect(page.getByRole('button', { name: /Continue Exploration →/i })).toBeVisible();
  });

  test('steps 9–10: switching modes keeps the position; Previous / Next Move step over the reply pair', async ({ page }) => {
    test.fail(true, 'Not built: paired Previous / Next Move in vs ChessProbe (F17)');
    await openPuzzle(page, exploreMocks());
    await solveAndExplore(page, 'vs ChessProbe');
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);

    // One Previous Move undoes ChessProbe's reply and the user's move together: back on the user's turn.
    await page.getByRole('button', { name: /Previous Move/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);
    await page.getByRole('button', { name: /Next Move/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);

    // Switching mode keeps the position.
    await page.getByRole('button', { name: /Play Both Sides/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);

    // In Play Both Sides one press steps one move.
    await page.getByRole('button', { name: /Previous Move/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F1);

    // Challenge Mode: ChessProbe does not reply, and one press also steps one move.
    await page.getByRole('button', { name: /Challenge Mode/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F1);
    await playSanMove(page, F1, 'exd4');
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
    await page.waitForTimeout(1_000);
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
    await page.getByRole('button', { name: /Previous Move/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F1);
  });

  test('step 11: no Puzzle Settings; Timed Training sits directly below the opening heading', async ({ page }) => {
    test.fail(true, 'Not built: practice panel layout without Puzzle Settings (F22)');
    await openPuzzle(page, exploreMocks());

    await expect(page.getByText('Puzzle Settings')).toHaveCount(0);
    await expect(page.getByLabel('Min Mistakes', { exact: true })).toHaveCount(0);

    const heading = page.getByRole('heading', { name: DEFAULT_MOCK_PUZZLE.openingTitle });
    const timed = page.getByText('Timed Training', { exact: true });
    await expect(timed).toBeVisible();
    for (const label of ['Off', 'Stopwatch', 'Countdown']) {
      await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
    const headingBox = await heading.boundingBox();
    const timedBox = await timed.boundingBox();
    expect(headingBox && timedBox && timedBox.y > headingBox.y).toBeTruthy();
    // Nothing else sits between the opening heading and Timed Training.
    expect(timedBox!.y - (headingBox!.y + headingBox!.height)).toBeLessThan(80);
  });

  test('step 11: Stopwatch counts up, freezes at the solve time, records it, and stays frozen in exploration', async ({ page }) => {
    test.fail(true, 'Not built: Timed Training stopwatch and recording (flowchart 2.3)');
    await page.clock.install();
    await openPuzzle(page, exploreMocks());
    const attempts: Array<Record<string, unknown>> = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/puzzles/attempt') && r.method() === 'POST') attempts.push(r.postDataJSON());
    });

    await page.getByRole('button', { name: 'Stopwatch', exact: true }).click();
    const badge = page.getByText(/^\d+:\d{2}$/).first();
    await page.clock.fastForward(5_000);
    await expect(badge).toHaveText('0:05');

    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await expect.poll(() => attempts.map((a) => a.outcome)).toContain('SUBMITTED');
    const solveTime = await badge.textContent();
    await page.clock.fastForward(5_000);
    await expect(badge).toHaveText(solveTime ?? '');

    // Exploration is untimed: the badge keeps showing the solve time.
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await page.getByRole('button', { name: /vs ChessProbe/i }).first().click();
    await page.clock.fastForward(5_000);
    await expect(badge).toHaveText(solveTime ?? '');
  });

  test('step 11: Countdown shows "Time\'s up" at zero, records an expired attempt, and a later solve is untimed', async ({ page }) => {
    test.fail(true, 'Not built: Timed Training countdown and recording (flowchart 2.3)');
    await page.clock.install();
    await openPuzzle(page, exploreMocks());
    const outcomes: unknown[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/puzzles/attempt') && r.method() === 'POST') outcomes.push(r.postDataJSON()?.outcome);
    });

    await page.getByRole('button', { name: 'Countdown', exact: true }).click();
    await page.getByLabel('Countdown allowed time').selectOption('15000');
    await expect(page.getByText(/\/\s*0:15/)).toBeVisible();

    await page.clock.fastForward(16_000);
    await expect(page.getByText("Time's up")).toBeVisible();
    await expect.poll(() => outcomes).toContain('EXPIRED');

    // The user may still finish the puzzle, but the solve is not recorded as a timed result.
    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await page.clock.fastForward(1_000);
    expect(outcomes).not.toContain('SUBMITTED');
  });

  test('step 12: blindfold hides only the pieces, and "Reveal board" leaves it', async ({ page }) => {
    test.fail(true, 'Not built: blindfold hides only the pieces, with "Reveal board" (F20)');
    await openPuzzle(page, exploreMocks());
    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');

    await page.getByRole('button', { name: /Train Blindfold/i }).first().click();

    // Same board, empty of pieces; the rest of the page is unchanged.
    await expect(board(page)).toBeVisible();
    await expect(board(page).locator('[data-square]')).toHaveCount(64);
    await expect(board(page).locator('[data-piece]')).toHaveCount(0);
    await expect(page.getByText('Board hidden')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: DEFAULT_MOCK_PUZZLE.openingTitle })).toBeVisible();
    await expect(page.getByText('Timed Training', { exact: true })).toBeVisible();
    await expect(page.getByText(/Solved: 1/)).toBeVisible();

    // Blindfold moves are entered in their own card; there is no reset or exit control.
    await expect(page.getByLabel('Move notation')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Reset$/i })).toHaveCount(0);
    const reveal = page.getByRole('button', { name: /Reveal board/i });
    await expect(reveal).toBeVisible();
    await expect(page.getByRole('button', { name: /Train Blindfold/i })).toHaveCount(0);
    await expect(reveal.locator('svg')).toHaveCount(1); // the eye icon

    // ChessProbe answers d4 first (exd4); then the user's blindfold move is undone with Previous Move.
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
    const fenBefore = await board(page).getAttribute('data-board-fen');
    await page.getByLabel('Move notation').fill('Nxd4');
    await page.getByLabel('Move notation').press('Enter');
    await expect(board(page)).not.toHaveAttribute('data-board-fen', fenBefore ?? '');
    await page.getByRole('button', { name: /Previous Move/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', fenBefore ?? '');

    // Reveal board shows the pieces again and the button returns to Train Blindfold.
    await reveal.click();
    await expect(board(page).locator('[data-piece]').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Train Blindfold/i }).first()).toBeVisible();
  });

  // The return after the solved puzzle is defined by each source journey (J01's return is in its own spec);
  // practice opened directly from Practice Puzzles is a playlist with no Exit on the solved puzzle.
  test('step 13: Exit leaves exploration for the solved puzzle', async ({ page }) => {
    await openPuzzle(page, exploreMocks());
    await solveAndExplore(page, 'vs ChessProbe');

    await page.getByRole('button', { name: /^Exit$/ }).first().click();
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await expect(page.getByRole('button', { name: /Continue Exploration →/i })).toBeVisible();

    // The solved puzzle is restored at its starting position, and its board is locked.
    await expect(board(page)).toHaveAttribute('data-puzzle-id', DEFAULT_MOCK_PUZZLE.puzzleId);
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);
    await expect(page).toHaveURL(/#puzzles/);

    // A move after leaving exploration is refused, not treated as a new answer or a line continuation.
    await playSanMove(page, F0, 'a3');
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await expect(page.getByTestId('puzzle-locked-notice')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Not the Recommended Move' })).toHaveCount(0);
    await expect(page.getByText('Failed: 0')).toBeVisible();
    await expect(page.locator('button[title="Reset Position"]').first()).toBeDisabled();

    // Exploration can be entered again.
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'EXPLORING');
  });

  test('no engine name is shown in the practice view or in exploration', async ({ page }) => {
    test.fail(true, 'Not built: no engine label on the practice view (flowchart 2.3 "No engine label", F58)');
    // 1. The practice view, before and after solving.
    await openPuzzle(page, exploreMocks());
    await expect(page.locator('main')).not.toContainText(/Stockfish/i);

    // 2. Exploration.
    await solveAndExplore(page, 'Play Both Sides');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'EXPLORING');
    await expect(page.locator('main')).not.toContainText(/Stockfish/i);
  });
});

/** A promise the test releases, to hold a mocked response and observe the loading state. */
function holdResponse() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

const GUEST_USERNAME = 'guestplayer';

test.describe('Journey J03: counter in Play Both Sides', () => {
  test('the counter counts both colours\' moves in Play Both Sides', async ({ page }) => {
    test.fail(true, 'Not built: moves-left counter (F23)');
    const afterNxd4 = fenAfter('d4', 'exd4', 'Nxd4');
    await openPuzzle(
      page,
      exploreMocks({
        continuationByFen: {
          [F0]: buildContinuationResponse(F0, [{ san: 'd4', evalCp: 40, evalLoss: 0 }]),
          [F1]: buildContinuationResponse(F1, [{ san: 'exd4', evalCp: 45, evalLoss: 0 }]),
          [F2]: buildContinuationResponse(F2, [{ san: 'Nxd4', evalCp: 40, evalLoss: 0, forcing: ['Nxd4', 'Qxd4'] }]),
          [afterNxd4]: buildContinuationResponse(afterNxd4, [{ san: 'Nxd4', evalCp: 40, evalLoss: 0, forcing: ['Qxd4'] }]),
        },
      })
    );
    await solveAndExplore(page, 'Play Both Sides');
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);

    // Nxd4, Nxd4, Qxd4: three moves, White's and Black's.
    await expect(page.getByText(/^3( of \d+)? moves? left$/)).toBeVisible();
    await playSanMove(page, F2, 'Nxd4');
    await expect(page.getByText(/^2( of \d+)? moves? left$/)).toBeVisible();
  });
});

test.describe('Journey J03: attempt counts', () => {
  test('a solve adds a Solved and a miss adds a Failed; exploration moves do not count', async ({ page }) => {
    await openPuzzle(page, exploreMocks());
    await expect(page.getByText('Your submitted answers to this puzzle.')).toBeVisible();
    await expect(page.getByText('Solved: 0')).toBeVisible();
    await expect(page.getByText('Failed: 0')).toBeVisible();

    // A wrong move, then the game move: each miss adds a Failed.
    await playSanMove(page, F0, 'a3');
    await expect(page.getByRole('heading', { name: 'Not the Recommended Move' })).toBeVisible();
    await expect(page.getByText('Failed: 1')).toBeVisible();
    await page.getByRole('button', { name: /Try again/i }).click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);

    await playSanMove(page, F0, 'h4');
    await expect(page.getByRole('heading', { name: 'Recurring Weakness Detected!' })).toBeVisible();
    await expect(page.getByText('Failed: 2')).toBeVisible();
    await page.getByRole('button', { name: /Try again/i }).click();

    await playSanMove(page, F0, 'd4');
    await expect(page.getByText('Solved: 1')).toBeVisible();

    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await page.getByRole('button', { name: /Play Both Sides/i }).first().click();
    await playSanMove(page, F2, 'Nxd4');
    await expect(page.getByText('Solved: 1')).toBeVisible();
    await expect(page.getByText('Failed: 2')).toBeVisible();
  });

  test('loading, unavailable with Retry counts, and an unrecorded answer with Retry answer', async ({ page }) => {
    const hold = holdResponse();
    await openPuzzle(page, exploreMocks({ routeFaults: { attemptCount: { gate: hold.gate, fault: 'server_error_500', failureCount: 1 } } }));
    await expect(page.getByText('Loading your attempt counts...')).toBeVisible();
    hold.release();
    await expect(page.getByText('Your attempt counts are unavailable.')).toBeVisible();
    await page.getByRole('button', { name: /Retry counts/i }).click();
    await expect(page.getByText('Solved: 0')).toBeVisible();
  });

  test('an answer that fails to record offers Retry answer', async ({ page }) => {
    await openPuzzle(page, exploreMocks({ routeFaults: { puzzleEvents: { fault: 'server_error_500', failureCount: 1 } } }));
    await playSanMove(page, F0, 'd4');
    await expect(page.getByText(/This answer could not be recorded|Could not confirm this answer was recorded/)).toBeVisible();
    await page.getByRole('button', { name: /Retry recording answer/i }).click();
    await expect(page.getByText('Solved: 1')).toBeVisible();
  });
});

test.describe('Journey J03: board selection', () => {
  test("a selected piece's highlight is cleared by Reset Position", async ({ page }) => {
    const isHighlighted = (square: string) =>
      page.locator(`[data-square="${square}"]`).first().evaluate((node) => {
        const amber = (value?: string | null) => Boolean(value && /245,\s*158,\s*11/.test(value));
        return (
          amber((node as HTMLElement).style?.backgroundColor) ||
          Array.from(node.querySelectorAll('*')).some((child) => amber((child as HTMLElement).style?.backgroundColor))
        );
      });
    await openPuzzle(page, exploreMocks());

    await page.locator('[data-square="d2"]').first().click();
    await expect.poll(() => isHighlighted('d2')).toBe(true);
    await page.locator('button[title="Reset Position"]').first().click();
    await expect.poll(() => isHighlighted('d2')).toBe(false);

    await page.locator('[data-square="c2"]').first().click();
    await expect.poll(() => isHighlighted('c2')).toBe(true);
  });
});

test.describe('Journey J03: loading, empty, and error states', () => {
  test('puzzles: loading, then the board', async ({ page }) => {
    const hold = holdResponse();
    await setupJourneyApiMocks(page, exploreMocks({ routeFaults: { puzzles: { gate: hold.gate } } }));
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Loading Practice Puzzles...')).toBeVisible();
    hold.release();
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);
  });

  test('puzzles: an error offers Retry', async ({ page }) => {
    await setupJourneyApiMocks(page, exploreMocks({ routeFaults: { puzzles: { fault: 'server_error_500', failureCount: 1 } } }));
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/We couldn.t load your puzzles\. Please try again\./)).toBeVisible();
    await page.getByRole('button', { name: /^Retry$/ }).click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);
  });

  test('puzzles: an account with no games points to Import Games', async ({ page }) => {
    test.fail(true, 'Not built: separate "no games" and "no weaknesses" empty states (flowchart 2.2)');
    await setupJourneyApiMocks(page, exploreMocks({ puzzles: [], games: [] }));
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Import your games to start practising.')).toBeVisible();
    await page.getByRole('button', { name: /Import Your Games Now/i }).click();
    await expect(page).toHaveURL(/#import/);
  });

  test('move evaluation: "Evaluating move..." while pending', async ({ page }) => {
    const hold = holdResponse();
    // A puzzle without a stored target move is judged by the evaluation service (same position as F0).
    await openPuzzle(page, exploreMocks({ puzzles: [DYNAMIC_EVAL_MOCK_PUZZLE], evaluateMoveFault: { gate: hold.gate } }));
    await playSanMove(page, F0, 'd4');
    await expect(page.getByText('Evaluating move...')).toBeVisible();
    hold.release();
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
  });

  test('move evaluation: a failure offers Retry evaluation', async ({ page }) => {
    const evaluations: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/puzzles/evaluate-move')) evaluations.push(r.url());
    });
    await openPuzzle(
      page,
      exploreMocks({ puzzles: [DYNAMIC_EVAL_MOCK_PUZZLE], evaluateMoveFault: { fault: 'server_error_500', failureCount: 1 } })
    );
    await playSanMove(page, F0, 'd4');
    await expect(page.getByText('Move Evaluation Failed')).toBeVisible();
    await page.getByRole('button', { name: /Retry evaluation/i }).click();
    await expect(page.getByText('Move Evaluation Failed')).toHaveCount(0);
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');

    // The retry repeats the identical request, and the failed evaluation is not counted as a miss.
    expect(evaluations.length).toBeGreaterThanOrEqual(2);
    expect(evaluations[1]).toBe(evaluations[0]);
    await expect(page.getByText('Failed: 0')).toBeVisible();
    await expect(page.getByText('Solved: 1')).toBeVisible();
  });

  test('vs ChessProbe: "ChessProbe is choosing a response..." while the reply loads', async ({ page }) => {
    const hold = holdResponse();
    await openPuzzle(page, exploreMocks());
    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await page.route('**/api/puzzles/continuation*', async (route) => {
      await hold.gate;
      await route.fallback();
    });
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await page.getByRole('button', { name: /vs ChessProbe/i }).first().click();
    await expect(page.getByText('ChessProbe is choosing a response...')).toBeVisible();
    hold.release();
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
  });

  // AGREED, NOT BUILT YET: today a failed ChessProbe reply shows nothing; the agreed behavior is a message with Retry.
  test('vs ChessProbe: a failed reply says so and offers Retry', async ({ page }) => {
    test.fail(true, 'Not built: vs ChessProbe reply error with Retry (F25)');
    await openPuzzle(page, exploreMocks());
    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    let failures = 1;
    await page.route('**/api/puzzles/continuation*', async (route) => {
      if (failures-- > 0) {
        await route.fulfill({ status: 500, body: '' });
        return;
      }
      await route.fallback();
    });
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await page.getByRole('button', { name: /vs ChessProbe/i }).first().click();
    await expect(page.getByText(/ChessProbe couldn.t respond|could not load ChessProbe.s response/i)).toBeVisible();
    await page.getByRole('button', { name: /^Retry$/ }).click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
  });

  // AGREED, NOT BUILT YET: today the panel reads "Find up to 0 strong candidate moves." (finding F24); the agreed behavior is the
  // existing "No strong candidates found for this position." message.
  test('Challenge Mode: no strong candidates says so', async ({ page }) => {
    test.fail(true, 'Not built: Challenge Mode empty message (F24)');
    await openPuzzle(
      page,
      exploreMocks({
        continuationByFen: {
          [F0]: buildContinuationResponse(F0, [{ san: 'd4', evalCp: 40, evalLoss: 0 }]),
          [F1]: buildContinuationResponse(F1, [
            { san: 'exd4', evalCp: 45, evalLoss: 0.5 },
            { san: 'Nf6', evalCp: 20, evalLoss: 0.75 },
          ]),
          // Today ChessProbe replies before a mode is chosen, so Challenge may start after exd4.
          [F2]: buildContinuationResponse(F2, [
            { san: 'Nxd4', evalCp: 40, evalLoss: 0.5 },
            { san: 'Bc4', evalCp: 10, evalLoss: 0.8 },
          ]),
        },
      })
    );
    await solveAndExplore(page, 'Challenge Mode');
    await expect(page.getByText('No strong candidates found for this position.')).toBeVisible();
  });

  // AGREED, NOT BUILT YET: today a failed candidate request is swallowed (fetchPuzzleContinuation returns null), so nothing
  // is shown; the agreed behavior is to show the existing "Failed to load candidates." message.
  test('Challenge Mode: candidates that fail to load say so', async ({ page }) => {
    test.fail(true, 'Not built: Challenge Mode load error (F25)');
    await openPuzzle(page, exploreMocks({ continuationFault: { fault: 'server_error_500' } }));
    await solveAndExplore(page, 'Challenge Mode');
    await expect(page.getByText('Failed to load candidates.')).toBeVisible();
  });
});

test.describe('Journey J03: guest', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((username) => window.localStorage.setItem('chessecho_username', username), GUEST_USERNAME);
  });

  test('a guest who imported games can solve and explore, without attempt counts', async ({ page }) => {
    await setupJourneyApiMocks(page, exploreMocks({ authenticated: false }));
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(board(page)).toHaveAttribute('data-board-fen', F0);
    await expect(page.getByText('Your submitted answers to this puzzle.')).toHaveCount(0);

    await playSanMove(page, F0, 'd4');
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await page.getByRole('button', { name: /vs ChessProbe/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-board-fen', F2);
  });

  test('a guest\'s timed solve is not recorded and says an account is needed', async ({ page }) => {
    test.fail(true, 'Not built: Timed Training recording for guests (flowchart 2.3)');
    await setupJourneyApiMocks(page, exploreMocks({ authenticated: false }));
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Stopwatch', exact: true }).click();
    await playSanMove(page, F0, 'd4');
    await expect(page.getByText('Select a connected Chess.com account before recording this attempt.')).toBeVisible();
  });

  test('a guest with no imported games is pointed to Import Games', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('chessecho_username'));
    await setupJourneyApiMocks(page, exploreMocks({ authenticated: false, puzzles: [] }));
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/Import your games using the Import Games tab/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Import Your Games Now/i })).toBeVisible();
  });
});
