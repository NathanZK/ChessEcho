import { execSync } from 'node:child_process';
import { expect, type Page, type Response } from '@playwright/test';
import { setupJourneyApiMocks, type MockOptions } from '../fixtures/mockApi';

/*
 * One journey, two backends (issue #911). A journey's happy path is written once, in `journeys/happy/`, and
 * runs against the mocked API (the default) or the real backend (`JOURNEY_BACKEND=real`, used by
 * `npm run test:e2e:docker`). Because the same code runs on both, the mock contract cannot drift from the
 * real one: a mock that stops matching the backend fails the real run.
 *
 * Rules that keep a happy path honest on both backends:
 *   - it never types an expected value; it reads what the page received (`observe`) and compares the page to it;
 *   - every result is checked to be populated before it is compared (`populated`): an empty list is a failure,
 *     never a pass;
 *   - what the decided design (#851) has not built yet goes in `pending(...)`, which must fail until it is
 *     built and then reports that the marker is stale.
 */

export const REAL = process.env.JOURNEY_BACKEND === 'real';
export const E2E_USERNAME = 'e2e_player';
const API_BASE = process.env.E2E_API_BASE || 'http://localhost:8080/api';

/** The mock data a happy path needs; real mode ignores it and uses what the real import produced. */
export type HappyMocks = MockOptions;

type ApiResult<T = unknown> = { status: number; data: T };

/** Calls the real backend with the page's own cookies, adding the CSRF header the backend requires. */
export async function api<T = unknown>(page: Page, method: 'GET' | 'POST', path: string, body?: unknown): Promise<ApiResult<T>> {
  const context = page.context();
  let cookies = await context.cookies(API_BASE);
  if (!cookies.some((c) => c.name === 'XSRF-TOKEN')) {
    await context.request.get(`${API_BASE}/me`);
    cookies = await context.cookies(API_BASE);
  }
  const xsrf = cookies.find((c) => c.name === 'XSRF-TOKEN')?.value ?? '';
  const response = await context.request.fetch(`${API_BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': xsrf },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // no body
  }
  return { status: response.status(), data: data as T };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(label: string, timeoutMs: number, probe: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(1_000);
  }
}

/** Registers a fresh user on the real backend; the page is then signed in. */
async function registerFreshUser(page: Page): Promise<void> {
  const email = `e2e_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
  const registered = await api(page, 'POST', '/register', { email, password: 'Password123!' });
  expect(registered.status, 'register').toBe(201);
}

type Account = { id: string; platform: string; username: string };

async function connectAccount(page: Page): Promise<Account> {
  const connected = await api<Account>(page, 'POST', '/accounts', { platform: 'CHESS_COM', username: E2E_USERNAME });
  expect([200, 201], 'connect account').toContain(connected.status);
  return connected.data;
}

async function importGames(page: Page, account: Account): Promise<string> {
  const started = await api<{ jobId: string }>(page, 'POST', '/games/import', {
    accountId: account.id,
    username: account.username,
    timeControls: ['BLITZ'],
    playerColor: 'BOTH',
  });
  expect(started.status, 'start import').toBe(202);
  const job = await until('the import to finish', 60_000, async () => {
    const polled = await api<{ status: string; gamesImported: number; gamesSkipped: number }>(page, 'GET', `/jobs/${started.data.jobId}`);
    return ['COMPLETED', 'FAILED'].includes(polled.data.status) ? polled.data : undefined;
  });
  expect(job.status, 'import job').toBe('COMPLETED');
  // Games already in the shared database are skipped, so a repeat import is still a populated one.
  expect(job.gamesImported + job.gamesSkipped, 'games imported or already present').toBeGreaterThan(0);
  return started.data.jobId;
}

async function analyseGames(page: Page, jobId: string): Promise<void> {
  await api(page, 'POST', '/analysis/trigger', { jobId });
  await until('the analysis to finish', 120_000, async () => {
    const polled = await api<{ analysisStatus: string }>(page, 'GET', `/jobs/${jobId}`);
    return ['COMPLETED', 'FAILED'].includes(polled.data.analysisStatus) ? polled.data : undefined;
  });
}

type Cluster = { clusterId: string; clusterType: 'STRUCTURAL' | 'DYNAMIC' };

/**
 * Waits until the stored continuations that Dynamic clusters are built from have all been prepared.
 *
 * TEMPORARY harness shortcut: the backend keeps the first cluster snapshot it builds, so building before the
 * continuations are ready freezes a thin Dynamic snapshot, and no API says when they are ready. It reads the
 * table through the compose stack. Replace it with the import job's "positions prepared" count when backend
 * #908 lands.
 */
async function waitForContinuations(): Promise<void> {
  const project = process.env.E2E_COMPOSE_PROJECT || 'chessecho-e2e';
  // "completed,in-flight": a worker marks a position PENDING while it holds it, so the wait needs none in flight.
  const counts = () => {
    const [completed, inFlight] = execSync(
      `docker compose -p ${project} exec -T postgres psql -U chessprobe -d chessprobe -At -F , -c "select count(*) filter (where status = 'COMPLETED'), count(*) filter (where status in ('PENDING', 'PROCESSING')) from position_continuation_artifact"`
    )
      .toString()
      .trim()
      .split(',')
      .map(Number);
    return { completed, inFlight };
  };
  let last = -1;
  let steady = 0;
  const states = () =>
    execSync(
      `docker compose -p ${project} exec -T postgres psql -U chessprobe -d chessprobe -At -c "select status, coalesce(termination_reason, '-'), left(coalesce(error_message, '-'), 120), count(*) from position_continuation_artifact group by 1, 2, 3"`
    )
      .toString()
      .trim()
      .replace(/\n/g, '; ');
  await until('the stored continuations to be prepared', 300_000, async () => {
    const { completed, inFlight } = counts();
    steady = completed > 0 && inFlight === 0 && completed === last ? steady + 1 : 0;
    last = completed;
    return steady >= 4 ? completed : undefined;
  }).catch((error) => {
    throw new Error(`${(error as Error).message} (artifact rows by status: ${states()})`);
  });
}

/** Builds clusters until both types are populated: stored continuations for the Dynamic type arrive in the background. */
async function buildClusters(page: Page, accountId: string): Promise<Cluster[]> {
  await waitForContinuations();
  let seen = 'no build finished';
  try {
    return await until('both cluster types to be populated', 60_000, async () => {
      const started = await api<{ jobId: string }>(page, 'POST', '/weaknesses/recurring/discover', { accountId });
      if (started.status !== 202) {
        seen = `discover answered ${started.status}`;
        return undefined;
      }
      const job = await until('the cluster build to finish', 60_000, async () => {
        const polled = await api<{ status: string }>(page, 'GET', `/weaknesses/recurring/jobs/${started.data.jobId}`);
        return ['COMPLETED', 'FAILED', 'CANCELLED'].includes(polled.data.status) ? polled.data : undefined;
      });
      if (job.status !== 'COMPLETED') {
        seen = `build ${job.status}`;
        return undefined;
      }
      const list = await api<Cluster[]>(page, 'GET', `/weaknesses/recurring?accountId=${accountId}`);
      const types = new Set((list.data ?? []).map((c) => c.clusterType));
      seen = `${(list.data ?? []).length} clusters, types: ${[...types].join(',') || 'none'}`;
      return types.has('STRUCTURAL') && types.has('DYNAMIC') ? list.data : undefined;
    });
  } catch (error) {
    throw new Error(`${(error as Error).message} (last result: ${seen})`);
  }
}

export type Stage = 'signedIn' | 'connected' | 'imported' | 'analysed' | 'clustered';
const ORDER: Stage[] = ['signedIn', 'connected', 'imported', 'analysed', 'clustered'];

/**
 * Brings the journey to the state its happy path starts from.
 * Mock mode installs the mocks. Real mode does the same through the real backend's own API, so the data a
 * walk sees is what the real import, analysis and cluster build produced.
 */
export async function prepare(page: Page, upTo: Stage, mocks: HappyMocks = {}): Promise<void> {
  if (!REAL) {
    await setupJourneyApiMocks(page, { authenticated: true, ...mocks });
    return;
  }
  const reach = (stage: Stage) => ORDER.indexOf(stage) <= ORDER.indexOf(upTo);
  await registerFreshUser(page);
  if (!reach('connected')) return;
  const account = await connectAccount(page);
  if (!reach('imported')) return;
  // Games already in the shared database are skipped by the importer, so every run can import first.
  const jobId = await importGames(page, account);
  if (!reach('analysed')) return;
  await analyseGames(page, jobId);
  if (!reach('clustered')) return;
  const clusters = await buildClusters(page, account.id);
  populated(clusters, 'clusters of both types');
}

/** An empty result is a failure, never a pass: call this on every list before comparing it. */
export function populated<T>(items: readonly T[] | undefined | null, what: string): asserts items is readonly T[] {
  expect(items, `${what} came back`).toBeTruthy();
  expect(items!.length, `${what} must not be empty`).toBeGreaterThan(0);
}

/** Resolves with the JSON of the next response whose URL matches; use it before the action that triggers it. */
export function observe<T = unknown>(page: Page, pattern: RegExp, method = 'GET'): Promise<{ data: T; response: Response }> {
  return page
    .waitForResponse((r) => pattern.test(r.url()) && r.request().method() === method && r.ok(), { timeout: 10_000 })
    .then(async (response) => ({ data: (await response.json()) as T, response }));
}

/** Like `observe`, but waits for the first matching response whose JSON passes `accept` (for example a job that has finished). */
export function observeWhere<T = unknown>(page: Page, pattern: RegExp, accept: (data: T) => boolean, method = 'GET'): Promise<T> {
  return page
    .waitForResponse(
      async (r) => {
        if (!pattern.test(r.url()) || r.request().method() !== method || !r.ok()) return false;
        try {
          return accept((await r.json()) as T);
        } catch {
          return false;
        }
      },
      { timeout: 25_000 }
    )
    .then(async (response) => (await response.json()) as T);
}

/**
 * Wraps steps the decided design (#851) has not built yet. They must fail today; once they pass, this throws so
 * the marker is removed. It keeps a happy path's built steps strict while the unbuilt ones wait.
 */
export async function pending(reason: string, steps: () => Promise<void>): Promise<void> {
  let failed = false;
  try {
    await steps();
  } catch (error) {
    failed = true;
    // PENDING_VERBOSE=1 prints why each one fails, to check it fails for the reason it names and not a typo.
    if (process.env.PENDING_VERBOSE) console.log(`[pending] ${reason}\n  -> ${String(error instanceof Error ? error.message : error).split('\n').slice(0, 3).join(' | ')}`);
  }
  if (!failed) throw new Error(`Now built, remove the pending marker: ${reason}`);
}
