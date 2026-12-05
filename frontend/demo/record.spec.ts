import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Chess } from 'chess.js';

import type { DemoRecording } from '@/demo/recording';
import { demoKey } from '@/demo/routes';
import type {
  ClusterMemberPositionsResponse,
  ClusterProgressRow,
  GameAnalysisResponse,
  GamePageResponse,
  LongDecisionPageResponse,
  PracticedPosition,
  RecurringWeaknessResponse,
  SimilarPositionsResponse,
  WeaknessResponse,
} from '@/services/api';
import type { Puzzle } from '@/types/puzzle';
import { SAMPLE_POSITIONS } from '@/utils/positionImport';
import { EVALUATION_LOSS_LOWER_BOUNDS_PAWNS } from '@/utils/severityNames';
import { api, prepare } from '../journeys/support/journeyEnv';

/*
 * Records the static demo's data (#890) from the end-to-end stack: the real backend, PostgreSQL, the depth-limited
 * Stockfish double and the made-up games of scripts/test-double/e2e-archive-v2.json. Start the stack as the header of
 * docker-compose.e2e.yml says, then run `npx playwright test -c demo/playwright.record.config.ts`.
 *
 * It signs up, imports, analyses and builds clusters through the journeys' own `prepare`, then reads every answer an
 * in-scope page can ask for and writes them, keyed by `demoKey`, to src/demo/data/recording.ts. Only response bodies
 * are kept: no cookies, headers or addresses. Re-recording may change ids.
 */

const API = process.env.E2E_API_BASE || 'http://localhost:8080/api';
const OUT = path.join(__dirname, '../src/demo/data/recording.ts');
const SAMPLE_EMAIL = 'sample@example.com';
const COLORS = ['BOTH', 'WHITE', 'BLACK'] as const;
const PHASES = ['', 'OPENING', 'MIDDLEGAME', 'ENDGAME'];
const SPEEDS = ['', 'BULLET', 'BLITZ', 'RAPID', 'CLASSICAL'];
const QUEUE_SPEEDS = ['', 'RAPID', 'BLITZ', 'BULLET'];
const QUEUE_TAGS = [[], ['LOSS'], ['DECISION_TIME'], ['LOSS', 'DECISION_TIME']];
const THRESHOLDS = Object.values(EVALUATION_LOSS_LOWER_BOUNDS_PAWNS);
const SEVERITIES = ['SIGNIFICANT', 'MINOR', 'CRITICAL'];
const PRACTISED_POSITIONS = 3;

type Route = keyof DemoRecording;
type Recorded = { keys: string[]; at: number[]; bodies: unknown[]; seen: Map<string, number> };
const routes = new Map<Route, Recorded>();

/** Removes what the public repository must not carry: Chess.com links and the throwaway account's address. */
function scrub(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item !== 'string' || !/chess\.com\//i.test(item)).map((item) => scrub(item));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, k)]));
  }
  if (typeof value === 'string' && /chess\.com\//i.test(value)) return key === 'chessComUrl' ? null : '';
  if (key === 'email') return SAMPLE_EMAIL;
  return value;
}

function store(url: string, body: unknown): void {
  const match = demoKey(url);
  if (!match || ['continuation', 'attempt', 'event'].includes(match.name)) throw new Error(`No demo route for ${url}`);
  const route: Recorded = routes.get(match.name as Route) ?? { keys: [], at: [], bodies: [], seen: new Map() };
  routes.set(match.name as Route, route);
  if (route.keys.includes(match.key)) return;
  const text = JSON.stringify(scrub(body));
  let at = route.seen.get(text);
  if (at === undefined) {
    at = route.bodies.length;
    route.bodies.push(JSON.parse(text));
    route.seen.set(text, at);
  }
  route.keys.push(match.key);
  route.at.push(at);
}

/** Reads one answer and records it; anything but 200 or 204 fails the recording. */
async function get<T>(page: Page, pathAndQuery: string): Promise<T> {
  const answer = await api<T>(page, 'GET', pathAndQuery);
  expect([200, 204], `GET ${pathAndQuery}`).toContain(answer.status);
  const body = answer.status === 204 ? null : answer.data;
  store(`${API}${pathAndQuery}`, body);
  return body as T;
}

const query = (params: Record<string, string | number | string[] | undefined>): string => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined && item !== '') search.append(name, String(item));
  }
  return search.toString();
};

/** Runs [work] over [items], [width] at a time. */
async function pool<T>(items: T[], width: number, work: (item: T) => Promise<unknown>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: width }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

/** Reads every page of a paged answer. */
async function pages<T extends { hasNext: boolean }>(page: Page, url: (index: number) => string): Promise<T[]> {
  const all: T[] = [];
  for (let index = 0; ; index += 1) {
    const body = await get<T>(page, url(index));
    all.push(body);
    if (!body.hasNext) return all;
  }
}

test('record the static demo data', async ({ page }) => {
  test.setTimeout(3 * 60 * 60_000);
  await prepare(page, 'clustered');

  const me = await get<{ userId: string }>(page, '/me');
  const [account] = await get<Array<{ id: string }>>(page, '/accounts');
  const accountId = account.id;
  const own = (rest: Record<string, string | number | string[] | undefined> = {}) => query({ accountId, ...rest });

  /**
   * Every position a page offers "Find similar positions" on before a move is played, with the game it leaves out
   * (the game a My Games move or a timing entry came from).
   */
  const offered = new Map<string, { fen: string; excludeGameId?: string }>();
  const offer = (fen: string, excludeGameId?: string) => offered.set(`${fen} ${excludeGameId ?? ''}`, { fen, excludeGameId });
  SAMPLE_POSITIONS.forEach((sample) => offer(sample.fen));
  /** Every position a page can open in practice, by FEN, and the stored rows among them (for attempt counts). Its
   * board offers similar positions too, leaving out the game it came from. */
  const practice = new Map<string, { positionId?: string; playerColor: 'WHITE' | 'BLACK' }>();
  const sideOf = (fen: string): 'WHITE' | 'BLACK' => (fen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE');
  const openable = (fen: string, positionId?: string, excludeGameId?: string) => {
    if (!practice.get(fen)?.positionId) practice.set(fen, { positionId, playerColor: sideOf(fen) });
    offer(fen, excludeGameId);
  };

  // Startup reads, whatever tab opens first.
  await get(page, `/analysis/status?${own()}`);
  await get(page, `/similarity/preparation?${own()}`);
  await get(page, `/weaknesses/recurring/freshness?${own()}`);
  await get(page, `/weaknesses/recurring/jobs/active?${own()}`);
  const clusters = await get<RecurringWeaknessResponse[]>(page, `/weaknesses/recurring?${own()}`);
  for (const type of ['STRUCTURAL', 'DYNAMIC']) {
    expect(clusters.filter((c) => c.clusterType === type).length, `${type} weaknesses`).toBeGreaterThanOrEqual(2);
  }

  // J01 variations and J02 practice scoped to a weakness.
  for (const cluster of clusters) {
    for (const members of await pages<ClusterMemberPositionsResponse>(page, (index) =>
      `/weaknesses/recurring/${cluster.clusterId}/positions?${own({ size: 100, page: index })}`)) {
      for (const member of members.positions) {
        offer(member.fen);
        if (member.targetMove) openable(member.fen, member.positionId);
      }
    }
    const scoped = await get<Puzzle[]>(page, `/puzzles?${own({ playerColor: 'BOTH', clusterId: cluster.clusterId, minMistakeCount: 0, limit: 1_000_000, page: 0 })}`);
    for (const puzzle of scoped) openable(puzzle.fen, puzzle.positionId ?? puzzle.puzzleId);
  }

  // J02 queue under every filter the page offers.
  let queued = 0;
  for (const playerColor of COLORS) for (const clusterType of ['', 'STRUCTURAL', 'DYNAMIC']) for (const tag of QUEUE_TAGS)
    for (const timeControl of QUEUE_SPEEDS) for (const minMistakeCount of [0, 1, 3, 5]) {
      const queue = await get<Puzzle[]>(page, `/puzzles?${own({ playerColor, clusterType, tag, timeControl, minMistakeCount, limit: 1_000_000, page: 0 })}`);
      for (const puzzle of queue) openable(puzzle.fen, puzzle.positionId ?? puzzle.puzzleId);
      queued = Math.max(queued, queue.length);
    }
  expect(queued, 'practice puzzles').toBeGreaterThan(0);

  // J04: analyse every game, one at a time like the page does, then read the list and each game's analysis.
  const listed = (await api<GamePageResponse>(page, 'GET', `/games?${own({ page: 0, size: 50, sort: 'playedAt,desc' })}`)).data;
  for (const game of listed.content) {
    const started = await api(page, 'POST', `/games/${game.id}/analyze`);
    expect([200, 202], `analyse game ${game.id}`).toContain(started.status);
    for (let polled = '', tries = 0; polled !== 'ANALYZED'; tries += 1) {
      expect(tries, `game ${game.id} analysed within five minutes`).toBeLessThan(300);
      await page.waitForTimeout(1_000);
      polled = (await api<GameAnalysisResponse>(page, 'GET', `/games/${game.id}/analysis`)).data.analysisStatus;
      expect(['WAITING', 'IN_PROGRESS', 'PARTLY_ANALYZED', 'ANALYZED', 'NOT_ANALYZED'], `game ${game.id}`).toContain(polled);
    }
  }
  await get(page, `/games?${own({ size: 1, sort: 'playedAt,desc' })}`);
  const games = await get<GamePageResponse>(page, `/games?${own({ page: 0, size: 50, sort: 'playedAt,desc' })}`);
  expect(games.content.length, 'analysed games').toBeGreaterThan(0);
  for (const game of games.content) {
    const analysis = await get<GameAnalysisResponse>(page, `/games/${game.id}/analysis`);
    expect(analysis.analysisStatus, `analysis of game ${game.id}`).toBe('ANALYZED');
    for (const ply of analysis.plies ?? []) {
      openable(ply.preMoveFen, undefined, game.id);
    }
  }

  // J09 exact positions under every filter, with each card's games.
  const occurrenceReads = new Set<string>();
  for (const playerColor of COLORS) for (const phase of PHASES) for (const timeControl of SPEEDS)
    for (const minEvalLoss of THRESHOLDS) for (const minMistakeCount of [1, 3, 5]) {
      for (let index = 0; ; index += 1) {
        const rows = await get<WeaknessResponse[]>(page, `/positions/weaknesses?${own({ playerColor, minEvalLoss, minMistakeCount, page: index, size: 20, phase, timeControl })}`);
        for (const row of rows) {
          openable(row.fen, row.positionId);
          occurrenceReads.add(query({ id: row.positionId, playerColor: row.playerColor ?? sideOf(row.fen), phase, timeControl }));
        }
        if (rows.length < 20) break;
      }
    }

  // J06 decision timing under every filter.
  let timed = 0;
  for (const minSeverity of SEVERITIES) for (const timeControl of SPEEDS) {
    for (const body of await pages<LongDecisionPageResponse>(page, (index) =>
      `/positions/long-decisions?${own({ minSeverity, page: index, size: 20, timeControl })}`)) {
      for (const entry of body.content) {
        openable(entry.fen, entry.positionId, entry.gameId);
      }
      timed += body.content.length;
    }
  }
  expect(timed, 'timing entries').toBeGreaterThan(0);

  // J13: practise a few queue positions, date the solves back so later games fall after them, then read Progress.
  const queue = await get<Puzzle[]>(page, `/puzzles?${own({ playerColor: 'BOTH', minMistakeCount: 0, limit: 1_000_000, page: 0 })}`);
  for (const puzzle of queue.slice(0, PRACTISED_POSITIONS)) {
    const positionId = puzzle.positionId ?? puzzle.puzzleId;
    for (let solve = 0; solve < 2; solve += 1) {
      const attempt = await api(page, 'POST', '/puzzles/attempt', {
        attemptId: randomUUID(), puzzleId: positionId, mode: 'STOPWATCH', elapsedMs: 9_000 + solve * 1_000,
        outcome: 'SUBMITTED', solved: true, positionId, playerColor: sideOf(puzzle.fen), accountId,
      });
      expect(attempt.status, 'training attempt').toBeLessThan(300);
      const event = await api(page, 'POST', '/puzzles/events', {
        positionId, playerColor: sideOf(puzzle.fen), eventType: 'SOLVED', accountId, submissionId: randomUUID(),
        submittedMove: puzzle.targetMove,
      });
      expect(event.status, 'puzzle event').toBeLessThan(300);
    }
  }
  // One update: each position's first solve 50 days ago and its second 20 days ago (the games span 3 to 72 days ago).
  execSync(
    `docker compose -p ${process.env.E2E_COMPOSE_PROJECT || 'chessecho-e2e'} exec -T postgres psql -U chessprobe -d chessprobe -c ` +
      `"UPDATE puzzle_scheduling_event e SET occurred_at = now() - (CASE WHEN o.n = 1 THEN 50 ELSE 20 END) * interval '1 day' ` +
      `FROM (SELECT id, row_number() OVER (PARTITION BY position_id ORDER BY occurred_at) n FROM puzzle_scheduling_event ` +
      `WHERE app_user_id = '${me.userId}' AND event_type = 'SOLVED') o WHERE e.id = o.id"`
  );
  const rows = await get<ClusterProgressRow[]>(page, `/progress/weaknesses?${own()}`);
  for (const row of rows) {
    await get(page, `/progress/weaknesses/${row.clusterId}?${own()}`);
    // A practised weakness can be one the library no longer lists; its row still opens its queue.
    const scoped = await get<Puzzle[]>(page, `/puzzles?${own({ playerColor: 'BOTH', clusterId: row.clusterId, minMistakeCount: 0, limit: 1_000_000, page: 0 })}`);
    for (const puzzle of scoped) openable(puzzle.fen, puzzle.positionId ?? puzzle.puzzleId);
  }
  const practised = (await pages<{ positions: PracticedPosition[]; hasNext: boolean }>(page, (index) =>
    `/progress/positions?${own({ page: index, size: 100 })}`)).flatMap((body) => body.positions);
  expect(rows.length + practised.length, 'progress rows').toBeGreaterThan(0);
  for (const position of practised) {
    openable(position.fen, position.positionId);
    await get(page, `/positions/${position.positionId}/progress?${query({ playerColor: position.playerColor, accountId, minEvalLoss: EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[position.headlineBand] })}`);
  }

  // J07 / J04 similar positions: both search types for every offered position, closed over the results, which the
  // small sample bounds. The page asks with includeQueryPosition (Structural only uses it), My Games without.
  const searched = new Set<string>();
  let similarFound = 0;
  for (let round = [...offered]; round.length; round = [...offered].filter(([key]) => !searched.has(key))) {
    await pool(round, 4, async ([key, { fen, excludeGameId }]) => {
      searched.add(key);
      for (const mode of ['STRUCTURAL', 'DYNAMIC'] as const) {
        const asked = await get<SimilarPositionsResponse>(page, `/positions/similar?${own({ fen, mode, excludeGameId, limit: 20, includeQueryPosition: 'true' })}`);
        const plain = mode === 'STRUCTURAL'
          ? await get<SimilarPositionsResponse>(page, `/positions/similar?${own({ fen, mode, excludeGameId, limit: 20 })}`)
          : (store(`${API}/positions/similar?${query({ fen, mode, excludeGameId })}`, asked), asked);
        for (const result of [...asked.results, ...plain.results]) {
          openable(result.fen, result.positionId);
          // The side the result card asks its occurrences for (SimilarResults.tsx).
          const side = result.occurrences[0]?.playerColor === 'BLACK' ? 'BLACK' : 'WHITE';
          occurrenceReads.add(query({ id: result.positionId, playerColor: side }));
          similarFound += 1;
        }
      }
    });
  }
  expect(similarFound, 'similar-position results').toBeGreaterThan(0);

  await pool([...occurrenceReads], 4, (read) => {
    const { id, ...filters } = Object.fromEntries(new URLSearchParams(read));
    return pages(page, (index) => `/positions/${id}/occurrences?${own({ ...filters, size: 100, page: index })}`);
  });

  // Every legal first move of every openable position, and its attempt counts.
  await pool([...practice], 4, async ([fen, { positionId, playerColor }]) => {
    if (positionId) await get(page, `/puzzles/${positionId}/attempt-count?${own({ playerColor })}`);
    else await get(page, `/puzzles/attempt-count?${query({ fen, playerColor })}`);
    for (const move of new Chess(fen).moves()) await get(page, `/puzzles/evaluate-move?${query({ fen, move })}`);
  });

  const recording = Object.fromEntries([...routes].map(([name, { keys, at, bodies }]) => [name, { keys, at, bodies }]));
  writeFileSync(
    OUT,
    '// Generated by frontend/demo/record.spec.ts. Do not edit by hand.\n' +
      "import type { DemoRecording } from '../recording';\n\n" +
      `const data = ${JSON.stringify(recording)} as const;\n\n` +
      "// Assigned, not annotated: a body may carry fields the frontend's types do not name (see RecordedRoute).\n" +
      'export const recording: DemoRecording = data;\n'
  );
});
