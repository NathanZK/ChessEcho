import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLongDecisions, type LongDecisionPageResponse } from '../services/api';

const response: LongDecisionPageResponse = {
  content: [
    {
      id: '550e8400-e29b-41d4-a716-446655440001',
      positionId: '550e8400-e29b-41d4-a716-446655440002',
      fen: '8/8/8/8/8/8/8/8 w - -',
      playerColor: 'WHITE',
      plyNumber: 1,
      movePlayed: 'Nf3',
      decisionTimeMs: 30_000,
      timeControl: 'BULLET',
      platformGameId: 'game-1',
      playedAt: '2026-02-03T12:00:00Z',
      opponentUsername: 'opponent',
      chessComUrl: 'https://www.chess.com/game/live/12345?move=1',
      severity: 'CRITICAL',
    },
  ],
  page: 1,
  size: 20,
  totalElements: 21,
  totalPages: 2,
  hasNext: true,
};

describe('fetchLongDecisions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serializes account, minimum severity, time control and pagination', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => response }));

    await expect(
      fetchLongDecisions('550e8400-e29b-41d4-a716-446655440010', { minSeverity: 'CRITICAL', timeControl: 'BULLET' }, 1, 20),
    ).resolves.toEqual(response);

    const [url, options] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/positions/long-decisions?');
    expect(url).toContain('accountId=550e8400-e29b-41d4-a716-446655440010');
    expect(url).toContain('minSeverity=CRITICAL');
    expect(url).toContain('timeControl=BULLET');
    expect(url).toContain('page=1');
    expect(url).toContain('size=20');
    expect(options.credentials).toBe('include');
  });

  it('omits timeControl when searching all speeds', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => response }));

    await fetchLongDecisions('550e8400-e29b-41d4-a716-446655440010', { minSeverity: 'SIGNIFICANT' });

    const [url] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('minSeverity=SIGNIFICANT');
    expect(url).toContain('page=0');
    expect(url).toContain('size=20');
    expect(url).not.toContain('timeControl');
  });

  it('rejects failed requests and malformed page payloads', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(fetchLongDecisions('account', { minSeverity: 'MINOR', timeControl: 'BLITZ' }, 0, 20)).rejects.toThrow(
      'Failed to load long decisions: 500',
    );

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ content: 'not-a-list' }),
      }),
    );
    await expect(fetchLongDecisions('account', { minSeverity: 'MINOR', timeControl: 'BLITZ' }, 0, 20)).rejects.toThrow(
      'unexpected response body',
    );
  });

  it('accepts null or missing chessComUrl and rejects invalid non-string types', async () => {
    const validWithNullUrl = {
      ...response,
      content: [{ ...response.content[0], chessComUrl: null }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => validWithNullUrl }));
    await expect(fetchLongDecisions('account', { minSeverity: 'MINOR', timeControl: 'BULLET' }, 1, 20)).resolves.toEqual(validWithNullUrl);

    const invalidTypeUrl = {
      ...response,
      content: [{ ...response.content[0], chessComUrl: 12345 }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => invalidTypeUrl }));
    await expect(fetchLongDecisions('account', { minSeverity: 'MINOR', timeControl: 'BULLET' }, 1, 20)).rejects.toThrow(
      'unexpected response body',
    );
  });

  it('validates severity enum and rejects unknown severity values', async () => {
    const invalidSeverity = {
      ...response,
      content: [{ ...response.content[0], severity: 'INVALID_LEVEL' }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => invalidSeverity }));
    await expect(fetchLongDecisions('account', { minSeverity: 'MINOR', timeControl: 'BULLET' }, 1, 20)).rejects.toThrow(
      'unexpected response body',
    );

    const validSeverities = ['NO_CONCERN', 'MINOR', 'SIGNIFICANT', 'CRITICAL', 'UNKNOWN'] as const;
    for (const sev of validSeverities) {
      const validPayload = {
        ...response,
        content: [{ ...response.content[0], severity: sev }],
      };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => validPayload }));
      await expect(fetchLongDecisions('account', { minSeverity: 'MINOR', timeControl: 'BULLET' }, 1, 20)).resolves.toEqual(validPayload);
    }
  });
});
