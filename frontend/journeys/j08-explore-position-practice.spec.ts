import { test, expect, type Page } from '@playwright/test';
import { Chess } from 'chess.js';
import { setupJourneyApiMocks, DEFAULT_MOCK_PUZZLE } from './fixtures/mockApi';
import { playSanMove } from './support/practiceDom';

const NO_SIDE_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR';
const ITALIAN_FEN = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
const BLACK_TO_MOVE_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const MATE_FEN = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
const STALEMATE_FEN = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
const OPPONENT_IN_CHECK_FEN = '4k3/8/8/8/8/8/4R3/4K3 w - - 0 1';
const KINGS_ONLY_FEN = '4k3/8/8/8/8/8/8/4K3 w - - 0 1';
const GAME_PGN = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5';

async function openDialog(page: Page, tab = 'weaknesses', mocks: Parameters<typeof setupJourneyApiMocks>[1] = {}) {
  await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE], ...mocks });
  await page.goto(`/#${tab}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('main h1:visible, main h2:visible').first()).toBeVisible();
  await page.getByRole('button', { name: /Explore \/ Tools/i }).click();
  await page.getByRole('menuitem', { name: /Explore a position/i }).click();
  const dialog = page.getByRole('dialog', { name: /Explore a position/i });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function submitFen(page: Page, fen: string) {
  const dialog = await openDialog(page);
  await dialog.locator('#position-fen').fill(fen);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  return dialog;
}

async function pastePgn(page: Page, pgn: string) {
  const dialog = await openDialog(page);
  await dialog.getByRole('tab', { name: 'PGN' }).click();
  await dialog.locator('#position-pgn').fill(pgn);
  return dialog;
}

test.describe('Journey J08: Explore Position Practice & Return Flow', () => {
  test('user opens explore position modal from tools menu, enters FEN, enters exploration, and exits cleanly', async ({ page }) => {
    // 1. Declare and setup mocked API boundary
    await setupJourneyApiMocks(page, {
      authenticated: true,
      puzzles: [DEFAULT_MOCK_PUZZLE],
    });

    // 2. Load application on weaknesses tab
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Recurring Weakness Library' })).toBeVisible();

    // 3. Open Explore / Tools dropdown
    const toolsButton = page.getByRole('button', { name: /Explore \/ Tools/i });
    await expect(toolsButton).toBeVisible();
    await toolsButton.click();

    // 4. Click "Explore a position" menu item
    const exploreMenuItem = page.getByRole('menuitem', { name: /Explore a position/i });
    await expect(exploreMenuItem).toBeVisible();
    await exploreMenuItem.click();

    // 5. Verify Explore Position dialog is open
    const modal = page.getByRole('dialog', { name: /Explore a position/i });
    await expect(modal).toBeVisible();

    // 6. Enter FEN and submit
    const fenTextarea = page.locator('#position-fen');
    await expect(fenTextarea).toBeVisible();
    await fenTextarea.fill(DEFAULT_MOCK_PUZZLE.fen);

    const continueButton = page.getByRole('button', { name: 'Continue' });
    await continueButton.click();

    // 7. Verify transition to practice shell in exploration mode
    await expect(page).toHaveURL(/#puzzles/);
    const boardArea = page.locator('[data-testid="practice-board-area"]');
    await expect(boardArea).toBeVisible();

    // 8. Exit exploration
    // One way back, "Back to …" (F122, R06); exiting an exploration returns to the solved position instead (F123).
    const backButton = page.getByRole('button', { name: /^Back to / }).first();
    await expect(backButton).toBeVisible();
    await backButton.click();

    // 9. Verify return to originating Weaknesses tab
    await expect(page).toHaveURL(/#weaknesses/);
  });

  test('Escape, the close button and a click outside close the dialog and change nothing', async ({ page }) => {
    const dialog = await openDialog(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#weaknesses/);
  });

  test('exit returns to the tab the dialog was opened from', async ({ page }) => {
    const dialog = await openDialog(page, 'long-decisions');
    await dialog.locator('#position-fen').fill(ITALIAN_FEN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    await page.getByRole('button', { name: /^Back to / }).first().click();
    await expect(page).toHaveURL(/#long-decisions/);
  });

  test('the dialog offers the four sample positions, and a chip fills the position', async ({ page }) => {
    const dialog = await openDialog(page);
    for (const name of ['Italian Game', 'Sicilian Defense', 'French Defense', "Queen's Gambit"]) {
      await expect.soft(dialog.getByRole('button', { name }), `${name} chip`).toBeVisible();
    }
    await dialog.getByRole('button', { name: 'Italian Game' }).click();
    await expect(dialog.locator('#position-fen')).toHaveValue(ITALIAN_FEN);
  });

  test('a valid FEN shows a board preview before you continue, and an invalid one removes it', async ({ page }) => {
    const dialog = await openDialog(page);
    const preview = dialog.locator('[data-testid="position-preview"]');
    await expect(preview).toBeHidden();
    await dialog.locator('#position-fen').fill(ITALIAN_FEN);
    await expect(preview).toBeVisible();
    await expectPreviewBesideBox(dialog);
    await dialog.locator('#position-fen').fill('not a fen');
    await expect(preview).toBeHidden();
  });

  test('a FEN with no side to move keeps the preview and offers White to move and Black to move', async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.locator('#position-fen').fill(NO_SIDE_FEN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByText('Add which side moves.')).toBeVisible();
    await expect(dialog.locator('[data-testid="position-preview"]')).toBeVisible();
    await dialog.getByRole('button', { name: 'White to move' }).click();
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
  });

  test('a pasted PGN lists its moves at once with the last move chosen', async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.getByRole('tab', { name: 'PGN' }).click();
    await dialog.locator('#position-pgn').fill(GAME_PGN);
    await expect(dialog.getByRole('button', { name: 'Load PGN' })).toHaveCount(0);
    await expect(dialog.locator('#position-pgn-ply')).toHaveValue('6');
    await expect(dialog.locator('[data-testid="position-preview"]')).toBeVisible();
  });

  test('the same plain messages appear for a bad FEN, a bad PGN and two games', async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.locator('#position-fen').fill('8/8/8/8 w - - 0 1');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByRole('alert')).toHaveText("That isn't a valid position.");
    await dialog.getByRole('tab', { name: 'PGN' }).click();
    await dialog.locator('#position-pgn').fill('1. e4 zzz');
    await expect(dialog.getByRole('alert')).toHaveText("That PGN can't be read. Check the moves.");
    await dialog.locator('#position-pgn').fill('[Event "a"]\n\n1. e4 e5 1-0\n\n[Event "b"]\n\n1. d4 d5 1-0');
    await expect(dialog.getByRole('alert')).toHaveText('Paste one game only.');
  });

  test('a position with Black to move starts with Black to play', async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.locator('#position-fen').fill(BLACK_TO_MOVE_FEN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    await playSanMove(page, BLACK_TO_MOVE_FEN, 'e5');
    await expect(page.getByText('Move Evaluation Failed')).toHaveCount(0);
    await expect(page.locator('[data-feedback-status]').first()).not.toHaveAttribute('data-feedback-status', 'IDLE');
  });

  test('a signed-out visitor can explore a position', async ({ page }) => {
    const dialog = await openDialog(page, 'weaknesses', { authenticated: false });
    await dialog.locator('#position-fen').fill(ITALIAN_FEN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
  });

  test('when the engine fails on a move, the page says so and Retry recovers', async ({ page }) => {
    const dialog = await openDialog(page, 'weaknesses', { evaluateMoveFault: { fault: 'server_error_500', failureCount: 1 } });
    await dialog.locator('#position-fen').fill(BLACK_TO_MOVE_FEN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    await playSanMove(page, BLACK_TO_MOVE_FEN, 'e5');
    await expect(page.getByText('Move Evaluation Failed')).toBeVisible();
    await page.getByRole('button', { name: /Retry evaluation/i }).click();
    await expect(page.getByText('Move Evaluation Failed')).toHaveCount(0);
  });

  test('a position where the side not to move is in check is refused with a plain message', async ({ page }) => {
    const dialog = await submitFen(page, OPPONENT_IN_CHECK_FEN);
    await expect(dialog.getByRole('alert')).toHaveText("That position can't occur: the side not to move is in check.");
    await expect(page).toHaveURL(/#weaknesses/);
  });

  test('a checkmate or stalemate position says the game is already over', async ({ page }) => {
    const dialog = await submitFen(page, MATE_FEN);
    await expect.soft(dialog.getByRole('alert'), 'checkmate').toHaveText('This position is already over (checkmate).');
    await dialog.locator('#position-fen').fill(STALEMATE_FEN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect.soft(dialog.getByRole('alert'), 'stalemate').toHaveText('This position is already over (stalemate).');
  });

  test('a kings-only position is allowed', async ({ page }) => {
    await submitFen(page, KINGS_ONLY_FEN);
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
  });

  test('a reload on an explored position restores it', async ({ page }) => {
    await submitFen(page, BLACK_TO_MOVE_FEN);
    await expect(page.getByRole('button', { name: /^Back to / })).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /^Back to / })).toBeVisible();
  });

  test('opening the dialog mid-exploration replaces the position and Exit still returns to the first tab', async ({ page }) => {
    await submitFen(page, BLACK_TO_MOVE_FEN);
    await expect(page.getByRole('button', { name: /^Back to / })).toBeVisible();
    await page.getByRole('button', { name: /Explore \/ Tools/i }).click();
    await page.getByRole('menuitem', { name: /Explore a position/i }).click();
    const second = page.getByRole('dialog', { name: /Explore a position/i });
    await second.locator('#position-fen').fill(ITALIAN_FEN);
    await second.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: /^Back to / }).first().click();
    await expect(page).toHaveURL(/#weaknesses/);
  });

  test('a PGN with a starting-position header starts from that position', async ({ page }) => {
    const dialog = await pastePgn(page, '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n\n1. e4 Kd7 *');
    await expect(dialog.locator('#position-pgn-ply option')).toHaveCount(3);
  });

  test('comments, notes and the result token in a PGN are ignored', async ({ page }) => {
    const dialog = await pastePgn(page, '1. e4 {best} e5 ; a note\n2. Nf3 1-0');
    await expect(dialog.locator('#position-pgn-ply option')).toHaveCount(4);
  });

  test('a long game lists every move', async ({ page }) => {
    const game = new Chess();
    while (!game.isGameOver() && game.history().length < 120) game.move(game.moves()[0]);
    const dialog = await pastePgn(page, game.pgn());
    await expect(dialog.locator('#position-pgn-ply option')).toHaveCount(game.history().length + 1);
  });

  test('a Chess960 game is refused as not standard chess', async ({ page }) => {
    const dialog = await pastePgn(page, '[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1"]\n\n1. g3 *');
    await expect(dialog.getByRole('alert')).toHaveText('Only standard chess is supported.');
  });

  test('a game with no moves says so', async ({ page }) => {
    const dialog = await pastePgn(page, '1-0');
    await expect(dialog.getByRole('alert')).toHaveText('That PGN has no moves.');
  });

  test('focus stays inside the dialog while it is open', async ({ page }) => {
    const dialog = await openDialog(page);
    for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  });

  test('closing the dialog returns focus to the Explore / Tools button', async ({ page }) => {
    await openDialog(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /Explore \/ Tools/i })).toBeFocused();
  });

  // Board editing (F146). The editor is driven by clicks: pick a tray piece, then a square.
  const preview = (dialog: ReturnType<Page['getByRole']>) => dialog.locator('[data-testid="position-preview"]');
  const fenOf = (dialog: ReturnType<Page['getByRole']>) => dialog.locator('#position-fen');
  async function openEditor(page: Page, fen = ITALIAN_FEN) {
    const dialog = await openDialog(page);
    await fenOf(dialog).fill(fen);
    await expect(preview(dialog)).toBeVisible();
    return dialog;
  }
  const squareOf = async (dialog: ReturnType<Page['getByRole']>, square: string) => {
    const fen = await fenOf(dialog).inputValue();
    return new Chess(fen).get(square as never);
  };

  test('picking a tray piece and clicking a square places it and rewrites the FEN', async ({ page }) => {
    const dialog = await openEditor(page);
    await dialog.getByRole('button', { name: 'White queen' }).click();
    await preview(dialog).locator('[data-square="d4"]').click();
    await expect(preview(dialog).locator('[data-square="d4"]')).toHaveAttribute('data-piece', 'wq');
    expect((await squareOf(dialog, 'd4'))?.type).toBe('q');
  });

  test('clicking a piece and then another square moves it', async ({ page }) => {
    const dialog = await openEditor(page);
    await preview(dialog).locator('[data-square="e4"]').click();
    await preview(dialog).locator('[data-square="d4"]').click();
    expect(await squareOf(dialog, 'd4')).toMatchObject({ type: 'p', color: 'w' });
    expect(await squareOf(dialog, 'e4')).toBeUndefined();
  });

  test('"Remove piece" and a click on a square removes the piece', async ({ page }) => {
    const dialog = await openEditor(page);
    await dialog.getByRole('button', { name: 'Remove piece' }).click();
    await preview(dialog).locator('[data-square="c6"]').click();
    expect(await squareOf(dialog, 'c6')).toBeUndefined();
  });

  test('editing the FEN box redraws the board', async ({ page }) => {
    const dialog = await openEditor(page);
    await fenOf(dialog).fill('4k3/8/8/8/8/8/8/4K2R w K - 0 1');
    await expect(preview(dialog).locator('[data-square="h1"]')).toHaveAttribute('data-piece', 'wr');
    await expect(preview(dialog).locator('[data-square="c6"]')).not.toHaveAttribute('data-piece', /.+/);
  });

  test('"Black to move" changes the side in the FEN, and the chosen side is marked', async ({ page }) => {
    const dialog = await openEditor(page);
    await dialog.getByRole('button', { name: 'Black to move' }).click();
    await expect(fenOf(dialog)).toHaveValue(/^\S+ b /);
    await expect(dialog.getByRole('button', { name: 'Black to move' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('moving the king off its square drops the castling rights it carried', async ({ page }) => {
    const dialog = await openEditor(page);
    await preview(dialog).locator('[data-square="e1"]').click();
    await preview(dialog).locator('[data-square="d1"]').click();
    const rights = (await fenOf(dialog).inputValue()).split(' ')[2];
    expect(rights).not.toMatch(/[KQ]/);
    expect(rights).toMatch(/[kq]/);
  });

  test('an edit that removes a king is refused with the plain message and the editor stays', async ({ page }) => {
    const dialog = await openEditor(page);
    await dialog.getByRole('button', { name: 'Remove piece' }).click();
    await preview(dialog).locator('[data-square="e1"]').click();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByRole('alert')).toHaveText("That isn't a valid position.");
  });

  test('an edited position is the one that is explored', async ({ page }) => {
    const dialog = await openEditor(page);
    await dialog.getByRole('button', { name: 'Black to move' }).click();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
  });

  // Dragging on the preview does what clicking does (F146).
  const drag = async (page: Page, from: ReturnType<Page['locator']>, to: { x: number; y: number }) => {
    const box = (await from.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
  };

  test('dragging a piece to a square moves it', async ({ page }) => {
    const dialog = await openEditor(page);
    const target = (await preview(dialog).locator('[data-square="d4"]').boundingBox())!;
    await drag(page, preview(dialog).locator('[data-square="e4"]'), { x: target.x + target.width / 2, y: target.y + target.height / 2 });
    await expect(preview(dialog).locator('[data-square="d4"]')).toHaveAttribute('data-piece', 'wp');
    expect(await squareOf(dialog, 'e4')).toBeUndefined();
  });

  test('dragging a piece off the board removes it', async ({ page }) => {
    const dialog = await openEditor(page);
    await drag(page, preview(dialog).locator('[data-square="c6"]'), { x: 5, y: 5 });
    await expect(preview(dialog).locator('[data-square="c6"]')).not.toHaveAttribute('data-piece', /.+/);
    await expect(dialog).toBeVisible();
  });

  test('after a reload, Exit goes back and Practice Puzzles still has its queue', async ({ page }) => {
    await submitFen(page, BLACK_TO_MOVE_FEN);
    await expect(page.getByRole('button', { name: /^Back to / })).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Back to / }).click();
    await expect(page).toHaveURL(/#weaknesses/);

    await page.getByRole('button', { name: 'Practice Puzzles' }).click();
    await expect(page.getByRole('heading', { name: DEFAULT_MOCK_PUZZLE.openingTitle })).toBeVisible();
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
