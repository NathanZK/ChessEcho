import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPositionOccurrences } from '../services/api';

const accountId = '550e8400-e29b-41d4-a716-446655440010';
const page = (gameId: string, hasNext: boolean) => ({
  ok: true,
  json: async () => ({ hasNext, occurrences: [{ gameId }] }),
});

describe('fetchPositionOccurrences', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads every page with the same filters', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(page('a', true)).mockResolvedValueOnce(page('b', false));
    vi.stubGlobal('fetch', fetchMock);

    const rows = await fetchPositionOccurrences('pos-1', accountId, 'BLACK', { timeControl: 'BLITZ' });

    expect(rows.map((row) => row.gameId)).toEqual(['a', 'b']);
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toHaveLength(2);
    urls.forEach((url, index) => {
      expect(url).toContain(`/positions/pos-1/occurrences?accountId=${accountId}&playerColor=BLACK&timeControl=BLITZ`);
      expect(url).toContain(`&page=${index}`);
    });
  });

  it('rejects when a later page fails rather than returning a partial list', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page('a', true)).mockResolvedValueOnce({ ok: false, status: 500 }));

    await expect(fetchPositionOccurrences('pos-1', accountId, 'BLACK')).rejects.toThrow('500');
  });
});
