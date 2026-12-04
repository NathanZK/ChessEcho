import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchPuzzles } from '../services/api';

describe('Puzzles API Contract Serialization', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks for the whole queue with every chosen filter and no loss threshold', async () => {
    const mockResponse = [
      {
        puzzleId: 'puzzle-uuid-1',
        fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        playerColor: 'WHITE',
        targetMove: 'Bb5',
        acceptableMoves: [{ move: 'Bc4', evalLoss: 0.1 }],
        movesPlayed: [{ move: 'd3', timesPlayed: 4, averageLoss: 1.2 }],
        priority: 4.8,
        timesReached: 10,
        mistakeCount: 4,
        mistakeRate: 0.4,
        evalCp: 35,
      },
    ];

    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => mockResponse,
    } as Response);

    const puzzles = await fetchPuzzles('hikaru', {
      playerColor: 'WHITE', clusterId: 'c-1', clusterType: 'DYNAMIC', tags: ['LOSS', 'DECISION_TIME'], timeControl: 'RAPID', minMistakeCount: 3,
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const url = new URL(vi.mocked(global.fetch).mock.calls[0][0] as string);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      platform: 'CHESS_COM', username: 'hikaru', playerColor: 'WHITE', clusterId: 'c-1', clusterType: 'DYNAMIC',
      timeControl: 'RAPID', minMistakeCount: '3', limit: '1000000', page: '0',
    });
    expect(url.searchParams.getAll('tag')).toEqual(['LOSS', 'DECISION_TIME']);
    expect(url.searchParams.has('minEvalLoss')).toBe(false);
    // The queue sends no positionId; without it no scheduling event would be recorded.
    expect(puzzles[0].positionId).toBe('puzzle-uuid-1');

    // Verify response parsing and default fallbacks
    expect(puzzles).toHaveLength(1);
    expect(puzzles[0].puzzleId).toBe('puzzle-uuid-1');
    expect(puzzles[0].targetMove).toBe('Bb5');
    expect(puzzles[0].openingTitle).toBe('Weakness Position #1');
    expect(puzzles[0].evalCp).toBe(35);
  });

  it('keeps evalCp undefined when the backend sends no evaluation for a puzzle', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          puzzleId: 'puzzle-uuid-2',
          fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
          playerColor: 'WHITE',
          targetMove: 'Bb5',
          acceptableMoves: [],
          movesPlayed: [],
          priority: 1,
          timesReached: 1,
          mistakeCount: 1,
          mistakeRate: 0.1,
          evalCp: null,
        },
      ],
    } as Response);

    const [puzzle] = await fetchPuzzles('hikaru');

    expect(puzzle.evalCp).toBeUndefined();
  });

  // T1: A non-2xx response is a load failure, not empty success. It must throw
  // (previously this swallowed the failure and resolved with []).
  it('throws when backend returns a non-ok response instead of resolving []', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 500,
    } as Response);

    await expect(fetchPuzzles('hikaru')).rejects.toThrow();
  });

  it('throws on a 4xx non-ok response', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 400,
    } as Response);

    await expect(fetchPuzzles('hikaru')).rejects.toThrow();
  });

  it('names the backend error of a replaced cluster', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({ error: 'CLUSTER_SUPERSEDED' }),
    } as Response);

    await expect(fetchPuzzles('hikaru', { clusterId: 'old' })).rejects.toThrow('CLUSTER_SUPERSEDED');
  });

  // T2: A network failure (fetch rejects) must propagate, not resolve [].
  it('throws when the network request fails (fetch rejects)', async () => {
    vi.mocked(global.fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(fetchPuzzles('hikaru')).rejects.toThrow();
  });

  // T17: A 2xx whose body is not the expected JSON array is a load error, never []
  // (the backend returns a typed List<...> on 200).
  it('throws when a 2xx body is not a JSON array (e.g. an object)', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ unexpected: 'shape' }),
    } as Response);

    await expect(fetchPuzzles('hikaru')).rejects.toThrow();
  });

  it('throws when a 2xx body cannot be parsed as JSON', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(
      new Response('<html>not json</html>', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(fetchPuzzles('hikaru')).rejects.toThrow();
  });

  // Guard: the deliberate no-request short-circuit for a missing username is NOT a
  // failed load and must still resolve with an empty array without calling fetch.
  it('resolves [] without a network call when username is missing', async () => {
    const puzzles = await fetchPuzzles('');
    expect(puzzles).toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('Puzzle scheduling event API contract', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['SOLVED', 'FAILED'] as const)('records %s with exact position identity', async (eventType) => {
    vi.mocked(global.fetch).mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response);

    const { recordPuzzleEvent } = await import('../services/api');
    await recordPuzzleEvent({
      positionId: 'position-1',
      playerColor: 'WHITE',
      eventType,
      accountId: 'account-1',
    });

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/puzzles/events'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({
          positionId: 'position-1',
          playerColor: 'WHITE',
          eventType,
          accountId: 'account-1',
        }),
      }),
    );
  });

  it.each(['SOLVED', 'FAILED'] as const)(
    'supports %s without conflating outcomes',
    async (eventType) => {
      vi.mocked(global.fetch).mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response);
      const { recordPuzzleEvent } = await import('../services/api');
      await recordPuzzleEvent({
        positionId: 'position-1',
        playerColor: 'WHITE',
        eventType,
        accountId: 'account-1',
      });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('surfaces rejected requests without inventing a persisted guest event', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({ ok: false, status: 401 } as Response);
    const { recordPuzzleEvent } = await import('../services/api');
    await expect(
      recordPuzzleEvent({
        positionId: 'position-1',
        playerColor: 'WHITE',
        eventType: 'SOLVED',
        accountId: 'account-1',
      })
    ).rejects.toThrow();
  });

  it('serializes the selected account ID with a timed training attempt', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ attemptId: 'attempt-1' }),
    } as Response);

    const { submitTrainingAttempt } = await import('../services/api');
    await submitTrainingAttempt({
      attemptId: 'attempt-1',
      puzzleId: 'puzzle-1',
      mode: 'STOPWATCH',
      elapsedMs: 1250,
      outcome: 'SUBMITTED',
      solved: true,
      accountId: 'account-1',
    });

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/puzzles/attempt'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          attemptId: 'attempt-1',
          puzzleId: 'puzzle-1',
          mode: 'STOPWATCH',
          elapsedMs: 1250,
          outcome: 'SUBMITTED',
          solved: true,
          accountId: 'account-1',
        }),
      })
    );
  });

  it('omits the account ID for a guest timed training attempt', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ attemptId: 'attempt-guest' }),
    } as Response);

    const { submitTrainingAttempt } = await import('../services/api');
    await submitTrainingAttempt({
      attemptId: 'attempt-guest',
      puzzleId: 'puzzle-1',
      mode: 'STOPWATCH',
      elapsedMs: 1250,
      outcome: 'SUBMITTED',
      solved: true,
    });

    const [, request] = vi.mocked(global.fetch).mock.calls[0];
    expect(JSON.parse(String(request?.body))).not.toHaveProperty('accountId');
  });
});
