import { expect, type Page } from '@playwright/test';
import { playSanMove } from '../support/practiceDom';
import { E2E_USERNAME, REAL, checkpoint, observe, observeWhere, populated, read } from '../support/journeyEnv';

/*
 * The happy path of each journey that the real backend also runs (issue #911). One function per tab, called by
 * the journey's own spec with mocks and by the real-backend run with the real stack: the same assertions on both,
 * so the mock contract cannot drift from the real one. Every walk reads what the page received and compares the
 * page to it; none types an expected value, and every list must be populated.
 */

type Account = { id: string; platform: string; username: string };
type Job = { status: string; gamesImported: number; gamesSkipped: number; fromDate?: string | null; toDate?: string | null };
type Game = {
  id: string;
  platformGameId: string;
  whiteUsername: string;
  blackUsername: string;
  result?: string | null;
  pgn: string;
  playedAt?: string | null;
  analysisStatus?: string;
};
type GamePage = { content: Game[]; totalElements: number };
type Ply = { plyNumber: number; movePlayed: string; playerColor: string; evalLoss?: number | null };
type GameAnalysis = { gameId: string; analysisStatus: string; blackUsername: string; plies: Ply[] };
type Cluster = { clusterId: string; clusterType: 'STRUCTURAL' | 'DYNAMIC' };
type Members = { positions: { positionId: string }[]; hasNext: boolean };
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

  await checkpoint(page, 'import:configured');

  // 2. Start the import: the request names the connected account by id, never a typed username.
  const requested = page.waitForRequest((r) => /\/api\/games\/import$/.test(r.url()) && r.method() === 'POST');
  const finished = observeWhere<Job>(page, /\/api\/jobs\/[^/]+$/, (job) => ['COMPLETED', 'FAILED'].includes(job.status));
  await page.getByRole('button', { name: /Start Import/i }).click();
  expect((await requested).postDataJSON().accountId, 'import is requested for the connected account').toBe(account.id);

  // 3. The job finishes with games, and the page says so.
  const job = await finished;
  expect(job.status, 'import job').toBe('COMPLETED');
  expect(job.gamesImported + job.gamesSkipped, 'games imported').toBeGreaterThan(0);
  await expect(page.getByText('Import finished')).toBeVisible();
  for (const [label, count] of [['Imported', job.gamesImported], ['Already imported', job.gamesSkipped]] as const) {
    const tile = page.getByText(label, { exact: true }).locator('..');
    await expect(tile.locator('[data-mono]'), `${label} on the page`).toHaveText(count.toLocaleString('en-US'));
  }
  const stored = await read<GamePage>(page, `/games?accountId=${account.id}`);
  populated(stored.content, 'games the backend lists');
  expect(stored.totalElements, 'every listed game is in this one page').toBe(stored.content.length);
  // The job counts the games of its period; the account may also hold older ones from an earlier import.
  const inPeriod = stored.content.filter((game) => {
    const month = (game.playedAt ?? '').slice(0, 7);
    return (!job.fromDate || month >= job.fromDate.slice(0, 7)) && (!job.toDate || month <= job.toDate.slice(0, 7));
  });
  expect(inPeriod.length, 'games the backend lists for the period, as counted by the page').toBe(job.gamesImported + job.gamesSkipped);

  // 4. The one next step, and the connected account as fixed text (flowchart 2.5).
  await expect(page.getByRole('button', { name: 'Fetch weaknesses' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Chess.com Username' })).toHaveCount(0);
}

/** J04 My Games: the list is the backend's, and analysing one game shows its mistakes. Starts signed in with games imported. */
export async function walkMyGames(page: Page): Promise<void> {
  const listed = observe<GamePage>(page, /\/api\/games(\?.*)?$/);
  await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'My Games' })).toBeVisible();

  // 1. The list is populated, and the page shows what the backend returned.
  const games = (await listed).data;
  populated(games.content, 'games');
  // The archive fits one page, so the cards are the backend's whole total.
  expect(games.totalElements, 'the backend total').toBe(games.content.length);

  // 2. Every game is a shared board card, and the result is the account's own, as the backend sent it (#889).
  const cards = page.locator('[data-testid="board-card"]');
  await expect(cards).toHaveCount(games.content.length);
  for (const [index, game] of games.content.entries()) {
    await expect(cards.nth(index)).toContainText(`${game.whiteUsername} vs ${game.blackUsername}`);
    const gameNumber = game.platformGameId.match(/(\d+)\D*$/)?.[1];
    expect(gameNumber, 'the stored game url names a game').toBeTruthy();
    await expect(cards.nth(index).getByRole('link', { name: 'View game' })).toHaveAttribute('href', new RegExp(`/${gameNumber}(\\D|$)`));
  }
  await expect(page.getByText(/Stockfish/i)).toHaveCount(0);
  const first = games.content[0];
  if (first.result) {
    const words = first.result.charAt(0).toUpperCase() + first.result.slice(1).toLowerCase();
    await expect(cards.first()).toContainText(words);
  }
  // A game you lost as Black is a loss, not White's "1-0" read as a win. The real archive has such games.
  const lostAsBlack = games.content.findIndex(
    (g) => g.blackUsername.toLowerCase() === E2E_USERNAME && g.pgn.includes('[Result "1-0"]')
  );
  if (REAL) expect(lostAsBlack, 'a game lost as Black in the real list').toBeGreaterThanOrEqual(0);
  if (lostAsBlack >= 0) {
    await expect(cards.nth(lostAsBlack)).toContainText('Loss');
    await expect(cards.nth(lostAsBlack)).not.toContainText(/\bWin\b/);
  }

  // 3. Analyse the first game: the page opens at once, and the stored analysis it reads ends with every move.
  // The start's answer or a later stored read, whichever first has every move.
  const analysed = page
    .waitForResponse(
      async (r) =>
        /\/api\/games\/[^/]+\/(analyze|analysis)$/.test(r.url()) &&
        r.ok() &&
        ((await r.json().catch(() => null)) as GameAnalysis | null)?.analysisStatus === 'ANALYZED',
      { timeout: 120_000 }
    )
    .then(async (r) => (await r.json()) as GameAnalysis);
  // A game the backend has not fully analysed: the page asks for its analysis and shows its progress at once (J04).
  // There always is one: an account analysis covers only positions reached five times or more, so a game's later,
  // unique positions stay unanalysed until the game itself is analysed.
  // The start is held until the progress has been seen, so the check never depends on how fast the engine is.
  const target = games.content.findIndex((g) => !['ANALYZED', 'WAITING', 'IN_PROGRESS'].includes(g.analysisStatus ?? ''));
  expect(target, 'a game not analysed yet').toBeGreaterThanOrEqual(0);
  const targetId = games.content[target].id;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const startUrl = new RegExp(`/api/games/${targetId}/analyze$`);
  await page.route(startUrl, async (route) => {
    await held;
    await route.fallback();
  });
  const requested = page.waitForRequest((r) => startUrl.test(r.url()) && r.method() === 'POST');
  await cards.nth(target).getByRole('button', { name: /^(Analyze|Continue analysis)$/ }).click();
  await requested;
  // While the start is held the page says exactly this; the "n of m moves" words and the bar that follow depend on
  // the real engine's speed, so j04's mocked step 3 pins them.
  await expect(page.getByRole('status').filter({ hasText: /^Analysing your game…$/ })).toBeVisible();
  release();
  await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
  const analysis = await analysed;
  populated(analysis.plies, 'analysed moves');
  const side = analysis.blackUsername.toLowerCase() === E2E_USERNAME ? 'BLACK' : 'WHITE';
  const mistakes = analysis.plies.filter((p) => p.playerColor === side && (p.evalLoss ?? 0) >= MISTAKE_LOSS);
  populated(mistakes, 'your mistakes in the analysed game');
  const stored = await read<GameAnalysis>(page, `/games/${analysis.gameId}/analysis`);
  expect(stored.plies.filter((p) => p.playerColor === side && (p.evalLoss ?? 0) >= MISTAKE_LOSS)).toEqual(mistakes);
  const listedMoves = page.locator('[data-testid="analysis-ply"]');
  await expect(listedMoves).toHaveCount(mistakes.length);
  for (const [index, mistake] of mistakes.entries()) {
    await expect(listedMoves.nth(index)).toContainText(`#${mistake.plyNumber} ${mistake.movePlayed}`);
  }

  await checkpoint(page, 'my-games:analysis-ready');

  // 4. A reload keeps the state: the card says what the backend now stores for that game.
  const relisted = observe<GamePage>(page, /\/api\/games(\?.*)?$/);
  await page.goto('about:blank');
  await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
  const after = (await relisted).data.content;
  const index = after.findIndex((g) => g.id === analysis.gameId);
  expect(index, 'the analysed game is still listed').toBeGreaterThanOrEqual(0);
  if (REAL) expect(after[index].analysisStatus).toBe('ANALYZED');
  const offered = after[index].analysisStatus === 'ANALYZED' ? 'View analysis' : 'Analyze';
  await expect(cards.nth(index).getByRole('button', { name: offered, exact: true })).toBeVisible();
}

/**
 * J01 Weakness Library (the decided design, flowchart 2.1): one ranked list of both types, loaded when the page
 * opens, and Practice opens the queue scoped to the weakness. Starts signed in with clusters built.
 */
export async function walkLibrary(page: Page): Promise<void> {
  let listed: Promise<{ data: Cluster[] }> = observe<Cluster[]>(page, /\/api\/weaknesses\/recurring\?/);
  const freshness = observe<{ built: boolean }>(page, /\/api\/weaknesses\/recurring\/freshness/);
  await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: /Recurring Weakness Library/i })).toBeVisible();

  // 1. Build the clusters from the page when none exist yet. Clusters belong to the Chess.com account, so a
  // second run on one database finds them built and the page offers no build.
  if (!(await freshness).data.built) {
    await listed;
    await checkpoint(page, 'library:unbuilt');
    const finished = observeWhere<Job>(page, /\/api\/weaknesses\/recurring\/jobs\/[^/?]+$/, (job) =>
      ['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status)
    );
    listed = observeWhere<Cluster[]>(page, /\/api\/weaknesses\/recurring\?/, (list) => list.length > 0).then((data) => ({ data }));
    await page.getByRole('button', { name: 'Build clusters' }).click();
    expect((await finished).status, 'cluster build job').toBe('COMPLETED');
  }

  // 2. One list, both types, populated, one card for each cluster the backend returned, in its order.
  const clusters = (await listed).data;
  populated(clusters, 'clusters');
  expect(new Set(clusters.map((c) => c.clusterType)), 'cluster types in the list').toEqual(new Set(['STRUCTURAL', 'DYNAMIC']));
  const clusterCards = page.locator('[data-testid="weakness-cluster-card"]');
  await expect(clusterCards).toHaveCount(clusters.length);
  expect(await clusterCards.evaluateAll((els) => els.map((el) => el.getAttribute('data-cluster-id')))).toEqual(
    clusters.map((c) => c.clusterId)
  );

  // 3. The variations are the backend's positions for that cluster.
  const members = observe<Members>(page, new RegExp(`/api/weaknesses/recurring/${clusters[0].clusterId}/positions`));
  await clusterCards.first().getByRole('button', { name: /See variations/i }).click();
  const { positions, hasNext } = (await members).data;
  populated(positions, 'cluster positions');
  expect(hasNext, 'the cluster fits one page').toBe(false);
  const variations = page.getByRole('dialog').locator('[data-variation-id]');
  await expect(variations).toHaveCount(positions.length);
  expect(await variations.evaluateAll((els) => els.map((el) => el.getAttribute('data-variation-id')))).toEqual(
    positions.map((p) => p.positionId)
  );
  await checkpoint(page, 'library:variations-open');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await checkpoint(page, 'library:ranked-list');

  // 4. Practice sends the cluster id, so the queue is the weakness's own.
  const scoped = page.waitForRequest((r) => /\/api\/puzzles\?/.test(r.url()) && r.url().includes(`clusterId=${clusters[0].clusterId}`));
  await clusterCards.first().getByRole('button', { name: /^Practice$/ }).click();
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

  await expect(page.getByText(/(Structural|Dynamic) weakness \d+/)).toBeVisible();
  await expect(page.getByText(/Stockfish|depth \d+/i)).toHaveCount(0);
  const solvedBefore = (await before).data.solvedCount;
  expect(solvedBefore, 'a new user has solved nothing').toBe(0);

  await checkpoint(page, 'practice:puzzle-ready');

  // 2. Play the target move: the backend accepts it and its solved count goes up by one.
  const after = observeWhere<{ solvedCount: number }>(
    page,
    /\/api\/puzzles\/[^/]+\/attempt-count/,
    (counts) => counts.solvedCount === solvedBefore + 1
  );
  await playSanMove(page, puzzle.fen, puzzle.targetMove);
  expect((await after).solvedCount, 'solved count recorded by the backend').toBe(solvedBefore + 1);
  await expect(page.getByText(/Solved in \d+/)).toBeVisible();

  await checkpoint(page, 'practice:solved');

  // 3. A reload returns to the same puzzle.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(board).toHaveAttribute('data-puzzle-id', puzzle.puzzleId);
}
