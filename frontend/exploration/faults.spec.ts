import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { OUT, explore, loadRecording, type Options, type Runner } from './explore';
import { gremlinsRunner } from './gremlins';
import type { Lane } from './lanes';
import type { Note, Recorder } from './capture';
import { confirmOperations, moveGroups } from './operations';
import { probe, type Rule } from './oracles';
import { replayRunner } from './replay';

/*
 * Proof that each failure rule fires (#967, criteria 4 and 6): every test injects one fault into an otherwise normal
 * lane and checks the lane reports it. Runs on the mocked API (no Docker): npx playwright test -c exploration faults.spec.ts
 */

const lane = (id: string, route: string, seed = 7): Lane => ({ id, mode: 'route', route, stage: 'clustered', seed, operations: [] });
const options = (id: string, extra: Partial<Options> = {}): Options => ({
  runner: gremlinsRunner('controls'),
  budget: 25,
  dir: path.join(OUT, 'faults', id),
  profile: 'controls',
  ...extra,
});
const CORS = { 'access-control-allow-origin': 'http://localhost:3000', 'access-control-allow-credentials': 'true', 'content-type': 'application/json' };

/** Runs the lane with the fault and checks the rule fired in the phase the fault was injected in. */
async function expectRule(page: Page, id: string, route: string, rule: Rule, hook: Options['hook'], phase = 'explore') {
  const summary = await explore(page, lane(id, route), options(id, { hook }));
  const fired = summary.findings.filter((f) => !f.allowed && f.rule === rule);
  expect(fired.map((f) => f.phase), JSON.stringify(summary.findings, null, 1)).toContain(phase);
  expect(summary.failureClass).toBe('application');
  return summary;
}

/** Injects a response once exploration has started, and reloads so the page asks for it during exploration. */
const duringExploration = (url: string, status: number, body: object): Options['hook'] => async (p, at) => {
  if (at !== 'explore') return;
  await p.route(url, (r) => r.fulfill({ status, headers: CORS, body: JSON.stringify(body) }));
  await p.reload({ waitUntil: 'domcontentloaded' });
};

test('a 5xx fails the lane', async ({ page }) => {
  await expectRule(page, 'server-error', '/#weaknesses', 'server-error', duringExploration('**/api/weaknesses/recurring/freshness*', 500, {}));
});

test('an uncaught page error fails the lane', async ({ page }) => {
  await expectRule(page, 'page-error', '/#weaknesses', 'page-error', async (p, at) => {
    if (at === 'explore') await p.evaluate(() => document.addEventListener('click', () => setTimeout(() => { throw new Error('injected page error'); }), { once: true }));
  });
});

test('an unexpected 4xx fails the lane', async ({ page }) => {
  await expectRule(page, 'unexpected-4xx', '/#weaknesses', 'unexpected-4xx', duringExploration('**/api/weaknesses/recurring/freshness*', 422, {}));
});

// Every state the backend uses for a job that ended failed or unfinished, in the field it uses it in.
for (const [field, state] of [['status', 'FAILED'], ['state', 'STOPPED'], ['state', 'PARTLY_ANALYSED'], ['analysisStatus', 'PARTLY_ANALYZED']]) {
  test(`a job reported ${state} behind a 200 fails the lane`, async ({ page }) => {
    const job = duringExploration('**/api/weaknesses/recurring/jobs/active*', 200, { jobId: 'injected', [field]: state });
    const summary = await expectRule(page, `job-${state}`, '/#weaknesses', 'job-failed', job);
    expect(summary.failing.join('\n')).toContain(`${field}=${state}`);
  });
}

test('an error state its retry cannot clear fails the lane, and the retry is in the trace', async ({ page }) => {
  // A planted equivalent of the FEN finding: attempt counts can never load, so "Retry counts" cannot succeed.
  const summary = await expectRule(page, 'stuck-error', '/#puzzles', 'stuck-error', async (p, at) => {
    if (at !== 'explore') return;
    await p.route(/\/api\/puzzles\/([^/?]+\/)?attempt-count/, (r) => r.abort('failed'));
    await p.reload({ waitUntil: 'domcontentloaded' });
  });
  const harness = loadRecording(path.join(OUT, 'faults', 'stuck-error')).trace.filter((e) => e.kind === 'harness');
  expect(summary.harnessRetries).toBeGreaterThan(0);
  expect(harness, 'every retry the harness used is a trace entry').toHaveLength(summary.harnessRetries);
  const events = readFileSync(path.join(OUT, 'faults', 'stuck-error', 'events.jsonl'), 'utf8');
  const lines = events.split('\n').filter((l) => l.includes('attempt-count'));
  expect(lines.some((l) => l.includes('"by":"harness"')), "the retry's own requests are tagged as the harness's").toBe(true);
  // The reload after the run is not the harness's retry: the flag was switched off.
  expect(lines.some((l) => l.includes('"phase":"recovery"') && !l.includes('"by":"harness"')), 'requests after the retry are not tagged').toBe(true);
});

test("the retry probe ignores the puzzle's own Try again, which is a move retry and not an error state", async ({ page }) => {
  await page.setContent('<main><button data-testid="retry-puzzle-button">Try again</button><button>Retry counts</button></main>');
  expect((await probe(page)).retry).toEqual(['Retry counts']);
});

test('a backend that stops answering mid-run is an infrastructure failure, not an application one', async ({ page }) => {
  const summary = await explore(page, lane('backend-gone', '/#weaknesses'), options('backend-gone', {
    hook: async (p, at) => {
      if (at !== 'explore') return;
      await p.route(/:8080\/api\//, (r) => r.abort('connectionrefused'));
      await p.reload({ waitUntil: 'domcontentloaded' });
    },
  }));
  expect(summary.failureClass).toBe('infrastructure');
  expect(summary.reason).toMatch(/backend stopped answering/);
});

test('a view that stays loading fails the lane', async ({ page }) => {
  await expectRule(page, 'loading', '/#game-analysis', 'blank-or-loading', async (p, at) => {
    if (at !== 'explore') return;
    // Every data read hangs from here on (the session reads still answer), so whichever view the runner opens stays loading.
    await p.route(/\/api\/(?!me$|accounts$)/, (r) => (r.request().method() === 'GET' ? new Promise(() => {}) : r.fallback()));
    await p.reload({ waitUntil: 'domcontentloaded' });
  });
});

test('a blank view fails the lane', async ({ page }) => {
  await expectRule(page, 'blank', '/#weaknesses', 'blank-or-loading', async (p, at) => {
    if (at === 'explore') await p.evaluate(() => setInterval(() => document.querySelector('main')?.setAttribute('style', 'display:none'), 100));
  });
});

test('an application that does not come back after the run fails the lane', async ({ page }) => {
  await expectRule(page, 'no-recovery', '/#weaknesses', 'no-recovery', async (p, at) => {
    if (at === 'recovery') await p.route('http://localhost:3000/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  }, 'recovery');
});

test('requests to other hosts are blocked and recorded', async ({ page }) => {
  const summary = await explore(page, lane('scope', '/#weaknesses'), options('scope', {
    hook: async (p, at) => {
      if (at !== 'explore') return;
      await p.evaluate(async () => {
        await fetch('https://example.com/probe').catch(() => undefined);
        window.open('https://example.com/popup');
      });
      await p.waitForTimeout(1_000);
    },
  }));
  expect(summary.blockedExternal, 'external requests blocked').toBeGreaterThanOrEqual(2);
  expect(summary.popups, 'the popup was closed').toBe(1);
  expect(summary.escaped).toBe(0);
  // Sign out and links that leave the application are never targets.
  const reasons = await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- harness browser global
    const ex = (window as any).__explore;
    const link = Object.assign(document.createElement('a'), { href: 'https://www.chess.com/game/1', textContent: 'View game' });
    const button = Object.assign(document.createElement('button'), { textContent: 'Sign out' });
    document.body.append(link, button);
    return [ex.excluded(link), ex.excluded(button)];
  });
  expect(reasons.every(Boolean), reasons.join(' / ')).toBe(true);
});

test('a lane that cannot reach its start state is an infrastructure failure', async ({ page }) => {
  const never: Lane = { id: 'no-checkpoint', mode: 'checkpoint', journey: 'none', walk: async (p) => { await p.goto('/#weaknesses'); }, stage: 'clustered', checkpoint: 'nowhere', seed: 7, operations: [] };
  const summary = await explore(page, never, options('no-checkpoint'));
  expect(summary.failureClass).toBe('infrastructure');
  expect(summary.reason).toContain('nowhere');
});

test('a lane that records no action is an instrumentation failure', async ({ page }) => {
  const idle: Runner = { name: 'idle', burst: async () => {} };
  const summary = await explore(page, lane('idle', '/#weaknesses'), options('idle', { runner: idle }));
  expect(summary.failureClass).toBe('instrumentation');
  expect(summary.views, 'the start view counts though nothing changed it').toHaveLength(1);
});

test('attempts the runner made and the trace disagree on are reported per burst, never netted', async ({ page }) => {
  // Burst 0 loses one attempt; burst 1 records one more than it made. Summed, they would cancel out.
  const lossy: Runner = {
    name: 'lossy',
    async burst(_page, burst) {
      const recorded = burst.index === 0 ? 1 : 2;
      for (let i = 0; i < recorded; i += 1) burst.record({ burst: burst.index, kind: 'scroll', x: 0, y: 0 });
      return burst.index === 0 ? 2 : 1;
    },
  };
  const summary = await explore(page, lane('lossy', '/#weaknesses'), options('lossy', { runner: lossy, budget: 50 }));
  expect(summary.unrecorded).toBe(2);
  expect(summary.flags.join('\n')).toContain("2 attempts differ between the runner's count and the trace");
});

test('a replay that cannot reach its start state matches nothing', async ({ page }) => {
  const never: Lane = { id: 'replay-no-start', mode: 'checkpoint', journey: 'none', walk: async (p) => { await p.goto('/#weaknesses'); }, stage: 'clustered', checkpoint: 'nowhere', seed: 7, operations: [] };
  const replay = replayRunner([]);
  const summary = await explore(page, never, options('replay-no-start', { runner: replay, replay: { from: 'none', divergences: replay.divergences, originalFailures: [] } }));
  expect(summary.failureClass).toBe('infrastructure');
  expect(summary.replay).toMatchObject({ ranToEnd: false, sameActions: false, sameFailures: false });
});

test('a trace replays without its runner and reports where it diverges', async ({ page, browser }) => {
  const recorded = await explore(page, lane('recorded', '/#weaknesses'), options('recorded'));
  const trace = loadRecording(path.join(OUT, 'faults', 'recorded')).trace;
  const fresh = async () => (await browser.newContext({ baseURL: 'http://localhost:3000' })).newPage();
  expect(recorded.unrecorded, 'every Gremlins attempt is in the trace').toBe(0);
  expect(trace.length, 'the trace holds every attempt and harness action').toBe(recorded.attempted + recorded.domainActions + recorded.restarts + recorded.harnessRetries);

  const again = replayRunner(trace);
  const same = await explore(await fresh(), lane('replayed', '/#weaknesses'), options('replayed', { runner: again, replay: { from: 'recorded', divergences: again.divergences, originalFailures: recorded.failing } }));
  expect(same.replay?.firstDivergence, 'the same start replays without divergence').toBeUndefined();

  // The same trace with one target (and its control) that no longer exists: replay names that entry as the first divergence.
  const at = trace.findIndex((e) => e.kind === 'pointer');
  const broken = trace.map((e, i) => (i === at && e.kind === 'pointer' ? { ...e, target: { ...e.target, path: `${e.target.path} > i:nth-of-type(9)`, control: 'button not on the page' } } : e));
  const changed = replayRunner(broken);
  const diverged = await explore(await fresh(), lane('replayed-broken', '/#weaknesses'), options('replayed-broken', { runner: changed, replay: { from: 'recorded', divergences: changed.divergences, originalFailures: recorded.failing } }));
  expect(diverged.replay?.firstDivergence?.index).toBe(at);
  expect(diverged.replay?.firstDivergence?.reason).toMatch(/target not found/);

  // The same missing target while the page keeps reloading: a navigation during the wait is not a performed action.
  const reloading = replayRunner(broken);
  await explore(await fresh(), lane('replayed-reloading', '/#weaknesses'), options('replayed-reloading', {
    runner: reloading,
    replay: { from: 'recorded', divergences: reloading.divergences, originalFailures: recorded.failing },
    hook: async (p, at) => {
      if (at !== 'explore') return;
      const timer = setInterval(() => void p.reload().catch(() => undefined), 300);
      setTimeout(() => clearInterval(timer), 4_000);
    },
  }));
  expect(reloading.divergences.map((d) => d.index), 'the missing target diverges though the page navigated').toContain(at);

  // An event that could not be dispatched (the page threw) is a divergence, not a performed action.
  const broke = replayRunner(trace);
  const failing = await explore(await fresh(), lane('replayed-throws', '/#weaknesses'), options('replayed-throws', {
    runner: broke,
    replay: { from: 'recorded', divergences: broke.divergences, originalFailures: recorded.failing },
    hook: async (p, at) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- harness browser global
      if (at === 'explore') await p.evaluate(() => { (window as any).__explore.pointer = () => { throw new Error('injected dispatch failure'); }; });
    },
  }));
  expect(failing.replay?.sameActions).toBe(false);
  expect(failing.replay?.firstDivergence?.reason).toMatch(/evaluate failed: .*injected dispatch failure/);
});

test('a clean puzzles lane passes: moves, wrong or right, and their Try again are not failures', async ({ page }) => {
  // Seed 11 plays a random legal move in each of its first three bursts.
  const summary = await explore(page, lane('clean-puzzles', '/#puzzles', 11), options('clean-puzzles', { budget: 75 }));
  expect(summary.domainActions, 'moves were played').toBeGreaterThan(0);
  expect(summary.operations?.move.started, 'the board stored them as attempts').toBeGreaterThan(0);
  expect(summary.failureClass, JSON.stringify(summary.findings, null, 1)).toBeUndefined();
  expect(summary.harnessRetries).toBe(0);
});

type Body = Recorder['bodies'][number];
const note = (n: Partial<Note> & Record<string, unknown>): Note => ({ t: 0, phase: 'explore', burst: 0, kind: 'api', status: 200, ...n });
const attempt = (sent: Record<string, string>, extra: Partial<Body> = {}): Body =>
  ({ phase: 'explore', method: 'POST', url: '/api/puzzles/attempt', status: 200, json: {}, sent, ...extra }) as Body;

test("a move is read back at its position's colour, with the run's other attempts there subtracted", () => {
  const move = (attemptId: string, positionId: string) => ({ outcome: 'SUBMITTED', attemptId, positionId, accountId: 'acc' });
  const notes = [
    // The colour of a stored position comes from the answer the board sent with the same id ...
    note({ method: 'POST', url: '/api/puzzles/events', sent: '{"positionId":"p1","playerColor":"BLACK","submissionId":"a1"}' }),
    // ... or from the page's own attempt-count request for that position.
    note({ method: 'GET', url: '/api/puzzles/p2/attempt-count?accountId=acc&playerColor=WHITE' }),
  ];
  const bodies = [
    attempt(move('a1', 'p1')),
    attempt(move('a0', 'p1'), { phase: 'setup' }),
    attempt(move('h1', 'p1'), { by: 'harness' }),
    attempt({ ...move('e1', 'p1'), outcome: 'EXPIRED' }),
    attempt({ ...move('c1', 'p1'), outcome: 'CANCELLED' }),
    attempt(move('b1', 'p2')),
    attempt({ ...move('e2', 'p2'), outcome: 'EXPIRED' }),
    attempt(move('x1', 'p3')),
    attempt({ outcome: 'SUBMITTED', attemptId: 'f1', fen: 'some fen', playerColor: 'WHITE' }),
  ];
  const { started, unconfirmed, groups } = moveGroups(notes, bodies);
  expect(started).toBe(4);
  expect([...groups.keys()]).toEqual(['/puzzles/p1/attempt-count?accountId=acc&playerColor=BLACK', '/puzzles/p2/attempt-count?accountId=acc&playerColor=WHITE']);
  const p1 = groups.get('/puzzles/p1/attempt-count?accountId=acc&playerColor=BLACK');
  expect([...(p1?.moves ?? [])]).toEqual(['a1']);
  expect([...(p1?.others ?? [])].sort(), 'setup, harness and expired attempts are counted by the backend too; cancelled are not').toEqual(['a0', 'e1', 'h1']);
  expect([...(groups.get('/puzzles/p2/attempt-count?accountId=acc&playerColor=WHITE')?.others ?? [])], 'a coloured attempt that is not a move').toEqual(['e2']);
  expect(unconfirmed).toEqual(['x1: colour unknown, unconfirmed', 'f1: typed-in position, unconfirmed']);
});

test("operations a harness retry started are not credited to the exploration", async ({ page }) => {
  const start = (by?: 'harness') => ({
    note: note({ method: 'POST', url: '/api/games/import', ...(by ? { by } : {}) }),
    body: { phase: 'explore', method: 'POST', url: '/api/games/import', status: 202, json: { jobId: by ?? 'runner' }, ...(by ? { by } : {}) } as Body,
  });
  const runner = start();
  const harness = start('harness');
  const report = await confirmOperations(page, [runner.note, harness.note], [runner.body, harness.body]);
  expect(report.import).toMatchObject({ attempted: 1, started: 1 });
  expect(report.import.outcomes).toEqual(['runner: unconfirmed']);
});
