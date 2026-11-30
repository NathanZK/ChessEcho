import { expect, type Page } from '@playwright/test';
import { playSanMove } from '../support/practiceDom';
import { E2E_USERNAME, observe, observeWhere, pending, populated } from '../support/journeyEnv';

/*
 * The happy path of each journey that the real backend also runs (issue #911). One function per tab, called by
 * the journey's own spec with mocks and by the real-backend run with the real stack: the same assertions on both,
 * so the mock contract cannot drift from the real one. Every walk reads what the page received and compares the
 * page to it; none types an expected value, and every list must be populated.
 */

type Account = { id: string; platform: string; username: string };
type Job = { status: string; gamesImported: number; gamesSkipped: number };
type Game = { id: string; whiteUsername: string; blackUsername: string };
type GamePage = { content: Game[]; totalElements: number };
type Ply = { movePlayed: string; evalLoss?: number | null };
type GameAnalysis = { analysisStatus: string; plies: Ply[] };
type Cluster = { clusterId: string; clusterType: 'STRUCTURAL' | 'DYNAMIC' };
type Puzzle = { puzzleId: string; fen: string; targetMove: string };

/** A mistake is a loss of at least this many pawns (J04, flowchart: Mistake 0.80). */
const MISTAKE_LOSS = 0.8;

/** J05 Import: connect the Chess.com account, import its games, and see the import finish. Starts signed in, with no account. */
export async function walkImport(page: Page): Promise<void> {
  await page.goto('/#import', { waitUntil: 'domcontentloaded' });

  // 1. Connect the account: the backend answers with the account the page then uses.
  await page.getByLabel('Chess.com Username').fill(E2E_USERNAME);
  const connected = observe<Account>(page, /\/api\/accounts$/, 'POST');
  await page.getByRole('button', { name: /Connect Chess\.com account/i }).click();
  const account = (await connected).data;
  expect(account.id, 'the connected account has an id').toBeTruthy();
  expect(account.username.toLowerCase()).toBe(E2E_USERNAME);

  // 2. Start the import: the request names the connected account by id, never a typed username.
  const requested = page.waitForRequest((r) => /\/api\/games\/import$/.test(r.url()) && r.method() === 'POST');
  const finished = observeWhere<Job>(page, /\/api\/jobs\/[^/]+$/, (job) => ['COMPLETED', 'FAILED'].includes(job.status));
  await page.getByRole('button', { name: /Start Import/i }).click();
  expect((await requested).postDataJSON().accountId, 'import is requested for the connected account').toBe(account.id);

  // 3. The job finishes with games, and the page says so.
  const job = await finished;
  expect(job.status, 'import job').toBe('COMPLETED');
  expect(job.gamesImported + job.gamesSkipped, 'games imported').toBeGreaterThan(0);
  await expect(page.getByText('Import Completed Successfully!')).toBeVisible();

  // The decided journey (flowchart 2.5), not built yet: each waits here and must fail until then.
  await pending('"Fetch weaknesses" after an import (F61)', async () => {
    await expect(page.getByRole('button', { name: 'Fetch weaknesses' })).toBeVisible({ timeout: 3_000 });
  });
  await pending('the connected account as fixed text, and plain status words (F65, F69)', async () => {
    await expect(page.getByRole('textbox', { name: 'Chess.com Username' })).toHaveCount(0, { timeout: 3_000 });
    await expect(page.getByText('Import finished')).toBeVisible({ timeout: 3_000 });
  });
}

/** J04 My Games: the list is the backend's, and analysing one game shows its mistakes. Starts signed in with games imported. */
export async function walkMyGames(page: Page): Promise<void> {
  const listed = observe<GamePage>(page, /\/api\/games(\?.*)?$/);
  await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'My Games' })).toBeVisible();

  // 1. The list is populated, and the page shows what the backend returned.
  const games = (await listed).data;
  populated(games.content, 'games');
  expect(games.totalElements, 'the backend total').toBeGreaterThanOrEqual(games.content.length);
  await expect(page.getByText(games.content[0].blackUsername).first()).toBeVisible();

  // The decided journey (flowchart 2.4), not built yet: each waits here and must fail until then.
  await pending('every game is a shared board card (F85, F109)', async () => {
    await expect(page.locator('[data-testid="board-card"]')).toHaveCount(games.content.length, { timeout: 3_000 });
  });
  await pending('no engine name on My Games (F46)', async () => {
    await expect(page.getByText(/Stockfish/i)).toHaveCount(0, { timeout: 3_000 });
  });

  // 2. Analyse the first game: the analysis is populated and has at least one mistake, which the page shows.
  const analysed = observe<GameAnalysis>(page, /\/api\/games\/[^/]+\/analyze$/, 'POST');
  await page.getByRole('button', { name: /Analyze/i }).first().click();
  await pending('analysis opens at once with progress, "Analysing your game…" (F48; backend #889)', async () => {
    await expect(page.getByText(/Analysing your game…/)).toBeVisible({ timeout: 2_000 });
  });
  const analysis = (await analysed).data;
  expect(analysis.analysisStatus, 'analysis status').toBe('COMPLETE');
  populated(analysis.plies, 'analysed moves');
  const mistakes = analysis.plies.filter((p) => (p.evalLoss ?? 0) >= MISTAKE_LOSS);
  populated(mistakes, 'mistakes in the analysed game');
  await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
  await expect(page.getByText(mistakes[0].movePlayed).first()).toBeVisible();
}

/**
 * J01 Weakness Library (the decided design, flowchart 2.1): one ranked list of both types, loaded when the page
 * opens, and Practice opens the queue scoped to the weakness. Starts signed in with clusters built.
 */
export async function walkLibrary(page: Page): Promise<void> {
  const listed = observe<Cluster[]>(page, /\/api\/weaknesses\/recurring\?/);
  await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: /Recurring Weakness Library/i })).toBeVisible();

  // 1. One list, both types, populated, one card for each cluster the backend returned.
  const clusters = (await listed).data;
  populated(clusters, 'clusters');
  expect(new Set(clusters.map((c) => c.clusterType)), 'cluster types in the list').toEqual(new Set(['STRUCTURAL', 'DYNAMIC']));
  await expect(page.locator('[data-testid="weakness-cluster-card"]')).toHaveCount(clusters.length);

  // 2. Practice sends the cluster id, so the queue is the weakness's own.
  const scoped = page.waitForRequest((r) => /\/api\/puzzles\?/.test(r.url()) && r.url().includes(`clusterId=${clusters[0].clusterId}`));
  await page.locator('[data-testid="weakness-cluster-card"]').first().getByRole('button', { name: /^Practice$/ }).click();
  await scoped;
}

/** J02 Practice Puzzles: the first puzzle is the backend's, solving it is recorded, and a reload keeps the place. */
export async function walkPractice(page: Page): Promise<void> {
  const loaded = observe<Puzzle[]>(page, /\/api\/puzzles(\?.*)?$/);
  const before = observe<{ solvedCount: number }>(page, /\/api\/puzzles\/[^/]+\/attempt-count/);
  await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

  // 1. The queue is populated and its first puzzle is on the board.
  const puzzles = (await loaded).data;
  populated(puzzles, 'practice puzzles');
  const puzzle = puzzles[0];
  const board = page.locator('[data-testid="practice-board-area"]');
  await expect(board).toHaveAttribute('data-puzzle-id', puzzle.puzzleId);

  // The decided journey (flowchart 2.2), not built yet: each waits here and must fail until then.
  await pending('the puzzle is labelled with its weakness type and rank (J02 step 1; backend #888)', async () => {
    await expect(page.getByText(/(Structural|Dynamic) weakness \d+/)).toBeVisible({ timeout: 3_000 });
  });
  await pending('no engine name or depth while solving (J02 step 1)', async () => {
    await expect(page.getByText(/Stockfish|depth \d+/i)).toHaveCount(0, { timeout: 3_000 });
  });
  const solvedBefore = (await before).data.solvedCount;

  // 2. Play the target move: the backend accepts it and its solved count goes up by one.
  const after = observeWhere<{ solvedCount: number }>(
    page,
    /\/api\/puzzles\/[^/]+\/attempt-count/,
    (counts) => counts.solvedCount === solvedBefore + 1
  );
  await playSanMove(page, puzzle.fen, puzzle.targetMove);
  expect((await after).solvedCount, 'solved count recorded by the backend').toBe(solvedBefore + 1);
  await pending('the solve time is shown, "Solved in …" (F126; backend #906)', async () => {
    await expect(page.getByText(/Solved in \d+/)).toBeVisible({ timeout: 3_000 });
  });

  // 3. A reload returns to the same puzzle.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(board).toHaveAttribute('data-puzzle-id', puzzle.puzzleId);
}
