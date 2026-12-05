import type { Page } from '@playwright/test';
import type { Runner } from './explore';
import { replayMove } from './operations';
import type { TraceEntry } from './trace';

/*
 * Replays a recorded trace without the runner that made it (#967, criterion 11). Each entry's target is resolved from
 * its recorded path and label, waiting up to REPLAY_WAIT_MS for it to render. When the element is gone but the control
 * it belonged to is there with the same label (React re-creates a piece's SVG, not its square), the event goes to the
 * control and is counted as resolved by control. The first entry with neither is the first divergence. Replay goes on
 * after a divergence, so failures can still be compared.
 */

const REPLAY_WAIT_MS = 2_000;
const DELAY_MS = 25;
/** Playwright's errors when the document an evaluate ran in was replaced by a navigation. */
const NAVIGATED = /Execution context was destroyed|Target page, context or browser has been closed|frame was detached/i;

export type Divergence = { index: number; burst: number; entry: TraceEntry; reason: string };

export function replayRunner(trace: TraceEntry[]): Runner & { divergences: Divergence[]; byControl: number[] } {
  const divergences: Divergence[] = [];
  const byControl: number[] = [];
  return {
    name: 'replay',
    divergences,
    byControl,
    async burst(page, burst) {
      for (const [index, entry] of trace.entries()) {
        if (entry.burst !== burst.index || entry.kind === 'harness') continue;
        await page.waitForTimeout(DELAY_MS);
        const reason = await perform(page, entry, burst.start);
        if (reason === 'control') byControl.push(index);
        else if (reason) divergences.push({ index, burst: entry.burst, entry, reason });
        burst.record(entry);
      }
    },
  };
}

/** Performs one entry; returns why it could not be performed, 'control' when only its control was found, or ''. */
async function perform(page: Page, entry: TraceEntry, start: string): Promise<string> {
  if (entry.kind === 'miss' || entry.kind === 'harness') return '';
  if (entry.kind === 'scroll') {
    await page.evaluate(({ x, y }) => window.scrollTo(x, y), entry).catch(() => undefined);
    return '';
  }
  // The start URL of this run: ids in the recorded one belong to the stack the trace was recorded on.
  if (entry.kind === 'restart') {
    return page.goto(start, { waitUntil: 'domcontentloaded' }).then(() => '', (error) => `restart failed: ${String(error).split('\n')[0]}`);
  }
  if (entry.kind === 'domain') return (await replayMove(page, entry)) ? '' : 'board or square not found';
  if (!entry.target) return 'no target was recorded';
  // Wait for the target without dispatching anything: a navigation during the wait is not a performed action.
  const deadline = Date.now() + REPLAY_WAIT_MS;
  const find = () =>
    page
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- harness browser global
      .evaluate((t) => !!((window as any).__explore.resolve(t) ?? (window as any).__explore.resolveControl(t)), entry.target)
      .catch(() => false);
  while (!(await find()) && Date.now() < deadline) await page.waitForTimeout(50);
  // Resolve again and dispatch in one synchronous step.
  const done: false | 'exact' | 'control' | string = await page
    .evaluate((e) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- harness browser global
      const ex = (window as any).__explore;
      const exact = ex.resolve(e.target);
      const el = exact ?? ex.resolveControl(e.target);
      if (!el) return false;
      if (e.kind === 'pointer') ex.pointer(el, e.type, e.x, e.y);
      else ex.fill(el, e.value, e.result);
      return exact ? 'exact' : 'control';
    }, entry)
    // The event can start a navigation that ends this document while it is dispatched. Any other error is not a dispatch.
    .catch((error) => (NAVIGATED.test(String(error)) ? ('exact' as const) : `evaluate failed: ${String(error).split('\n')[0]}`));
  if (done === 'control') return 'control';
  if (typeof done === 'string' && done !== 'exact') return done;
  return done ? '' : `target not found: ${entry.target.tag} "${entry.target.label}" at ${entry.target.path}`;
}
