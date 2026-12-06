const EXTERNAL_HOSTS = new Set(['chess.com', 'www.chess.com', 'github.com', 'lichess.org']);

/** True for the only links the shell hands to the system browser. */
export function isExternalAllowed(raw: string): boolean {
  try {
    const url = new URL(raw);
    // `host` includes a non-default port, so those are refused too.
    return url.protocol === 'https:' && EXTERNAL_HOSTS.has(url.host);
  } catch {
    return false;
  }
}

/** True when `raw` is on the backend's own origin, the only place the window may navigate. */
export function isAppUrl(raw: string, origin: string): boolean {
  try {
    return new URL(raw).origin === origin;
  } catch {
    return false;
  }
}
