import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { checkpoints, prepare } from '../journeys/support/journeyEnv';
import { arm, type Recorder } from './capture';
import type { Lane } from './lanes';
import { checkRecovered, fromNotes, judge, settle, tryRecovery, type Finding } from './oracles';
import { clustersBuilt, confirmOperations, playLegalMove, seeded, type OperationReport } from './operations';
import type { Divergence } from './replay';
import type { TraceEntry } from './trace';

/*
 * Runs one lane (#967): reach the start state, explore in bursts, check the failure rules after every burst, check
 * that the application recovers, confirm operations with the backend, and write the evidence. The runner is a
 * parameter, so Gremlins, a replay and a later plain Playwright runner share everything else.
 */

/**
 * Chooses and performs actions; records each one through `window.__exploreRecord` or its own recorder. A runner that
 * counts its own attempts returns the count, and attempts missing from the trace are reported as unrecorded.
 */
export type Runner = {
  name: string;
  burst(page: Page, burst: { index: number; seed: number; nb: number; start: string; record: (entry: TraceEntry) => void }): Promise<number | void>;
};

export const BURST = 25;
export const OUT = process.env.EXPLORATION_OUT ?? path.resolve(__dirname, '../exploration-results');

export type Options = {
  runner: Runner;
  budget: number;
  dir: string;
  profile: string;
  /** Set for a replay: the trace performed, whether to use its domain actions, and the original's failures. */
  replay?: { from: string; divergences: Divergence[]; byControl?: number[]; originalFailures: string[] };
  /** Fault injection for the oracle proofs: called after prepare, when exploration starts, and before recovery. */
  hook?: (page: Page, at: 'prepared' | 'explore' | 'recovery') => Promise<void>;
};

class CheckpointDone extends Error {}
class StartFailed extends Error {}

/** Reaches the lane's start state; returns the function that lets a checkpoint walk end afterwards. */
async function reachStart(page: Page, lane: Lane, options: Options): Promise<() => Promise<void>> {
  await prepare(page, lane.stage);
  await options.hook?.(page, 'prepared');
  if (lane.mode === 'route') {
    await page.goto(lane.route, { waitUntil: 'domcontentloaded' });
    return async () => {};
  }
  let reached = () => {};
  let release = () => {};
  const atCheckpoint = new Promise<'reached'>((resolve) => { reached = () => resolve('reached'); });
  const finished = new Promise<void>((resolve) => { release = resolve; });
  checkpoints.handler = async (_page, name) => {
    if (name !== lane.checkpoint) return;
    reached();
    await finished;
    // The walk's remaining assertions assume an untouched page, so it ends here.
    throw new CheckpointDone();
  };
  const walking = lane.walk(page).then(
    () => new StartFailed(`the walk ended without reaching ${lane.checkpoint}`),
    (error) => (error instanceof CheckpointDone ? undefined : error)
  );
  const first = await Promise.race([atCheckpoint, walking]);
  if (first !== 'reached') {
    checkpoints.handler = undefined;
    throw first;
  }
  return async () => {
    release();
    await walking;
    checkpoints.handler = undefined;
  };
}

function revision(): string {
  try {
    const head = execSync('git rev-parse --short HEAD').toString().trim();
    return execSync('git status --porcelain -- .').toString().trim() ? `${head}-dirty` : head;
  } catch {
    return 'unknown';
  }
}

export async function explore(page: Page, lane: Lane, options: Options) {
  mkdirSync(options.dir, { recursive: true });
  const rec = await arm(page);
  const shot = (name: string) => page.screenshot({ path: path.join(options.dir, `${name}.png`) }).catch(() => undefined);
  let finish: () => Promise<void>;
  let builtAtStart: boolean | null = null;
  try {
    finish = await reachStart(page, lane, options);
    const ready = await settle(page, { phase: 'setup', burst: -1 });
    if (ready) throw new StartFailed(ready.detail);
    builtAtStart = await clustersBuilt(page);
  } catch (error) {
    await shot('start-failed');
    return write(rec, lane, options, { failureClass: 'infrastructure', reason: `start state not reached: ${String(error).split('\n')[0]}` });
  }
  const startUrl = page.url();
  const probes = await runBursts(page, rec, lane, options, shot);
  rec.state.phase = 'recovery';
  await options.hook?.(page, 'recovery');
  await page.waitForTimeout(3_000);
  await shot('end');
  probes.push(...(await checkRecovered(page, startUrl)));
  await shot('recovery');
  await finish();
  const operations = await confirmOperations(page, rec.notes, rec.bodies);
  // A started job the backend reports failed when read back fails the lane, wherever its status was shown.
  for (const [op, report] of Object.entries(operations)) {
    if (report.failed) probes.push({ rule: 'job-failed', detail: `${op} ended failed when read back`, phase: 'recovery', burst: -1 });
  }
  return write(rec, lane, options, { probes, operations, builtAtStart, startUrl });
}

async function runBursts(page: Page, rec: Recorder, lane: Lane, options: Options, shot: (name: string) => Promise<unknown>) {
  const probes: Finding[] = [];
  const startUrl = page.url();
  rec.state.phase = 'explore';
  rec.count();
  await options.hook?.(page, 'explore');
  await shot('00-start');
  for (let index = 0; index * BURST < options.budget; index += 1) {
    rec.state.burst = index;
    const at = { phase: rec.state.phase, burst: index };
    const seed = lane.seed * 1000 + index;
    // Every burst starts from the lane's start state, so a view or dialog that traps the runner holds one burst only.
    if (!options.replay && index > 0 && (page.url() !== startUrl || (await page.locator('[role="dialog"]:visible').count()) > 0)) {
      rec.trace.push({ burst: index, kind: 'restart', url: startUrl });
      await page.goto(startUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      const stuck = await settle(page, at);
      if (stuck) probes.push(stuck);
    }
    if (!options.replay && seeded(seed)() < 0.5) {
      const move = await playLegalMove(page, seeded(seed + 7), rec.bodies, index);
      if (move) rec.trace.push(move);
    }
    let made: number | void = undefined;
    try {
      made = await options.runner.burst(page, { index, seed, nb: Math.min(BURST, options.budget - index * BURST), start: startUrl, record: (e) => rec.trace.push(e) });
    } catch (error) {
      rec.note('interrupted', { error: String(error).split('\n')[0] });
    }
    // Compared with the trace when the lane is written, so a record that arrives late still counts in its own burst.
    if (typeof made === 'number') rec.note('attempts-made', { made });
    await page.waitForLoadState('domcontentloaded').catch(() => undefined);
    await page.waitForTimeout(400);
    if (!/^http:\/\/(localhost|127\.0\.0\.1):3000\//.test(page.url())) {
      rec.note('escaped', { url: page.url() });
      break;
    }
    const stuck = await settle(page, at);
    if (stuck) probes.push(stuck);
    probes.push(...(await tryRecovery(page, at, (name) => {
      rec.note('harness-retry', { name });
      rec.trace.push({ burst: index, kind: 'harness', action: 'retry', name });
    }, (on) => { rec.state.harness = on; })));
    await shot(`burst-${String(index).padStart(2, '0')}`);
  }
  return probes;
}

type Outcome =
  | { failureClass: 'infrastructure'; reason: string }
  | { probes: Finding[]; operations: OperationReport; builtAtStart: boolean | null; startUrl: string };

/** Network errors that mean the backend stopped answering (not a request the page or the harness cancelled). */
const LOST = /ERR_CONNECTION_(REFUSED|RESET|CLOSED)|ERR_EMPTY_RESPONSE|ERR_ADDRESS_UNREACHABLE/;
const endpoint = (url: unknown) => String(url).split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');

/**
 * The first request the backend stopped answering: an endpoint that answered earlier in the run and is then refused.
 * An endpoint that never answered is not counted (on the mocked API it is one no mock covers).
 */
function backendLost(notes: Recorder['notes']) {
  return notes.find(
    (n) =>
      n.phase !== 'setup' && n.kind === 'requestfailed' && String(n.url).startsWith('/api/') && LOST.test(String(n.error)) &&
      notes.some((a) => a.kind === 'api' && a.t < n.t && endpoint(a.url) === endpoint(n.url))
  );
}

/** A finding without its volatile part (the alerts shown with a stuck error), for comparing runs. */
const key = (f: Finding) => `${f.rule} ${f.detail.split(';')[0]}`;

function write(rec: Recorder, lane: Lane, options: Options, outcome: Outcome) {
  const explored = rec.notes.filter((n) => n.phase !== 'setup');
  const count = (kind: string) => explored.filter((n) => n.kind === kind).length;
  const tally = (items: string[]) => items.reduce<Record<string, number>>((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {});
  const actions = rec.trace.filter((e) => e.kind !== 'domain' && e.kind !== 'restart' && e.kind !== 'harness');
  const acted = actions.filter((e) => e.kind !== 'miss');
  const findings = 'probes' in outcome ? judge([...fromNotes(rec.notes), ...outcome.probes]) : [];
  const failing = findings.filter((f) => !f.allowed);
  const failureKeys = [...new Set(failing.map(key))].sort();
  const lost = backendLost(rec.notes);
  const infrastructure = 'reason' in outcome ? outcome.reason : lost ? `the backend stopped answering: ${lost.method} ${lost.url} ${lost.error}` : undefined;
  const instrumentation =
    'probes' in outcome && (acted.length === 0 ? 'the runner performed no action' : count('escaped') ? 'a page left the application' : undefined);
  const failureClass = infrastructure ? 'infrastructure' : instrumentation ? 'instrumentation' : failing.length ? 'application' : undefined;
  // A replay is compared only when it ran every burst on a working stack.
  const ranToEnd = !infrastructure && !count('escaped') && !count('interrupted');
  // Per burst, attempts the runner made but the trace lacks, or the trace holds but the runner did not make.
  const unrecorded = explored
    .filter((n) => n.kind === 'attempts-made')
    .reduce((sum, n) => sum + Math.abs(Number(n.made) - actions.filter((e) => e.burst === n.burst).length), 0);
  const operations = 'operations' in outcome ? outcome.operations : undefined;
  const unfinished = operations ? Object.entries(operations).filter(([, o]) => o.outcomes.some((x) => x.includes('unfinished'))).map(([op]) => op) : [];
  const reached = operations ? lane.operations.filter((op) => operations[op].started > 0) : [];
  const summary = {
    revision: revision(),
    runner: options.runner.name,
    profile: options.profile,
    lane: lane.id,
    mode: lane.mode,
    ...(lane.mode === 'route' ? { route: lane.route } : { journey: lane.journey, checkpoint: lane.checkpoint }),
    stage: lane.stage,
    seed: lane.seed,
    budget: options.budget,
    burstSize: BURST,
    verdict: failureClass ? 'fail' : 'pass',
    failureClass,
    reason: infrastructure ?? (instrumentation || undefined),
    failing: failureKeys,
    allowed: findings.filter((f) => f.allowed).map((f) => `${key(f)} (allowed: ${f.allowed})`),
    findings,
    flags: [
      ...(lane.operations.length && operations && !reached.length ? [`reached none of its declared operations: ${lane.operations.join(', ')}`] : []),
      ...(unrecorded ? [`${unrecorded} attempts differ between the runner's count and the trace`] : []),
      ...(count('interrupted') ? [`${count('interrupted')} bursts were interrupted`] : []),
      ...(unfinished.length ? [`started but not finished when read back: ${unfinished.join(', ')}`] : []),
    ],
    attempted: actions.length,
    acted: acted.length,
    bySpecies: tally(actions.map((e) => (e.kind === 'miss' ? `miss ${e.species}` : e.kind === 'pointer' ? `pointer ${e.type}` : e.kind))),
    domainActions: rec.trace.filter((e) => e.kind === 'domain').length,
    restarts: rec.trace.filter((e) => e.kind === 'restart').length,
    declaredOperations: lane.operations,
    operations,
    clustersBuiltAtStart: 'builtAtStart' in outcome ? outcome.builtAtStart : null,
    views: [...rec.views].sort(),
    dialogs: [...rec.dialogs].sort(),
    controls: [...new Set(acted.flatMap((e) => ('target' in e && e.target?.control ? [e.target.control] : [])))].sort(),
    writes: tally(explored.filter((n) => n.kind === 'api' && n.method !== 'GET').map((n) => `${n.method} ${String(n.url).split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`)),
    apiRequests: count('api'),
    blockedExternal: count('blocked-external'),
    popups: count('popup'),
    escaped: count('escaped'),
    interrupted: count('interrupted'),
    harnessRetries: count('harness-retry'),
    unrecorded,
    replay: options.replay && {
      from: options.replay.from,
      ranToEnd,
      sameActions: ranToEnd && options.replay.divergences.length === 0,
      firstDivergence: options.replay.divergences[0],
      divergences: options.replay.divergences.length,
      resolvedByControl: options.replay.byControl?.length ?? 0,
      sameFailures: ranToEnd && JSON.stringify(failureKeys) === JSON.stringify(options.replay.originalFailures),
      // A recorded miss found no target, so the replay has nothing to perform or compare for it.
      notCompared: rec.trace.filter((e) => e.kind === 'miss').length,
      originalFailures: options.replay.originalFailures,
    },
  };
  const jsonl = (items: unknown[]) => items.map((i) => JSON.stringify(i)).join('\n');
  writeFileSync(path.join(options.dir, 'trace.jsonl'), jsonl(rec.trace));
  writeFileSync(path.join(options.dir, 'events.jsonl'), jsonl(rec.notes));
  writeFileSync(path.join(options.dir, 'summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}

/** Reads a recorded trace and its summary's failures, for a replay. */
export function loadRecording(dir: string): { trace: TraceEntry[]; failing: string[]; budget: number } {
  const trace = readFileSync(path.join(dir, 'trace.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TraceEntry);
  const summary = JSON.parse(readFileSync(path.join(dir, 'summary.json'), 'utf8')) as { failing?: string[]; budget: number };
  return { trace, failing: summary.failing ?? [], budget: summary.budget };
}
