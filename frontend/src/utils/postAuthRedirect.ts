import { withBasePath } from '@/demo/demoMode';

/** Where signing in lands with no `next` link (the Weakness Library) and where a new account lands (Import). */
export const DEFAULT_SIGN_IN_LANDING = '/#weaknesses';
export const DEFAULT_REGISTER_LANDING = '/#import';

const PLACEHOLDER_ORIGIN = 'http://chessprobe.invalid';
const AUTH_PATHS = new Set(['/login', '/register']);
const MAX_DECODE_PASSES = 3;

const isSameSitePath = (value: string): boolean => {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false;
  return !/[\u0000-\u001f\u007f]/.test(value);
};

/**
 * The in-app path a `next` link may send a freshly signed-in user to, or null when it must be ignored.
 *
 * Only a path on this site is accepted: no absolute URL, no protocol-relative `//host`, no backslash form and no
 * percent-encoded form of these (it is decoded a few times and every form must stay a plain in-app path). The sign-in
 * and registration pages themselves are refused so a link to them cannot bounce a signed-in user between the two.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass++) {
    if (!isSameSitePath(candidate)) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(candidate);
    } catch {
      return null;
    }
    if (decoded === candidate) break;
    candidate = decoded;
    if (pass === MAX_DECODE_PASSES) return null;
  }

  let url: URL;
  try {
    url = new URL(raw, PLACEHOLDER_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PLACEHOLDER_ORIGIN) return null;
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  if (AUTH_PATHS.has(pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The `/login` or `/register` link that returns to [nextPath] after signing in, or the bare page when it is unsafe. */
export function authPageHref(page: '/login' | '/register', nextPath: string | null | undefined): string {
  const safe = safeNextPath(nextPath);
  return safe ? `${page}?next=${encodeURIComponent(safe)}` : page;
}

/**
 * The sign-in or registration link for someone looking at [tab]: it returns them to that tab, the default tab too,
 * since a new account would otherwise land on Import (F160). It is for plain `<a>` links, so it carries the base path.
 */
export function authPageHrefForTab(page: '/login' | '/register', tab: string | undefined): string {
  return withBasePath(authPageHref(page, tab ? `/#${tab}` : null));
}
