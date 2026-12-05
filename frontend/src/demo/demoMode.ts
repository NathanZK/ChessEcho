/** True in the static demo build (#890): every request is answered from recorded data in the page, never a server. */
export const isDemo = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

/** The path the demo export is served under, such as `/ChessEcho/demo`; empty in the normal build. */
export const BASE_PATH = isDemo ? (process.env.NEXT_PUBLIC_BASE_PATH ?? '') : '';

/** A root-relative URL that Next does not prefix itself (plain `<a>`, `new Audio`), under the base path. */
export const withBasePath = (path: string): string => `${BASE_PATH}${path}`;

/** What the demo says wherever an answer would need the full app: a server, an engine, or data not recorded. */
export const DEMO_MESSAGE =
  'This needs the full ChessProbe app. The demo only has answers recorded from its sample games.';

const DEMO_UNSUPPORTED_EVENT = 'chessprobe:demo-unsupported';

/** Tells the demo notice to explain that the last action needs the full app. */
export function reportDemoUnsupported(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DEMO_UNSUPPORTED_EVENT));
}

/** Calls [listener] on each [reportDemoUnsupported]; returns the unsubscribe. */
export function onDemoUnsupported(listener: () => void): () => void {
  window.addEventListener(DEMO_UNSUPPORTED_EVENT, listener);
  return () => window.removeEventListener(DEMO_UNSUPPORTED_EVENT, listener);
}
