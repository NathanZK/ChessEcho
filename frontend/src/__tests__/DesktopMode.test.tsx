import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import LoginPage from '../app/login/page';
import RegisterPage from '../app/register/page';
import { Header } from '../components/Header';
import { EngineNotice } from '../desktop/EngineNotice';
import { useAccountSession } from '../hooks/useAccountSession';
import { pollJobStatus } from '../services/api';
import { activeAccountStore, activeUsernameStore } from '../utils/browserStores';

// The build flag, switchable per test: the desktop build by default, the web build where a test says so.
const mode = vi.hoisted(() => ({ desktop: true }));
vi.mock('@/desktop/desktopMode', () => ({
  get DESKTOP_MODE() {
    return mode.desktop;
  },
}));

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const respond = (status: number, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

/** Answers each API path from [routes]; the backend is the only thing replaced. */
function serve(routes: Record<string, () => Response | Promise<Response>>) {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname.replace(/^\/api/, '');
    return (routes[path] ?? (() => respond(404)))();
  });
}

const requestsTo = (path: string) =>
  vi.mocked(fetch).mock.calls.filter(([url]) => new URL(String(url)).pathname === `/api${path}`).length;

const ACCOUNT = { id: 'a1', platform: 'CHESS_COM', username: 'hikaru' };

beforeEach(() => {
  mode.desktop = true;
  localStorage.clear();
  activeAccountStore.set(undefined);
  activeUsernameStore.set(undefined);
  document.cookie = 'XSRF-TOKEN=csrf; path=/';
  router.push.mockReset();
  router.replace.mockReset();
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => vi.unstubAllGlobals());

describe('the header account area', () => {
  const props = {
    activeTab: 'weaknesses' as const,
    setActiveTab: vi.fn(),
    sessionStatus: 'authenticated' as const,
    accountStatus: 'connected' as const,
    connectedAccount: ACCOUNT,
    email: 'player@example.com',
    onDisconnect: vi.fn(),
  };

  it('offers no sign-out and shows no address in the desktop build, only the Chess.com account', () => {
    render(<Header {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /account menu/i }));

    expect(screen.getByText('hikaru')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(screen.queryByText('player@example.com')).not.toBeInTheDocument();
    expect(screen.queryByText(/signed in/i)).not.toBeInTheDocument();
  });

  it.each(['error', 'unauthenticated'] as const)('links to no sign-in or registration page when the session is %s', (sessionStatus) => {
    render(<Header {...props} sessionStatus={sessionStatus} connectedAccount={undefined} accountStatus="unconnected" />);

    expect(screen.queryByRole('link', { name: /sign in|register/i })).not.toBeInTheDocument();
  });

  it('keeps sign-out, the address and the sign-in links in the web build', () => {
    mode.desktop = false;
    const { unmount } = render(<Header {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /account menu/i }));

    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.getByText('player@example.com')).toBeInTheDocument();
    expect(screen.getByText('Signed in to ChessProbe')).toBeInTheDocument();
    unmount();

    render(<Header {...props} sessionStatus="unauthenticated" connectedAccount={undefined} accountStatus="unconnected" />);
    expect(screen.getByRole('link', { name: 'Sign In' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Register' })).toBeInTheDocument();
  });
});

describe('a 401 on a data request', () => {
  /** A signed-in, connected session whose later `GET /api/me` answers come from [later], and whose job read is a 401. */
  async function signedInSession(later: Response[]) {
    const sessions = [respond(200, { userId: 'local' }), ...later];
    serve({
      '/me': () => sessions.shift() ?? respond(500),
      '/accounts': () => respond(200, [ACCOUNT]),
      '/jobs/j1': () => respond(401),
    });
    const hook = renderHook(() => useAccountSession());
    await waitFor(() => expect(hook.result.current.accountStatus).toBe('connected'));
    return hook.result;
  }

  const rejectedRead = () => act(async () => void (await pollJobStatus('j1').catch(() => undefined)));

  it('asks for the session again in the desktop build and carries on signed in', async () => {
    const session = await signedInSession([respond(200, { userId: 'local' })]);

    await rejectedRead();

    await waitFor(() => expect(requestsTo('/me')).toBe(2));
    expect(session.current.sessionStatus).toBe('authenticated');
    expect(session.current.sessionNotice).toBeUndefined();
    expect(session.current.connectedAccount).toEqual(ACCOUNT);
  });

  it('asks only once for several rejected reads at the same time', async () => {
    await signedInSession([respond(200, { userId: 'local' })]);

    await act(async () => {
      await Promise.all([1, 2, 3].map(() => pollJobStatus('j1').catch(() => undefined)));
    });

    await waitFor(() => expect(requestsTo('/jobs/j1')).toBe(3));
    expect(requestsTo('/me')).toBe(2);
  });

  it.each([401, 500])('shows the error state, never a signed-out notice, when the session then answers %s', async (status) => {
    const session = await signedInSession([respond(status)]);

    await rejectedRead();

    await waitFor(() => expect(session.current.sessionStatus).toBe('error'));
    expect(session.current.sessionNotice).toBeUndefined();
    expect(requestsTo('/me')).toBe(2);
  });

  it('signs the web build out with its notice, without asking again', async () => {
    mode.desktop = false;
    const session = await signedInSession([]);

    await rejectedRead();

    await waitFor(() => expect(session.current.sessionStatus).toBe('unauthenticated'));
    expect(session.current.sessionNotice).toBe('expired');
    expect(requestsTo('/me')).toBe(1);
  });
});

describe('the engine notice', () => {
  const status = (engine: unknown) => respond(200, { ready: true, version: '0.1.0', engine });

  /** Renders the notice and lets its one request settle. */
  async function renderSettled() {
    await act(async () => {
      render(<EngineNotice />);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('says analysis is unavailable, with the reason, when the engine did not start', async () => {
    serve({ '/desktop/status': () => status({ available: false, message: 'No engine binary was found.' }) });
    await renderSettled();

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The chess engine could not be started, so analysis is unavailable. No engine binary was found.'
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(requestsTo('/desktop/status')).toBe(1);
  });

  it('says so without a reason when the backend gives none', async () => {
    serve({ '/desktop/status': () => status({ available: false, message: null }) });
    await renderSettled();

    expect(screen.getByRole('alert').textContent?.trim()).toBe(
      'The chess engine could not be started, so analysis is unavailable.'
    );
  });

  it.each([
    ['the engine is available', () => status({ available: true, message: null })],
    ['the backend refuses the request', () => respond(500)],
    ['the request fails', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('shows nothing when %s', async (_case, answer) => {
    serve({ '/desktop/status': answer });
    await renderSettled();

    expect(requestsTo('/desktop/status')).toBe(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('the sign-in and registration pages', () => {
  it.each([
    ['sign-in', LoginPage],
    ['registration', RegisterPage],
  ])('the desktop build leaves the %s page for the app without showing a form', async (_name, Page) => {
    // The session cannot be read: the page must not depend on it.
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));

    render(<Page />);

    await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
    expect(new URL(router.replace.mock.calls[0][0], window.location.origin).pathname).toBe('/');
    expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in|create account/i })).not.toBeInTheDocument();
  });

  it('the web build still shows a guest the sign-in form', async () => {
    mode.desktop = false;
    serve({ '/me': () => respond(401) });

    render(<LoginPage />);

    expect(await screen.findByLabelText(/email/i)).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
