import type { Page } from '@playwright/test';
import { Chess } from 'chess.js';
import { REAL, api } from '../journeys/support/journeyEnv';
import { FAILED_STATES, type Note, type Recorder } from './capture';
import type { TraceEntry } from './trace';

/*
 * Domain operations (#967, criteria 9 and 10): which ones the exploration started, and whether the backend says they
 * completed. Each is identified by the request that starts it and confirmed by reading the backend afterwards. This is
 * a list of requests, not a model of the application: nothing here predicts what the page shows.
 */

export type Operation = 'import' | 'game-analysis' | 'cluster-build' | 'move' | 'account-analysis';
type Outcome = 'completed' | 'failed' | 'cancelled' | 'unfinished' | 'unconfirmed';
type Body = Recorder['bodies'][number];

/** How long after exploration the backend may take to finish what was started. */
const CONFIRM_BOUND_MS = 180_000;

const OPS: {
  op: Exclude<Operation, 'move'>;
  start: RegExp;
  key: (b: Body) => string | undefined;
  confirm?: (key: string) => { path: string; field: string; done: string };
}[] = [
  { op: 'import', start: /^\/api\/games\/import$/, key: (b) => field(b.json, 'jobId'), confirm: (k) => ({ path: `/jobs/${k}`, field: 'status', done: 'COMPLETED' }) },
  {
    op: 'game-analysis',
    start: /^\/api\/games\/[^/]+\/analyze$/,
    key: (b) => b.url.split('/')[3],
    confirm: (k) => ({ path: `/games/${k}/analysis`, field: 'analysisStatus', done: 'ANALYZED' }),
  },
  {
    op: 'cluster-build',
    start: /^\/api\/weaknesses\/recurring\/discover$/,
    key: (b) => field(b.json, 'jobId'),
    confirm: (k) => ({ path: `/weaknesses/recurring/jobs/${k}`, field: 'status', done: 'COMPLETED' }),
  },
  {
    op: 'account-analysis',
    start: /^\/api\/analysis\/start$/,
    key: (b) => field(b.sent, 'accountId'),
    confirm: (k) => ({ path: `/analysis/status?accountId=${k}`, field: 'state', done: 'ANALYSED' }),
  },
];

function field(json: unknown, name: string): string | undefined {
  const value = json && typeof json === 'object' ? (json as Record<string, unknown>)[name] : undefined;
  return value === undefined || value === null ? undefined : String(value);
}

export type OperationReport = Record<Operation, { attempted: number; started: number; completed: number; failed: number; outcomes: string[] }>;

/** Counts attempts from the requests sent during exploration, then asks the backend how each started one ended. */
export async function confirmOperations(page: Page, notes: Note[], bodies: Body[]): Promise<OperationReport> {
  const report = {} as OperationReport;
  const pending: { op: (typeof OPS)[number]; key: string }[] = [];
  for (const op of OPS) {
    // Requests a harness retry started are the harness's, not the exploration's.
    const attempted = notes.filter((n) => n.kind === 'api' && n.phase !== 'setup' && n.by !== 'harness' && n.method === 'POST' && op.start.test(String(n.url))).length;
    const started = bodies.filter((b) => b.method === 'POST' && op.start.test(b.url) && b.phase !== 'setup' && b.by !== 'harness');
    const keys = [...new Set(started.map(op.key).filter((k): k is string => !!k))];
    report[op.op] = { attempted, started: started.length, completed: 0, failed: 0, outcomes: [] };
    keys.forEach((key) => pending.push({ op, key }));
  }
  report.move = await confirmMoves(page, notes, bodies);
  const outcomes = await Promise.all(pending.map(({ op, key }) => outcome(page, op.confirm?.(key))));
  pending.forEach(({ op, key }, i) => {
    const r = report[op.op];
    r.outcomes.push(`${key}: ${outcomes[i]}`);
    if (outcomes[i] === 'completed') r.completed += 1;
    if (outcomes[i] === 'failed') r.failed += 1;
  });
  return report;
}

async function outcome(page: Page, check?: { path: string; field: string; done: string }): Promise<Outcome> {
  if (!check || !REAL) return 'unconfirmed';
  const deadline = Date.now() + CONFIRM_BOUND_MS;
  for (;;) {
    const read = await api(page, 'GET', check.path).catch(() => undefined);
    const value = field(read?.data, check.field);
    if (value === check.done) return 'completed';
    if (value && FAILED_STATES.has(value)) return 'failed';
    if (value === 'CANCELLED') return 'cancelled';
    if (Date.now() > deadline) return 'unfinished';
    await page.waitForTimeout(2_000);
  }
}

/** How long after exploration the backend may take to count a stored attempt. */
const MOVE_BOUND_MS = 30_000;
const ATTEMPT = /^\/api\/puzzles\/attempt$/;

/**
 * A move is a training attempt the practice board stores with outcome SUBMITTED (`POST /puzzles/attempt`). It is
 * completed when the backend's attempt count for that position, read afterwards, includes it; that count is solved
 * plus failed stored attempts, cancelled ones excluded. Every other counted attempt of the run at that position (setup,
 * expired, the harness's) is subtracted first. The attempt names a stored position by id only, so its colour is taken
 * from the matching `/puzzles/events` answer (same id) or from the page's own attempt-count request for that position.
 * shortcut: the count is per user, position hash and colour, so attempts the harness never saw answered (cut off by a
 * restart) or at another position id with the same hash also count; read the attempts themselves if the backend
 * exposes them. Attempts at a typed-in position (no position id) or with no known colour are reported unconfirmed.
 */
export function moveGroups(notes: Note[], bodies: Body[]) {
  const outcomeOf = (sent: unknown) => /"outcome":"(\w+)"/.exec(String(sent ?? ''))?.[1];
  const colourOf = (a: Record<string, string>) =>
    a.playerColor ??
    notes
      .filter((n) => n.kind === 'api' && /^\/api\/puzzles\/events$/.test(String(n.url)) && String(n.sent).includes(`"submissionId":"${a.attemptId}"`))
      .map((n) => /"playerColor":"(WHITE|BLACK)"/.exec(String(n.sent))?.[1])
      .find(Boolean) ??
    notes
      .filter((n) => n.kind === 'api' && n.method === 'GET' && String(n.url).startsWith(`/api/puzzles/${a.positionId}/attempt-count?`))
      .map((n) => /playerColor=(WHITE|BLACK)/.exec(String(n.url))?.[1])
      .find(Boolean);
  const attempted = notes.filter(
    (n) => n.kind === 'api' && n.phase !== 'setup' && n.by !== 'harness' && n.method === 'POST' && ATTEMPT.test(String(n.url)) && outcomeOf(n.sent) === 'SUBMITTED'
  ).length;
  const unconfirmed: string[] = [];
  let started = 0;
  const groups = new Map<string, { moves: Set<string>; others: Set<string> }>();
  // Other attempts whose colour is not known are subtracted at every colour of their position: subtracting too many can
  // only undercount completed moves, never hide a missing one.
  const uncoloured: { positionId: string; attemptId: string }[] = [];
  for (const b of bodies.filter((x) => x.method === 'POST' && ATTEMPT.test(x.url))) {
    const a = (b.sent ?? {}) as Record<string, string>;
    if (a.outcome === 'CANCELLED') continue;
    const move = b.phase !== 'setup' && b.by !== 'harness' && a.outcome === 'SUBMITTED';
    if (move) started += 1;
    const colour = a.positionId ? colourOf(a) : undefined;
    if (!colour) {
      if (move) unconfirmed.push(`${a.attemptId}: ${a.positionId ? 'colour unknown' : 'typed-in position'}, unconfirmed`);
      else if (a.positionId) uncoloured.push({ positionId: a.positionId, attemptId: a.attemptId });
      continue;
    }
    const path = `/puzzles/${a.positionId}/attempt-count?accountId=${a.accountId}&playerColor=${colour}`;
    const group = groups.get(path) ?? { moves: new Set<string>(), others: new Set<string>() };
    (move ? group.moves : group.others).add(a.attemptId);
    groups.set(path, group);
  }
  for (const { positionId, attemptId } of uncoloured) {
    for (const [path, group] of groups) if (path.startsWith(`/puzzles/${positionId}/`)) group.others.add(attemptId);
  }
  return { attempted, started, unconfirmed, groups };
}

async function confirmMoves(page: Page, notes: Note[], bodies: Body[]): Promise<OperationReport['move']> {
  const { attempted, started, unconfirmed, groups } = moveGroups(notes, bodies);
  const report = { attempted, started, completed: 0, failed: 0, outcomes: [...unconfirmed] };
  for (const [path, { moves, others }] of groups) {
    if (!moves.size) continue;
    if (!REAL) {
      report.outcomes.push(`${moves.size} at ${path.split('?')[0]}: unconfirmed`);
      continue;
    }
    let counted = 0;
    let status: number | undefined;
    for (const deadline = Date.now() + MOVE_BOUND_MS; ; await page.waitForTimeout(2_000)) {
      const read = await api<{ solvedCount?: number; failedCount?: number }>(page, 'GET', path).catch(() => undefined);
      status = read?.status;
      const data = read && read.status < 300 ? read.data : undefined;
      counted = Math.max(0, Math.min(moves.size, (data?.solvedCount ?? 0) + (data?.failedCount ?? 0) - others.size));
      if (counted === moves.size || Date.now() > deadline) break;
    }
    // A read that never succeeded says nothing about the moves: unconfirmed, with its status, not unfinished.
    if (!status || status >= 300) {
      report.outcomes.push(`${moves.size} at ${path.split('?')[0]}: read failed (${status ?? 'no answer'}), unconfirmed`);
      continue;
    }
    report.completed += counted;
    report.outcomes.push(`${counted} of ${moves.size} at ${path.split('?')[0]}: in the backend's attempt count${counted < moves.size ? ' (unfinished)' : ''}`);
  }
  return report;
}

/** Whether the account has clusters built, read from the backend (null in mocked runs). */
export async function clustersBuilt(page: Page): Promise<boolean | null> {
  if (!REAL) return null;
  const accounts = (await api<{ id: string }[]>(page, 'GET', '/accounts')).data ?? [];
  if (!accounts.length) return false;
  return !!(await api<{ built?: boolean }>(page, 'GET', `/weaknesses/recurring/freshness?accountId=${accounts[0].id}`)).data?.built;
}

/** A seeded random source for the harness's own choices (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Domain action: plays a random legal move on the visible practice board. It reads the board's puzzle id from the
 * page and that puzzle's position from what the page received, and uses chess rules only to list legal moves.
 */
export async function playLegalMove(page: Page, random: () => number, bodies: Body[], burst: number): Promise<TraceEntry | undefined> {
  const board = page.locator('[data-puzzle-id]').first();
  if (!(await board.isVisible().catch(() => false))) return undefined;
  const id = await board.getAttribute('data-puzzle-id');
  const fen = bodies
    .flatMap((b) => (Array.isArray(b.json) ? b.json : [b.json]))
    .map((p) => p as { puzzleId?: string; fen?: string })
    .find((p) => p?.puzzleId === id && p.fen)?.fen;
  if (!fen) return undefined;
  const moves = new Chess(fen).moves({ verbose: true });
  if (!moves.length) return undefined;
  const move = moves[Math.floor(random() * moves.length)];
  const entry: TraceEntry = { burst, kind: 'domain', op: 'move', from: move.from, to: move.to, san: move.san };
  await replayMove(page, entry);
  return entry;
}

/** Clicks the two squares of a recorded move; false when the board or a square is not there. */
export async function replayMove(page: Page, entry: Extract<TraceEntry, { kind: 'domain' }>): Promise<boolean> {
  const board = page.locator('[data-puzzle-id]').first();
  try {
    await board.locator(`[data-square="${entry.from}"]`).click({ timeout: 3_000 });
    await page.waitForTimeout(60);
    await board.locator(`[data-square="${entry.to}"]`).click({ timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}
