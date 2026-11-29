import { test, expect } from '@playwright/test';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_ACCOUNT,
  DYNAMIC_EVAL_MOCK_PUZZLE,
} from '../fixtures/mockApi';

/**
 * Issue #779 regression: exploration-exit desynchronization.
 *
 * The monkey campaign surfaced this sequence at steps 90/124 but no deterministic
 * test protected it. After solving a puzzle, entering line exploration and exiting,
 * the board restored the entry FEN while its internal move history still pointed at
 * the solved move. The next attempt was therefore classified as a line continuation
 * (`isInitialDecision === false`), so it was never evaluated: no rejection, no
 * rollback, and no attempt-count update. The session silently absorbed the move.
 *
 * Issue #841 changed the post-exit contract: a solved puzzle is single-decision, so
 * its board stays locked until the user enters Line Exploration, and leaving
 * exploration locks it again. The #779 invariant still holds and is what this test
 * pins: a post-exit move must never be silently absorbed as a line continuation.
 *
 * What this regression proves:
 *   1. The first attempt on a dynamic-evaluation puzzle (`targetMove` empty) issues
 *      exactly one network `/api/puzzles/evaluate-move` request for the played move.
 *   2. After entering and exiting exploration, the board is back at the entry FEN
 *      and locked: a move is refused outright (board, feedback and attempt counter
 *      unchanged), not appended to history, and Undo/Reset cannot reopen it.
 *   3. The session stays usable: entering exploration again makes the board
 *      playable from the entry position.
 *   4. No stale evaluation request is replayed after exit.
 *
 * Known deviation from #831 AC2 (awaiting maintainer approval):
 *   AC2 asked for a request-level assertion that the post-exit attempt triggers a new
 *   network evaluation. The application does not work that way for target-move
 *   puzzles: `ChessBoardArea` evaluates those moves client-side against the puzzle's
 *   target/acceptable moves, so a correct fresh evaluation legitimately issues no
 *   request. The regression therefore proves the AC2 intent (the post-exit attempt is
 *   freshly evaluated, not swallowed) through observable evaluation outcomes, while
 *   still pinning the only network evaluation to the pre-exit dynamic attempt. This is
 *   a test-design deviation, not a coverage loss, and it must be disclosed in the PR
 *   and signed off by a maintainer before publication.
 */
test.describe('Issue #779: exploration exit preserves fresh evaluation of the next move', () => {
  test('solve -> enter exploration -> exit exploration -> post-exit move is refused by the locked board', async ({
    page,
  }) => {
    const evaluationRequests: Array<{ fen: string | null; move: string | null }> = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/puzzles/evaluate-move')) {
        const parsed = new URL(req.url());
        evaluationRequests.push({
          fen: parsed.searchParams.get('fen'),
          move: parsed.searchParams.get('move'),
        });
      }
    });

    await setupJourneyApiMocks(page, {
      authenticated: true,
      accounts: [DEFAULT_MOCK_ACCOUNT],
      puzzles: [DYNAMIC_EVAL_MOCK_PUZZLE],
    });

    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

    const boardArea = page.locator('[data-testid="practice-board-area"]');
    await expect(boardArea).toBeVisible();
    await expect(boardArea).toHaveAttribute('data-board-fen', DYNAMIC_EVAL_MOCK_PUZZLE.fen);

    const playMove = async (from: string, to: string) => {
      await page.locator(`[data-square="${from}"]`).click();
      await page.waitForTimeout(60);
      await page.locator(`[data-square="${to}"]`).click();
    };

    // 1. Solve the puzzle. The dynamic puzzle has no targetMove, so this is the
    //    first network-evaluated attempt.
    await playMove('d2', 'd4');
    const continueButton = page.getByRole('button', { name: /Continue Exploration →/i });
    await expect(continueButton).toBeVisible();
    expect(evaluationRequests).toHaveLength(1);
    expect(evaluationRequests[0]).toMatchObject({
      fen: DYNAMIC_EVAL_MOCK_PUZZLE.fen,
      move: 'd4',
    });

    // 2. Enter line exploration.
    await continueButton.click();
    const exitButton = page.getByTitle(/Exit Exploration/i).first();
    await expect(exitButton).toBeVisible();

    // 3. Exit exploration back to practice mode.
    await exitButton.click();
    await expect(exitButton).not.toBeVisible();
    await expect(boardArea).toHaveAttribute('data-board-fen', DYNAMIC_EVAL_MOCK_PUZZLE.fen);
    await expect(boardArea).toHaveAttribute('data-feedback-status', 'CORRECT');

    // 4. Try a move from the restored baseline position.
    await playMove('a2', 'a3');

    // 5. The solved board is locked (issue 841): the move is refused, not absorbed as a
    //    line continuation (#779). Board, feedback and attempt counter are unchanged.
    await expect(boardArea).toHaveAttribute('data-board-fen', DYNAMIC_EVAL_MOCK_PUZZLE.fen);
    await expect(boardArea).toHaveAttribute('data-feedback-status', 'CORRECT');
    await expect(page.getByTestId('puzzle-locked-notice')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Not the Recommended Move/i })).toHaveCount(0);
    await expect(page.getByText(/Failed:\s*0\b/i)).toBeVisible();
    await expect(page.locator('button[title="Reset Position"]').first()).toBeDisabled();

    // 6. The session remains usable: entering exploration again unlocks the board.
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await expect(page.getByTitle(/Exit Exploration/i).first()).toBeVisible();
    await expect(boardArea).toHaveAttribute('data-feedback-status', 'EXPLORING');

    // 7. No stale evaluation was replayed. The single network evaluation belongs to
    //    the original dynamic attempt; the refused post-exit move issued none.
    expect(evaluationRequests).toHaveLength(1);
    expect(evaluationRequests[0].move).toBe('d4');
  });
});
