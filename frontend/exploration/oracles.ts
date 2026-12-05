import type { Page } from '@playwright/test';
import type { Note, Phase } from './capture';

/*
 * The failure rules a lane is judged by (#967, criterion 5). None of them predicts what the page should show: they
 * look only for failure signals (status codes, failed jobs, page errors, retry and loading states, a blank view).
 */

export type Rule = 'server-error' | 'page-error' | 'unexpected-4xx' | 'job-failed' | 'stuck-error' | 'blank-or-loading' | 'no-recovery';
export type Finding = { rule: Rule; detail: string; phase: Phase; burst: number; allowed?: string };

/** A loading indicator or blank view still present after this long is a failure. */
export const LOADING_BOUND_MS = 15_000;
/** An error state must be gone this long after its recovery action is used. */
export const RETRY_BOUND_MS = 10_000;

/**
 * Responses and messages that are correct behaviour, each with its reason. A finding matches on its detail, which is
 * `<status> <METHOD> <path with ids as :id>` for HTTP rules. Keep entries narrow: a broad entry hides real failures.
 */
export const ALLOWED: { rule: Rule; match: RegExp; reason: string }[] = [];

const generic = (url: string) => url.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');

/** Findings from what the page sent and received, from the start route or walk to the end of recovery. */
export function fromNotes(notes: Note[]): Finding[] {
  const found: Finding[] = [];
  for (const n of notes) {
    const at = { phase: n.phase, burst: n.burst };
    const status = Number(n.status);
    if (n.kind === 'api' && status >= 500) found.push({ rule: 'server-error', detail: `${status} ${n.method} ${generic(String(n.url))}`, ...at });
    if (n.kind === 'api' && status >= 400 && status < 500) {
      found.push({ rule: 'unexpected-4xx', detail: `${status} ${n.method} ${generic(String(n.url))}`, ...at });
    }
    if (n.kind === 'pageerror') found.push({ rule: 'page-error', detail: String(n.text).split('\n')[0], ...at });
    if (n.kind === 'job-failed') found.push({ rule: 'job-failed', detail: `${n.field}=${n.value} ${n.method} ${generic(String(n.url))}`, ...at });
  }
  return found;
}

/** Marks allowlisted findings with their reason; the rest fail the lane. */
export function judge(findings: Finding[]): Finding[] {
  return findings.map((f) => ({ ...f, allowed: ALLOWED.find((a) => a.rule === f.rule && a.match.test(f.detail))?.reason }));
}

type View = { blank: boolean; loading: string[]; retry: string[]; alerts: string[] };

/** What the page shows now: blank or not, loading indicators, enabled retry buttons, visible alerts. */
export function probe(page: Page): Promise<View> {
  return page.evaluate(() => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const text = (el: Element | null) => (el?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const root = document.querySelector('main') ?? document.body;
    const loading = [...document.querySelectorAll('[aria-busy="true"]')].filter(visible).map((el) => `busy: ${text(el)}`);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (/^\s*Loading\b/i.test(n.textContent ?? '') && n.parentElement && visible(n.parentElement)) loading.push(text(n.parentElement));
    }
    // The puzzle's "Try again" after a wrong move retries the puzzle; it is not the recovery of an error state.
    const retry = [...document.querySelectorAll('button:not([data-testid="retry-puzzle-button"])')]
      .filter((b) => visible(b) && !(b as HTMLButtonElement).disabled && /^(retry|try again)\b/i.test(b.getAttribute('aria-label') || text(b)))
      .map((b) => b.getAttribute('aria-label') || text(b));
    const alerts = [...document.querySelectorAll('[role="alert"]')].filter(visible).map(text).filter(Boolean);
    return { blank: !root || !visible(root) || (root as HTMLElement).innerText.trim().length === 0, loading, retry: [...new Set(retry)], alerts };
  });
}

/** Waits for the view to be non-blank with no loading indicator; a finding when it is not within the bound. */
export async function settle(page: Page, at: { phase: Phase; burst: number }, rule: Rule = 'blank-or-loading'): Promise<Finding | undefined> {
  const deadline = Date.now() + LOADING_BOUND_MS;
  let view: View | undefined;
  while (Date.now() < deadline) {
    view = await probe(page).catch(() => undefined);
    if (view && !view.blank && view.loading.length === 0) return undefined;
    await page.waitForTimeout(500);
  }
  const what = !view ? 'page did not answer' : view.blank ? 'blank view' : `still loading: ${view.loading.join(' | ')}`;
  return { rule, detail: `${what} after ${LOADING_BOUND_MS / 1000} s at ${page.url().replace(/^https?:\/\/[^/]+/, '')}`, ...at };
}

/**
 * Uses every visible retry action once; an error state that is still there after the bound is a finding. `harness`
 * is switched on while a retry and what it starts run, so those requests are not credited to the runner.
 */
export async function tryRecovery(
  page: Page,
  at: { phase: Phase; burst: number },
  onUse: (name: string) => void,
  harness: (on: boolean) => void = () => {}
): Promise<Finding[]> {
  const found: Finding[] = [];
  for (const name of (await probe(page).catch(() => undefined))?.retry ?? []) {
    const button = page.getByRole('button', { name, exact: true }).first();
    harness(true);
    let clicked = false;
    let cleared = false;
    try {
      clicked = await button.click({ timeout: 5_000 }).then(() => true, () => false);
      if (clicked) onUse(name);
      cleared = clicked && (await button.waitFor({ state: 'hidden', timeout: RETRY_BOUND_MS }).then(() => true, () => false));
      // A retry that clears and fails again within the bound shows the same button again.
      if (clicked) await page.waitForTimeout(1_500);
    } finally {
      harness(false);
    }
    if (!clicked) continue;
    if (!cleared || (await button.isVisible().catch(() => false))) {
      const alerts = (await probe(page).catch(() => undefined))?.alerts ?? [];
      found.push({ rule: 'stuck-error', detail: `"${name}" did not clear${alerts.length ? `; alerts: ${alerts.join(' | ')}` : ''}`, ...at });
    }
  }
  return found;
}

/** After exploration: a fresh load of the start URL must render, settle and show no error state. */
export async function checkRecovered(page: Page, url: string): Promise<Finding[]> {
  const at = { phase: 'recovery' as Phase, burst: -1 };
  try {
    await page.goto('about:blank');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  } catch (error) {
    return [{ rule: 'no-recovery', detail: `reload failed: ${String(error).split('\n')[0]}`, ...at }];
  }
  const stuck = await settle(page, at, 'no-recovery');
  if (stuck) return [stuck];
  const view = await probe(page);
  return view.retry.length ? [{ rule: 'no-recovery', detail: `error state after reload: ${view.retry.join(' | ')}`, ...at }] : [];
}
