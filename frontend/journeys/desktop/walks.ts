import { expect, type Page, type Response } from '@playwright/test';
import { Chess } from 'chess.js';
import { observe, populated, read } from '../support/journeyEnv';
import { deriveMoveSquares } from '../support/practiceDom';

/*
 * The journeys that have no real-backend walk in journeys/happy (J03, J06 to J09, J13), walked in the desktop
 * application with its real backend and real engine. The rules are those of journeys/happy/walks.ts: a walk never
 * types a value it expects; it reads what the backend answered and compares the page to it, and every list must be
 * populated. Positions are entered with the application's own sample chips, moves come from the application's own
 * engine, and each walk ends by checking the state the journey is about, read back from the backend.
 *
 * Unlike the shared walks, these move between pages as a person does, with the header, so the page is not loaded
 * anew at each step.
 */

type Side = 'WHITE' | 'BLACK';
type Account = { id: string; username: string };
type Candidate = { move: string; resultingFen: string; evalCp?: number | null; evalLoss?: number | null };
type Continuation = { fen: string; candidates: Candidate[] };
type Evaluation = { fen: string; move: string; bestMove: string; evalCp: number | null; evalLoss: number; acceptable: boolean };
type Attempt = { puzzleId: string; mode: string; elapsedMs?: number; outcome: string; solved: boolean; positionId?: string; fen?: string; playerColor?: Side; accountId?: string };
type Counts = { solvedCount: number; failedCount: number };
type Puzzle = { puzzleId: string; positionId?: string; fen: string; playerColor: Side; targetMove: string };
type AnalysisStatus = { state: string; positionsAnalysed?: number; positionsTotal?: number; newGamesSinceAnalysis?: number };
type Weakness = {
  positionId: string;
  fen: string;
  playerColor?: Side;
  bestMove?: string;
  timesReached: number;
  mistakeCount: number;
  practicalEvidence?: { candidateGames: number } | null;
};
type Decision = { id: string; fen: string; decisionTimeMs: number; opponentUsername: string | null; chessComUrl?: string | null; severity: string; timeControl: string };
type DecisionPage = { content: Decision[]; hasNext: boolean };
type SimilarResult = { positionId: string; fen: string };
type Similar = { queryFen: string; dynamicSimilarityApplied: boolean; fallbackReason: string | null; queryTokensSource?: string | null; preparationState?: string | null; results: SimilarResult[] };
type Progress = { rateBefore: number | null; rateNow: number | null; trend: string; gamesBefore: number; gamesAfter: number };
type ClusterRow = Progress & { clusterId: string; clusterType: 'STRUCTURAL' | 'DYNAMIC'; rank: number; headlineBand: string | null };
type PositionRow = Progress & { positionId: string; playerColor: Side; fen: string; headlineBand: string };
type PositionRows = { positions: PositionRow[]; hasNext: boolean };
type ClusterGraph = { clusterId: string; baseline: { games: number } | null; points: unknown[] };

/** The engine works at its real depth here; an answer may take longer than the shared walks allow for. */
const ENGINE_TIMEOUT = 120_000;

const board = (page: Page) => page.locator('[data-testid="practice-board-area"]');
// Only the cards on show: a page that practice was opened from stays in the document, hidden, to be returned to.
const cards = (page: Page) => page.locator('[data-testid="board-card"]').filter({ visible: true });
const attempts = (page: Page) => page.getByRole('region', { name: 'Your puzzle attempts' });
/** Placement, side to move, castling and en passant: the position, without the move counters a page may reset. */
const position = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');

async function boardFen(page: Page): Promise<string> {
  await expect(board(page)).toHaveAttribute('data-board-fen', /\S+ [wb] /);
  return (await board(page).getAttribute('data-board-fen')) ?? '';
}

async function expectBoardAt(page: Page, fen: string, what: string): Promise<void> {
  await expect.poll(async () => position(await boardFen(page)), { message: what, timeout: ENGINE_TIMEOUT }).toBe(position(fen));
}

/** A move as the page writes it. The engine names its moves in coordinates ("g1f3"). */
function toSan(fen: string, move: string): string {
  const coordinates = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(move);
  return coordinates ? new Chess(fen).move({ from: coordinates[1], to: coordinates[2], promotion: coordinates[3] }).san : move;
}

function fenAfter(fen: string, san: string): string {
  const game = new Chess(fen);
  game.move(san);
  return game.fen();
}

/**
 * Plays a move on the practice board by clicking its squares. Scoped to that board: the page a practice view was
 * opened from stays mounted behind it, with boards of its own.
 */
async function play(page: Page, fen: string, san: string): Promise<void> {
  const { from, to } = deriveMoveSquares(fen, san);
  await board(page).locator(`[data-square="${from}"]`).click();
  await page.waitForTimeout(60);
  await board(page).locator(`[data-square="${to}"]`).click();
}

async function openTab(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name, exact: true }).click();
}

async function openTool(page: Page, name: RegExp): Promise<void> {
  await page.getByRole('button', { name: /Explore \/ Tools/i }).first().click();
  await page.getByRole('menuitem', { name }).click();
}

async function connectedAccount(page: Page): Promise<Account> {
  const accounts = await read<Account[]>(page, '/accounts');
  populated(accounts, 'connected accounts');
  return accounts[0];
}

/** The engine's candidate moves for a position, best first, each with a real evaluation. */
async function engineCandidates(page: Page, fen: string): Promise<Candidate[]> {
  const answer = await read<Continuation>(page, `/puzzles/continuation?fen=${encodeURIComponent(fen)}&mode=ENGINE`);
  populated(answer.candidates, 'engine candidates');
  for (const candidate of answer.candidates) expect(typeof candidate.evalCp, `an engine evaluation for ${candidate.move}`).toBe('number');
  return answer.candidates;
}

/** The engine's verdict on the next move played from `fen`, as the page receives it. Call before playing. */
function nextVerdict(page: Page, fen: string): Promise<Evaluation> {
  return page
    .waitForResponse(
      (r) => /\/api\/puzzles\/evaluate-move\?/.test(r.url()) && r.ok() && position(new URL(r.url()).searchParams.get('fen') ?? '') === position(fen),
      { timeout: ENGINE_TIMEOUT }
    )
    .then(async (r) => (await r.json()) as Evaluation);
}

/** The next answer the page stores, as the backend accepted it. Call before playing. */
function nextStoredAttempt(page: Page): Promise<Attempt> {
  return page
    .waitForResponse((r) => /\/api\/puzzles\/attempt$/.test(r.url()) && r.request().method() === 'POST', { timeout: ENGINE_TIMEOUT })
    .then(async (r) => {
      expect(r.status(), 'the backend stored the answer').toBeLessThan(300);
      // What the page sent names the position; what the backend answered is what it stored.
      return { ...(r.request().postDataJSON() as Attempt), ...((await r.json()) as Partial<Attempt>) };
    });
}

/**
 * The counts the backend holds for the position an answer named: the practice history itself. An answer to a stored
 * position names it by id and leaves the colour out; it is the side to move in `fen`, the position answered.
 */
function storedCounts(page: Page, attempt: Attempt, fen: string): Promise<Counts> {
  const playerColor = attempt.playerColor ?? (fen.split(' ')[1] === 'w' ? 'WHITE' : 'BLACK');
  const query = attempt.positionId
    ? `/puzzles/${attempt.positionId}/attempt-count?${new URLSearchParams({ accountId: attempt.accountId ?? '', playerColor })}`
    : `/puzzles/attempt-count?${new URLSearchParams({ fen: attempt.fen ?? fen, playerColor })}`;
  return read<Counts>(page, query);
}

/** The Failed and Solved counts on the page, once they have loaded. */
async function shownCounts(page: Page): Promise<Counts> {
  await expect(attempts(page)).toContainText(/Failed: \d+\s*Solved: \d+/);
  const [, failed, solved] = /Failed: (\d+)\s*Solved: (\d+)/.exec((await attempts(page).textContent()) ?? '') ?? [];
  return { failedCount: Number(failed), solvedCount: Number(solved) };
}

/** The engine's best move for a position, in the page's notation. */
async function engineBest(page: Page, fen: string): Promise<string> {
  return toSan(fen, (await engineCandidates(page, fen))[0].move);
}

/**
 * Solves the position on the practice board and checks the answer became practice history: the backend stored it as
 * solved, its own count went up by one, and the page shows that count.
 *
 * The first move is `first` (a move the backend recommends) or the engine's best. A position with a forcing line is
 * solved only when the whole line is played (flowchart 2.3, "Moves-left counter"): the opponent's forced replies are
 * played by the page, and each of your further moves is again the engine's best.
 */
async function solveAndExpectStored(page: Page, first?: string): Promise<Attempt> {
  const start = await boardFen(page);
  const before = await shownCounts(page);
  const stored = nextStoredAttempt(page);
  let move = first;
  for (let played = 1, solved = false; !solved; played += 1) {
    expect(played, 'your moves in the forcing line').toBeLessThanOrEqual(8);
    const fen = await boardFen(page);
    await play(page, fen, move ?? (await engineBest(page, fen)));
    move = undefined;
    // Either the puzzle is solved, or the page has played the forced reply and it is your move again.
    await expect
      .poll(
        async () => {
          const status = await board(page).getAttribute('data-feedback-status');
          const now = (await board(page).getAttribute('data-board-fen')) ?? '';
          if (status === 'IDLE' && (now === fen || now.split(' ')[1] !== start.split(' ')[1])) return 'EVALUATING';
          return status;
        },
        { message: 'the move is accepted', timeout: ENGINE_TIMEOUT }
      )
      .toMatch(/^(CORRECT|IDLE)$/);
    solved = (await board(page).getAttribute('data-feedback-status')) === 'CORRECT';
  }
  const attempt = await stored;
  expect(attempt.solved, 'stored as solved').toBe(true);
  const after = await storedCounts(page, attempt, start);
  expect(after, "the backend's counts after the solve").toEqual({ ...after, solvedCount: before.solvedCount + 1, failedCount: before.failedCount });
  await expect(attempts(page)).toContainText(`Solved: ${after.solvedCount}`);
  return attempt;
}

/**
 * J09, first half (flowchart 2.5 "Where analysis starts"): "Analyze my games" on Exact-Position Analysis analyses the
 * account with the real engine, says how far it is, and the positions appear. Starts with games imported and the
 * account not analysed. Answers how long the analysis took and how many positions it covered.
 */
export async function walkAnalyseMyGames(page: Page, whileRunning: () => void = () => {}): Promise<{ elapsedMs: number; positions: number }> {
  await openTool(page, /^Exact-Position Analysis$/i);
  await expect(page).toHaveURL(/#weakness-analysis/);
  await expect(page.getByRole('heading', { name: /Exact-Position Analysis/i })).toBeVisible();

  // 1. Not analysed yet: the page says so and offers the one button.
  const account = await connectedAccount(page);
  const before = await read<AnalysisStatus>(page, `/analysis/status?accountId=${account.id}`);
  expect(before.state, 'the account before the analysis').toBe('NOT_ANALYSED');
  await expect(page.getByText("Your games haven't been analysed yet.")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);

  // 2. Start it: the page reads the progress from the server and says it in the agreed words.
  // The total grows while the server finds positions, so the largest one it reported is the number analysed.
  let positions = 0;
  const statusOf = async (r: Response) => {
    if (!/\/api\/analysis\/(status\?|start$)/.test(r.url()) || !r.ok()) return null;
    const status = (await r.json().catch(() => null)) as AnalysisStatus | null;
    positions = Math.max(positions, status?.positionsTotal ?? 0);
    return status;
  };
  const finished = page.waitForResponse(async (r) => (await statusOf(r))?.state === 'ANALYSED', { timeout: 840_000 }).then(async (r) => (await r.json()) as AnalysisStatus);
  const running = page.waitForResponse(async (r) => (await statusOf(r))?.state === 'RUNNING', { timeout: 60_000 });
  const started = Date.now();
  await page.getByRole('button', { name: 'Analyze my games' }).click();
  await running;
  await expect(page.getByRole('status').filter({ hasText: /^Analysing your games… \d+ of \d+ positions$/ })).toBeVisible();
  whileRunning();

  // 3. It finishes, and the positions it found are listed without a reload.
  const done = await finished;
  expect(positions, 'positions the server analysed').toBeGreaterThan(0);
  const elapsedMs = Date.now() - started;
  expect(done.newGamesSinceAnalysis ?? 0, 'games left unanalysed').toBe(0);
  await expect(page.getByText(/Analysing your games…/)).toHaveCount(0);
  await expect(cards(page).first()).toBeVisible();
  return { elapsedMs, positions };
}

/**
 * J03 Line exploration (flowchart 2.3): solve a puzzle, explore the line with ChessProbe and alone, and leave.
 * ChessProbe's reply is one of the real engine's candidates, a move of your own gets the real engine's verdict and the
 * evaluation bar follows it, and exploring adds nothing to the practice history. Starts with clusters built.
 */
export async function walkExploration(page: Page): Promise<void> {
  // Every continuation the page receives, by position: what ChessProbe's replies are checked against.
  const continuations = new Map<string, Candidate[]>();
  const keep = async (response: Response) => {
    if (!/\/api\/puzzles\/continuation\?/.test(response.url()) || !response.ok()) return;
    const body = (await response.json().catch(() => null)) as Continuation | null;
    if (body?.candidates) continuations.set(position(new URL(response.url()).searchParams.get('fen') ?? ''), body.candidates);
  };
  page.on('response', keep);
  try {
    const loaded = observe<Puzzle[]>(page, /\/api\/puzzles(\?.*)?$/);
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    const puzzles = (await loaded).data;
    populated(puzzles, 'practice puzzles');
    await expect(board(page)).toHaveAttribute('data-puzzle-id', /.+/);
    const shown = await board(page).getAttribute('data-puzzle-id');
    const puzzle = puzzles.find((candidate) => candidate.puzzleId === shown);
    if (!puzzle) throw new Error(`The puzzle on the board (${shown}) is not one the backend listed.`);

    // 1. Solve it: the way into exploration.
    const solved = await solveAndExpectStored(page, puzzle.targetMove);
    const afterSolve = await storedCounts(page, solved, puzzle.fen);

    // 2. vs ChessProbe: the reply is one of the engine's candidates for the position, written in SAN, and is played.
    const afterTarget = fenAfter(puzzle.fen, puzzle.targetMove);
    await page.getByRole('button', { name: /Continue Exploration →/i }).click();
    await page.getByRole('button', { name: /vs ChessProbe/i }).first().click();
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'EXPLORING');
    const reply = page.getByText(/ChessProbe played/i);
    await expect(reply).toBeVisible({ timeout: ENGINE_TIMEOUT });
    const replySan = ((await reply.locator('[data-mono]').first().textContent()) ?? '').trim();
    await expect.poll(() => continuations.has(position(afterTarget)), { message: 'the page asked the engine for replies' }).toBe(true);
    const replies = continuations.get(position(afterTarget)) ?? [];
    populated(replies, "the engine's replies");
    const chosen = replies.find((candidate) => toSan(afterTarget, candidate.move) === replySan);
    expect(chosen, `"${replySan}" is one of the engine's replies (${replies.map((c) => toSan(afterTarget, c.move)).join(', ')})`).toBeTruthy();
    expect(typeof chosen?.evalCp, "the reply's engine evaluation").toBe('number');
    const yourTurn = fenAfter(afterTarget, replySan);
    await expectBoardAt(page, yourTurn, "the board after ChessProbe's reply");
    await expect(page.getByText(/\b[a-h][1-8][a-h][1-8]\b/), 'no move in coordinates').toHaveCount(0);

    // 3. Play Both Sides keeps the position; a move of your own gets the engine's verdict, in the agreed words, and
    //    the evaluation bar shows that verdict's evaluation.
    await page.getByRole('button', { name: /Play Both Sides/i }).first().click();
    await expect(page.locator('[data-testid="play-both-sides-badge"]')).toBeVisible();
    await expectBoardAt(page, yourTurn, 'the position after switching mode');
    const mine = await engineBest(page, yourTurn);
    const verdict = nextVerdict(page, yourTurn);
    await play(page, yourTurn, mine);
    const evaluation = await verdict;
    expect(evaluation.acceptable, `the engine accepts its own best move ${mine}`).toBe(true);
    expect(typeof evaluation.evalCp, 'a real evaluation of the move').toBe('number');
    const afterMine = fenAfter(yourTurn, mine);
    await expectBoardAt(page, afterMine, 'the board after your move');
    await expect(
      page.getByText(mine === evaluation.bestMove ? 'Best move. No evaluation loss.' : `Good move. It loses ${evaluation.evalLoss.toFixed(2)} pawns compared with the best move`)
    ).toBeVisible();
    // The bar is from White's side; the verdict is from the side that moved.
    const whitePawns = ((evaluation.evalCp ?? 0) * (yourTurn.split(' ')[1] === 'w' ? 1 : -1)) / 100;
    await expect(page.locator('[data-testid="eval-bar"] [data-mono]')).toHaveText(`${whitePawns >= 0 ? '+' : ''}${whitePawns.toFixed(2)}`);
    // Nobody replies in this mode.
    await page.waitForTimeout(1_500);
    await expectBoardAt(page, afterMine, 'the board, with no reply in Play Both Sides');

    // 4. Previous Move steps one move back in this mode.
    await page.getByRole('button', { name: /Previous Move/i }).first().click();
    await expectBoardAt(page, yourTurn, 'the board after Previous Move');

    // 5. Leaving exploration returns to the solved puzzle, and nothing explored became an answer.
    await page.getByTitle('Exit Exploration').click();
    await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT');
    await expect(page.getByRole('button', { name: /Continue Exploration →/i })).toBeVisible();
    expect(await storedCounts(page, solved, puzzle.fen), 'the practice history after exploring').toEqual(afterSolve);
  } finally {
    page.off('response', keep);
  }
}

const bandName = (band: string) => band.charAt(0) + band.slice(1).toLowerCase();
const TREND_WORDS: Record<string, string> = { IMPROVING: 'Improving', STEADY: 'Steady', WORSE: 'Worse', INSUFFICIENT_DATA: 'Too early to tell' };

/** "Blunder rate 40% → 20%" (flowchart 2.6): whole percent for weaknesses, one decimal for exact positions (PO-DEC-23). */
function headline(band: string, row: Progress, decimals: number): string {
  const rate = (value: number | null) => (value === null ? '—' : `${Number(value.toFixed(decimals))}%`);
  return `${bandName(band)} rate ${rate(row.rateBefore)} → ${rate(row.rateNow)}`;
}

/**
 * J13 Progress (flowchart 2.6): the weaknesses and exact positions you have practised, as the backend reports them.
 * Every exact position listed has a solved answer in the stored practice history; a row opens its graph, and Practise
 * opens the practice view and comes back. Starts with at least one puzzle solved.
 */
export async function walkProgress(page: Page): Promise<void> {
  const clustersSeen = observe<ClusterRow[]>(page, /\/api\/progress\/weaknesses\?/);
  const positionsSeen = observe<PositionRows>(page, /\/api\/progress\/positions\?/);
  await openTab(page, 'Progress');
  await expect(page).toHaveURL(/#progress/);

  // 1. One row per practised weakness, in the backend's order, in the agreed words.
  const clusters = (await clustersSeen).data;
  populated(clusters, 'practised weaknesses');
  const rows = page.getByRole('listitem').filter({ hasText: /weakness \d/ });
  await expect(rows).toHaveCount(clusters.length);
  for (const [index, row] of clusters.entries()) {
    await expect(rows.nth(index)).toContainText(`${row.clusterType === 'DYNAMIC' ? 'Dynamic' : 'Structural'} weakness ${row.rank}`);
    if (row.headlineBand) {
      await expect(rows.nth(index)).toContainText(headline(row.headlineBand, row, 0));
      await expect(rows.nth(index)).toContainText(TREND_WORDS[row.trend]);
      const games = row.gamesBefore + row.gamesAfter;
      await expect(rows.nth(index)).toContainText(`${games} ${games === 1 ? 'game' : 'games'}`);
    }
  }

  // 2. The exact positions practised: each is one the stored practice history has a solved answer for.
  const practised = (await positionsSeen).data;
  populated(practised.positions, 'practised positions');
  expect(practised.hasNext, 'the practised positions fit one page').toBe(false);
  const account = await connectedAccount(page);
  const positionRows = page.getByRole('region', { name: 'Exact positions' }).getByRole('listitem');
  await expect(positionRows).toHaveCount(practised.positions.length);
  for (const [index, row] of practised.positions.entries()) {
    await expect(positionRows.nth(index)).toContainText(`As ${row.playerColor === 'WHITE' ? 'White' : 'Black'}`);
    await expect(positionRows.nth(index)).toContainText(row.fen);
    await expect(positionRows.nth(index)).toContainText(headline(row.headlineBand, row, 1));
    const history = await read<Counts>(page, `/puzzles/${row.positionId}/attempt-count?accountId=${account.id}&playerColor=${row.playerColor}`);
    expect(history.solvedCount, `solved answers stored for ${row.fen}`).toBeGreaterThan(0);
  }

  // 3. A weakness row opens its graph, with the baseline the backend measured, and Back returns.
  const graph = observe<ClusterGraph>(page, new RegExp(`/api/progress/weaknesses/${clusters[0].clusterId}\\?`));
  await rows.first().getByRole('button').first().click();
  const measured = (await graph).data;
  expect(measured.clusterId).toBe(clusters[0].clusterId);
  expect(measured.baseline?.games ?? 0, 'games in the baseline').toBe(clusters[0].gamesBefore);
  await expect(page.locator('[data-testid="progress-chart"]')).toBeVisible();
  await page.getByRole('button', { name: 'Back to Progress' }).click();
  await expect(rows).toHaveCount(clusters.length);

  // 4. Practise on an exact position opens that position in the practice view, and Back returns (PO-DEC-30).
  await positionRows.first().getByRole('button', { name: 'Practise' }).click();
  await expect(page).toHaveURL(/#puzzles/);
  await expectBoardAt(page, practised.positions[0].fen, 'the practised position on the board');
  await page.getByRole('button', { name: 'Back to Progress' }).click();
  await expect(page).toHaveURL(/#progress/);
  await expect(rows).toHaveCount(clusters.length);
}

/**
 * J09 Exact-Position Analysis (flowchart 3.4): the positions the backend found, the colour filter asked of the server,
 * and practice of one, which is stored and returns here. Starts with the account analysed.
 */
export async function walkExactPositions(page: Page): Promise<void> {
  const listed = observe<Weakness[]>(page, /\/api\/positions\/weaknesses\?/);
  await openTool(page, /^Exact-Position Analysis$/i);
  await expect(page).toHaveURL(/#weakness-analysis/);
  await expect(page.getByRole('heading', { name: /Exact-Position Analysis/i })).toBeVisible();

  // 1. One card per position the backend returned, with its own figures.
  const weaknesses = (await listed).data;
  populated(weaknesses, 'exact positions');
  await expect(cards(page)).toHaveCount(weaknesses.length);
  for (const [index, weakness] of weaknesses.entries()) {
    await expect(cards(page).nth(index)).toContainText('Exact position');
    await expect(cards(page).nth(index)).toContainText(`(${weakness.mistakeCount} of ${weakness.timesReached})`);
    const games = weakness.practicalEvidence?.candidateGames;
    if (games) await expect(cards(page).nth(index).getByRole('button', { name: `View Games (${games})` })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: /View Progress/i })).toHaveCount(0);

  // 2. The colour filter is the server's: the cards are what it answers for that colour.
  const side = weaknesses[0].playerColor === 'BLACK' ? 'Black' : 'White';
  const narrowed = observe<Weakness[]>(page, new RegExp(`/api/positions/weaknesses\\?.*playerColor=${side.toUpperCase()}`));
  await page.getByRole('button', { name: side, exact: true }).click();
  const oneSide = (await narrowed).data;
  populated(oneSide, `positions as ${side}`);
  for (const weakness of oneSide) expect(weakness.playerColor).toBe(side.toUpperCase());
  await expect(cards(page)).toHaveCount(oneSide.length);

  // 3. Practice opens that position; solving it with the move the backend recommends is stored.
  const target = oneSide[0];
  expect(target.bestMove, 'the recommended move').toBeTruthy();
  await cards(page).first().getByRole('button', { name: 'Practice', exact: true }).click();
  await expect(page).toHaveURL(/#puzzles/);
  await expectBoardAt(page, target.fen, 'the practised position');
  const attempt = await solveAndExpectStored(page, target.bestMove);
  expect(attempt.positionId, 'the answer names the stored position').toBe(target.positionId);

  // 4. Back returns here with the filter and the list kept (F95).
  await page.getByRole('button', { name: 'Back to Exact-Position Analysis' }).click();
  await expect(page).toHaveURL(/#weakness-analysis/);
  await expect(page.getByRole('button', { name: side, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(cards(page)).toHaveCount(oneSide.length);
}

/** One card per decision the backend returned, in its order, with its clock time, opponent and game link. */
async function expectDecisionCards(page: Page, decisions: Decision[]): Promise<void> {
  await expect(cards(page)).toHaveCount(decisions.length);
  for (const [index, decision] of decisions.entries()) {
    const card = cards(page).nth(index);
    await expect(card).toContainText(`${(decision.decisionTimeMs / 1000).toFixed(1)} s`);
    await expect(card).toContainText(`Opponent: ${decision.opponentUsername}`);
    await expect(card).toContainText(bandName(decision.severity));
    // The link leaves the application, so it is read, never followed.
    const link = card.getByRole('link', { name: 'View game' });
    await expect(link).toHaveAttribute('href', decision.chessComUrl ?? /chess\.com/);
    await expect(link).toHaveAttribute('target', '_blank');
  }
}

/**
 * J06 Decision Timing (flowchart 3.1): the long decisions the backend found, the filters asked of the server, practice
 * of one decision against the clock, which is stored with its time, and the return with the filters kept. Starts with
 * games imported.
 */
export async function walkDecisionTiming(page: Page): Promise<void> {
  const listed = observe<DecisionPage>(page, /\/api\/positions\/long-decisions\?/);
  await openTool(page, /^Decision Timing$/i);
  await expect(page).toHaveURL(/#long-decisions/);
  await expect(page.getByRole('heading', { name: 'Decision Timing', level: 2 })).toBeVisible();

  // 1. It opens on all speeds and "Significant and above", and lists what the backend returned for that.
  const opened = await listed;
  const asked = new URL(opened.response.url()).searchParams;
  expect(asked.get('minSeverity')).toBe('SIGNIFICANT');
  expect(asked.get('timeControl'), 'no speed asked for').toBeNull();
  populated(opened.data.content, 'long decisions');
  expect(opened.data.hasNext, 'the decisions fit one page').toBe(false);
  await expectDecisionCards(page, opened.data.content);

  // 2. A speed and "Critical only" are sent to the server together, and the cards are its answer.
  const speed = opened.data.content[0].timeControl;
  const speedName = bandName(speed);
  const bySpeed = observe<DecisionPage>(page, new RegExp(`/api/positions/long-decisions\\?.*timeControl=${speed}`));
  await page.getByRole('button', { name: speedName, exact: true }).click();
  await bySpeed;
  const narrowed = observe<DecisionPage>(page, new RegExp(`/api/positions/long-decisions\\?(?=.*timeControl=${speed})(?=.*minSeverity=CRITICAL)`));
  await page.getByLabel('Severity').selectOption({ label: 'Critical only' });
  const critical = (await narrowed).data.content;
  populated(critical, 'critical decisions');
  for (const decision of critical) expect(decision.severity).toBe('CRITICAL');
  await expectDecisionCards(page, critical);

  // 3. Practice this decision: the position, a running stopwatch, and the game move kept secret until you answer.
  const decision = critical[0];
  await cards(page).first().getByRole('button', { name: 'Practice this decision' }).click();
  await expect(page).toHaveURL(/#puzzles/);
  await expectBoardAt(page, decision.fen, 'the decision on the board');
  await expect(page.getByText('Original Game Move:')).toHaveCount(0);
  await expect(page.getByText(/^\d+:\d{2}$/).first()).toBeVisible();

  // 4. The engine's best move solves it; the answer is stored with the time it took.
  const attempt = await solveAndExpectStored(page);
  expect(attempt.mode, 'timed with the stopwatch').toBe('STOPWATCH');
  expect(attempt.elapsedMs ?? 0, 'the time the answer took').toBeGreaterThan(0);
  // "Solved in 2.3 s" (F126) is the stored time. (The comparison line under it writes the same time rounded.)
  const solvedIn = page.getByText(/^Solved in [\d.:]+( s)?$/);
  await expect(solvedIn).toBeVisible();
  const shownSeconds = Number(/Solved in ([\d.]+) s/.exec((await solvedIn.textContent()) ?? '')?.[1]);
  expect(Math.abs(shownSeconds - (attempt.elapsedMs ?? 0) / 1000), 'the time shown against the time stored, in seconds').toBeLessThan(1);

  // 5. Back returns to Decision Timing with the speed, the severity and the list kept.
  await page.getByRole('button', { name: 'Back to Decision Timing' }).click();
  await expect(page).toHaveURL(/#long-decisions/);
  await expect(page.getByRole('button', { name: speedName, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Severity')).toHaveValue('CRITICAL');
  await expectDecisionCards(page, critical);
}

/** The next similar-positions answer for `mode`, as the page receives it. Call before the action that searches. */
function nextSearch(page: Page, mode: 'STRUCTURAL' | 'DYNAMIC'): Promise<{ data: Similar; asked: URLSearchParams }> {
  return page
    .waitForResponse((r) => /\/api\/positions\/similar\?/.test(r.url()) && r.ok() && (new URL(r.url()).searchParams.get('mode') ?? 'STRUCTURAL') === mode, {
      timeout: ENGINE_TIMEOUT,
    })
    .then(async (r) => ({ data: (await r.json()) as Similar, asked: new URL(r.url()).searchParams }));
}

/**
 * J07 Similar Positions (flowchart 3.2): a sample position searched by structure and then dynamically with the real
 * engine, the matches listed as the backend returned them, practice of one, which is stored, the return with the
 * results kept, and a reload that keeps the position. Starts with games imported and prepared.
 */
export async function walkSimilarPositions(page: Page): Promise<void> {
  await openTool(page, /^Similar Positions$/i);
  await expect(page).toHaveURL(/#similar-positions/);
  await expect(page.getByRole('heading', { name: /Find similar positions/i })).toBeVisible();

  // 1. A sample chip fills the position and searches it by structure.
  const structural = nextSearch(page, 'STRUCTURAL');
  await page.getByRole('button', { name: 'Sicilian Defense' }).click();
  const fen = await page.getByLabel('FEN Position').inputValue();
  expect(() => new Chess(fen), 'the sample is a position').not.toThrow();
  const first = await structural;
  expect(first.asked.get('fen'), 'the position searched').toBe(fen);
  populated(first.data.results, 'structural matches');
  await expect(cards(page)).toHaveCount(first.data.results.length);
  await expect(page).toHaveURL(/#similar-positions\?fen=/);

  // 2. Dynamic: the engine (or the tokens stored at import) answers, and nothing falls back to structure.
  const dynamicSearch = nextSearch(page, 'DYNAMIC');
  await page.getByRole('button', { name: 'Dynamic', exact: true }).click();
  const dynamic = (await dynamicSearch).data;
  expect(dynamic.dynamicSimilarityApplied, 'the dynamic comparison was applied').toBe(true);
  expect(dynamic.fallbackReason, 'no fallback').toBeNull();
  expect(['STORED', 'ENGINE'], "where the position's tokens came from").toContain(dynamic.queryTokensSource);
  expect(dynamic.preparationState, 'the games were fully prepared').not.toBe('RUNNING');
  populated(dynamic.results, 'dynamic matches');
  await expect(cards(page)).toHaveCount(dynamic.results.length);
  await expect(page.getByRole('button', { name: 'Dynamic', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/couldn't analyse this position|without the engine's check/)).toHaveCount(0);
  for (const link of await cards(page).getByRole('link', { name: 'View game' }).all()) await expect(link).toHaveAttribute('target', '_blank');

  // 3. Practice opens one of the matches; solving it with the engine's best move is stored.
  await cards(page).first().getByRole('button', { name: 'Practice', exact: true }).click();
  await expect(page).toHaveURL(/#puzzles/);
  const practised = await boardFen(page);
  expect(dynamic.results.map((result) => position(result.fen)), 'the position opened is one of the matches').toContain(position(practised));
  await solveAndExpectStored(page);

  // 4. Back returns with the mode and the results kept.
  await page.getByRole('button', { name: 'Back to Similar Positions' }).click();
  await expect(page).toHaveURL(/#similar-positions/);
  await expect(page.getByRole('button', { name: 'Dynamic', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(cards(page)).toHaveCount(dynamic.results.length);

  // 5. A reload keeps the position and searches it again (F140).
  const again = page.waitForResponse((r) => /\/api\/positions\/similar\?/.test(r.url()) && r.ok(), { timeout: ENGINE_TIMEOUT });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const reloaded = (await (await again).json()) as Similar;
  await expect(page.getByLabel('FEN Position')).toHaveValue(fen);
  populated(reloaded.results, 'matches after the reload');
  await expect(cards(page)).toHaveCount(reloaded.results.length);
}

const PIECE_VALUE: Record<string, number> = { q: 9, r: 5, b: 3, n: 3 };

/** A move that puts a piece where an enemy pawn takes it, most valuable piece first: a blunder by construction. */
function hangingMove(fen: string): string {
  const game = new Chess(fen);
  const opponent = game.turn() === 'w' ? 'b' : 'w';
  const hanging = game
    .moves({ verbose: true })
    .filter((move) => PIECE_VALUE[move.piece] && !move.captured)
    .filter((move) => game.attackers(move.to, opponent).some((square) => game.get(square)?.type === 'p'))
    .sort((a, b) => PIECE_VALUE[b.piece] - PIECE_VALUE[a.piece]);
  if (hanging.length === 0) throw new Error(`No piece can be hung to a pawn in ${fen}`);
  return hanging[0].san;
}

/**
 * J08 Explore a position (flowchart 3.3): a sample position opened from the tools menu, a blunder the real engine
 * refuses and a best move it accepts, both stored as answers, a reload that keeps the position, and the return to the
 * tab the dialog was opened from.
 */
export async function walkExplorePosition(page: Page): Promise<void> {
  await openTab(page, 'My Games');
  await expect(page).toHaveURL(/#game-analysis/);

  // 1. The dialog: a sample chip fills the position and the preview shows it.
  await openTool(page, /Explore a position/i);
  const dialog = page.getByRole('dialog', { name: /Explore a position/i });
  await dialog.getByRole('button', { name: 'Italian Game' }).click();
  const fen = await dialog.locator('#position-fen').inputValue();
  expect(() => new Chess(fen), 'the sample is a position').not.toThrow();
  await expect(dialog.locator('[data-testid="position-preview"]')).toBeVisible();
  await dialog.getByRole('button', { name: 'Continue' }).click();

  // 2. The shared practice view on that position, with no figures from your games.
  await expect(page).toHaveURL(/#puzzles/);
  await expectBoardAt(page, fen, 'the typed-in position');
  await expect(page.getByText('Mistake Rate')).toHaveCount(0);
  const start = await boardFen(page);
  const before = await shownCounts(page);

  // 3. A blunder: the engine's verdict says so, the page names the loss, and the miss is stored.
  const blunder = hangingMove(start);
  const refused = nextVerdict(page, start);
  const missed = nextStoredAttempt(page);
  await play(page, start, blunder);
  const verdict = await refused;
  expect(verdict.acceptable, `the engine refuses ${blunder}`).toBe(false);
  await expect(board(page)).toHaveAttribute('data-feedback-status', 'INCORRECT', { timeout: ENGINE_TIMEOUT });
  await expect(page.getByRole('heading', { name: 'Not the Recommended Move' })).toBeVisible();
  await expect(page.getByText(`It loses ${verdict.evalLoss.toFixed(2)} pawns compared with the best move.`)).toBeVisible();
  const miss = await missed;
  expect(miss.solved, 'stored as a miss').toBe(false);
  expect((await storedCounts(page, miss, start)).failedCount, "the backend's failed count").toBe(before.failedCount + 1);
  await expect(attempts(page)).toContainText(`Failed: ${before.failedCount + 1}`);

  // 4. Try again resets the position and the engine's best move is accepted, but a miss stays a miss (flowchart 2.3,
  //    "What counts as a miss"): the answer is stored as neither a second miss nor a solve.
  await page.getByRole('button', { name: /Try again/i }).click();
  await expectBoardAt(page, start, 'the position after Try again');
  const best = await engineBest(page, start);
  const afterMiss = nextStoredAttempt(page);
  await play(page, start, best);
  await expect(board(page)).toHaveAttribute('data-feedback-status', 'CORRECT', { timeout: ENGINE_TIMEOUT });
  const late = await afterMiss;
  expect({ solved: late.solved, outcome: late.outcome }, 'a solve after a miss').toEqual({ solved: false, outcome: 'CANCELLED' });
  const missedOnce = { failedCount: before.failedCount + 1, solvedCount: before.solvedCount };
  expect(await storedCounts(page, late, start), "the backend's counts after the late solve").toMatchObject(missedOnce);

  // 5. A reload keeps the position (F151) and the stored counts; a new try solved with the best move is stored as
  //    solved, with no time, since a typed-in position has no timer.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectBoardAt(page, start, 'the position after a reload');
  expect(await shownCounts(page), 'the counts after a reload').toEqual(missedOnce);
  const solved = await solveAndExpectStored(page, best);
  expect(solved.mode, 'a typed-in position has no timer').toBe('OFF');

  // 6. Back returns to the tab the dialog was opened from.
  await page.getByRole('button', { name: 'Back to My Games' }).click();
  await expect(page).toHaveURL(/#game-analysis/);
  await expect(page.getByRole('heading', { name: 'My Games' })).toBeVisible();
}
