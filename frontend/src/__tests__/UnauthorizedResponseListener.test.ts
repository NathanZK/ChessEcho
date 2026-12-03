import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAccounts, fetchCurrentSession, login, onUnauthorizedResponse } from '../services/api';

const respond = (status: number, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe('onUnauthorizedResponse', () => {
  beforeEach(() => {
    document.cookie = 'XSRF-TOKEN=csrf; path=/';
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is told about a 401 on a data request', async () => {
    const listener = vi.fn();
    const stop = onUnauthorizedResponse(listener);
    vi.mocked(fetch).mockResolvedValueOnce(respond(401));

    await expect(fetchAccounts()).rejects.toBeDefined();

    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('ignores the 401 of a guest bootstrap and of a wrong password', async () => {
    const listener = vi.fn();
    const stop = onUnauthorizedResponse(listener);
    vi.mocked(fetch).mockResolvedValueOnce(respond(401)).mockResolvedValueOnce(respond(401));

    await fetchCurrentSession();
    await login('player@example.com', 'wrong password');

    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it('stops telling a listener that has unsubscribed', async () => {
    const listener = vi.fn();
    onUnauthorizedResponse(listener)();
    vi.mocked(fetch).mockResolvedValueOnce(respond(401));

    await fetchAccounts().catch(() => undefined);

    expect(listener).not.toHaveBeenCalled();
  });
});
