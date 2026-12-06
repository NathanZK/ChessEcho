import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const respond = (status: number, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

/** The API module as a build with [env] would load it. */
async function loadApi(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  return import('@/services/api');
}

const DESKTOP = { NEXT_PUBLIC_DESKTOP_MODE: 'true' };

describe('the API in the desktop build', () => {
  beforeEach(() => {
    document.cookie = 'XSRF-TOKEN=desktop-csrf; path=/';
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('asks its own origin, with the real fetch and the session cookie', async () => {
    const api = await loadApi(DESKTOP);
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { userId: 'local' }));

    await expect(api.fetchCurrentSession()).resolves.toMatchObject({ status: 'authenticated', userId: 'local' });

    expect(fetch).toHaveBeenCalledWith('/api/me', expect.objectContaining({ credentials: 'include' }));
  });

  it('asks NEXT_PUBLIC_API_URL instead when one is set', async () => {
    const api = await loadApi({ ...DESKTOP, NEXT_PUBLIC_API_URL: 'http://127.0.0.1:4555/api' });
    vi.mocked(fetch).mockResolvedValueOnce(respond(200));

    await api.fetchCurrentSession();

    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('http://127.0.0.1:4555/api/me');
  });

  it('leaves the web build asking the backend on its own port', async () => {
    const api = await loadApi({ NEXT_PUBLIC_DESKTOP_MODE: 'false' });
    vi.mocked(fetch).mockResolvedValueOnce(respond(200));

    await api.fetchCurrentSession();

    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('http://localhost:8080/api/me');
  });

  it('sends the CSRF cookie back as a header on a change', async () => {
    const api = await loadApi(DESKTOP);
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { id: 'a1', platform: 'CHESS_COM', username: 'player' }));

    await api.associateAccount('CHESS_COM', 'player');

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('/api/accounts');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(new Headers(init?.headers).get('X-XSRF-TOKEN')).toBe('desktop-csrf');
  });

  it('never reports a guest: a 401 for the session is an error there, and signed out on the web', async () => {
    const desktop = await loadApi(DESKTOP);
    vi.mocked(fetch).mockResolvedValueOnce(respond(401));
    await expect(desktop.fetchCurrentSession()).resolves.toEqual({ status: 'error' });

    const web = await loadApi({ NEXT_PUBLIC_DESKTOP_MODE: 'false' });
    vi.mocked(fetch).mockResolvedValueOnce(respond(401));
    await expect(web.fetchCurrentSession()).resolves.toEqual({ status: 'unauthenticated' });
  });

  describe('fetchDesktopEngineStatus', () => {
    it('reads whether the engine started, and why not', async () => {
      const api = await loadApi(DESKTOP);
      vi.mocked(fetch)
        .mockResolvedValueOnce(respond(200, { ready: true, version: '0.1.0', engine: { available: true, message: null } }))
        .mockResolvedValueOnce(
          respond(200, { ready: true, version: '0.1.0', engine: { available: false, message: 'No engine binary.' } })
        );

      await expect(api.fetchDesktopEngineStatus()).resolves.toEqual({ available: true, message: null });
      await expect(api.fetchDesktopEngineStatus()).resolves.toEqual({ available: false, message: 'No engine binary.' });
      expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/desktop/status');
    });

    it('answers null when the request fails or the body is not a status', async () => {
      const api = await loadApi(DESKTOP);
      vi.mocked(fetch)
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(respond(404))
        .mockResolvedValueOnce(respond(200, { ready: true }))
        .mockResolvedValueOnce(respond(200, { engine: { available: 'no' } }));

      for (let request = 0; request < 4; request++) {
        await expect(api.fetchDesktopEngineStatus()).resolves.toBeNull();
      }
    });
  });
});
