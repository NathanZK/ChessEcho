import { describe, expect, it } from 'vitest';
import { authPageHref, safeNextPath } from '../utils/postAuthRedirect';

describe('safeNextPath', () => {
  it.each(['/#long-decisions', '/#weaknesses', '/?x=1#import', '/'])('accepts the in-app path %s', (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    ['an absolute URL', 'https://evil.example/steal'],
    ['a scheme-less host', 'evil.example/steal'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash form', '/\\evil.example'],
    ['an encoded protocol-relative URL', '/%2Fevil.example'],
    ['an encoded backslash', '/%5Cevil.example'],
    ['a double-encoded protocol-relative URL', '/%252Fevil.example'],
    ['a fully encoded absolute URL', '%68ttps%3A%2F%2Fevil.example'],
    ['a javascript URL', 'javascript:alert(1)'],
    ['a control character', '/\t/evil.example'],
    ['the sign-in page', '/login'],
    ['the sign-in page with a query', '/login?next=/'],
    ['the registration page', '/register#x'],
    ['the registration page with a trailing slash', '/register/'],
    ['nothing', ''],
    ['an undefined value', undefined],
    ['a malformed escape', '/%E0%A4%A'],
  ])('refuses %s', (_label, value) => {
    expect(safeNextPath(value)).toBeNull();
  });
});

describe('authPageHref', () => {
  it('carries a safe next path, encoded', () => {
    expect(authPageHref('/login', '/#long-decisions')).toBe('/login?next=%2F%23long-decisions');
  });

  it('drops an unsafe next path', () => {
    expect(authPageHref('/register', '//evil.example')).toBe('/register');
  });
});
