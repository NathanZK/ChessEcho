import type { Page, Request, Response } from '@playwright/test';
import { EXCLUSIONS, installPageHelpers, type TraceEntry } from './trace';

/*
 * Evidence capture and the scope guard (#967), independent of the runner. Everything the page does is noted with the
 * phase (setup, explore, recovery) and burst it happened in.
 */

export type Phase = 'setup' | 'explore' | 'recovery';
export type Note = { t: number; phase: Phase; burst: number; kind: string } & Record<string, unknown>;

const API = /^http:\/\/(localhost|127\.0\.0\.1):8080\/api\//;
/**
 * Job states that say a job ended failed or unfinished, even over a 200: the backend's FAILED, PARTLY_FAILED and ERROR,
 * an account analysis STOPPED or PARTLY_ANALYSED (AccountAnalysisDtos.kt), a game PARTLY_ANALYZED (GameAnalysisDtos.kt).
 * Only top-level fields are read: lists also show older results. Operations the run started are read back separately.
 */
export const FAILED_STATES = new Set(['FAILED', 'PARTLY_FAILED', 'ERROR', 'STOPPED', 'PARTLY_ANALYSED', 'PARTLY_ANALYZED']);
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

export const short = (url: string) => url.replace(/^http:\/\/(localhost|127\.0\.0\.1):(3000|8080)/, '');

export type Recorder = Awaited<ReturnType<typeof arm>>;

/** Attaches capture and the scope guard. Call before the first navigation. */
export async function arm(page: Page) {
  const notes: Note[] = [];
  const trace: TraceEntry[] = [];
  const views = new Set<string>();
  const dialogs = new Set<string>();
  /** JSON bodies of API answers, by path; the domain actions and operation checks read them. */
  const bodies: { phase: Phase; by?: 'harness'; method: string; url: string; status: number; json: unknown; sent?: unknown }[] = [];
  // `harness` is on while the harness presses a retry; requests started then are tagged `by: 'harness'`.
  const state = { phase: 'setup' as Phase, burst: -1, harness: false };
  const byHarness = new WeakSet<Request>();
  page.on('request', (r) => {
    if (state.harness) byHarness.add(r);
  });
  const note = (kind: string, data: Record<string, unknown> = {}) =>
    notes.push({ t: Date.now(), phase: state.phase, burst: state.burst, kind, ...data });

  await guardScope(page, note);
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') note(`console-${m.type()}`, { text: m.text().slice(0, 500) });
  });
  page.on('pageerror', (e) => note('pageerror', { text: String(e.stack ?? e).slice(0, 1500) }));
  page.on('requestfailed', (r) =>
    note('requestfailed', { method: r.method(), url: short(r.url()), error: r.failure()?.errorText, ...(byHarness.has(r) ? { by: 'harness' } : {}) })
  );
  page.on('response', (r) => {
    const by = byHarness.has(r.request()) ? { by: 'harness' as const } : {};
    void onResponse(r, (kind, data) => note(kind, { ...data, ...by }), (body) => bodies.push({ phase: state.phase, ...by, ...body }));
  });
  await page.exposeFunction('__exploreRecord', (json: string) => trace.push({ burst: state.burst, ...JSON.parse(json) }));
  /** The latest view and dialog, kept during setup too: the start view counts once exploration begins. */
  const seen = { view: '', dialog: '' };
  const count = () => {
    if (seen.view) views.add(seen.view);
    if (seen.dialog) dialogs.add(seen.dialog);
  };
  await page.exposeFunction('__exploreSeen', (view: string, dialog: string) => {
    Object.assign(seen, { view, dialog });
    if (state.phase !== 'setup') count();
  });
  await page.addInitScript(installPageHelpers, EXCLUSIONS);
  await page.addInitScript(sampleViews);
  return { notes, trace, views, dialogs, bodies, state, note, count };
}

async function guardScope(page: Page, note: (kind: string, data?: Record<string, unknown>) => void) {
  // Nothing but the local application and its backend: every other host is aborted before it is contacted.
  await page.context().route(
    (url) => !LOCAL_HOSTS.includes(url.hostname),
    (route) => {
      note('blocked-external', { url: route.request().url() });
      return route.abort('blockedbyclient');
    }
  );
  page.context().on('page', (popup) => {
    if (popup === page) return;
    note('popup', { url: popup.url() });
    void popup.close();
  });
  page.on('dialog', (d) => {
    note('js-dialog', { message: d.message() });
    void d.dismiss();
  });
}

type Body = { method: string; url: string; status: number; json: unknown; sent?: unknown };

async function onResponse(r: Response, note: (kind: string, data?: Record<string, unknown>) => void, keep: (body: Body) => void) {
  const url = r.url();
  if (!API.test(url)) return;
  const method = r.request().method();
  const status = r.status();
  const text = await r.text().catch(() => '');
  note('api', { method, url: short(url), status, sent: r.request().postData()?.slice(0, 300), body: status >= 400 ? text.slice(0, 500) : undefined });
  if (status >= 300) return;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return;
  }
  let sent: unknown;
  try {
    sent = r.request().postDataJSON();
  } catch {
    sent = r.request().postData();
  }
  keep({ method, url: short(url), status, json, sent });
  const fields = json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  const failed = ['status', 'state', 'analysisStatus'].find((k) => FAILED_STATES.has(String(fields[k])));
  if (failed) note('job-failed', { method, url: short(url), field: failed, value: fields[failed], body: text.slice(0, 500) });
}

/** Runs in every document: reports the view (route and heading) and the open dialog whenever they change. */
function sampleViews(): void {
  let last = '';
  setInterval(() => {
    const heading = document.querySelector('main h1, main h2, h1')?.textContent?.trim().slice(0, 60) ?? '';
    const view = `${location.hash.split('?')[0] || '/'} ${heading}`.trim();
    const open = document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]');
    const dialog = open
      ? `${open.getAttribute('role')} ${(open.getAttribute('aria-label') || open.querySelector('h1,h2,h3')?.textContent || '').trim().slice(0, 60)}`
      : '';
    if (`${view}|${dialog}` === last) return;
    last = `${view}|${dialog}`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- binding exposed by the harness
    void (window as any).__exploreSeen?.(view, dialog);
  }, 250);
}
