import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDemoFetch } from '@/demo/demoFetch';
import { DEMO_MESSAGE, onDemoUnsupported } from '@/demo/demoMode';
import type { DemoRecording, RecordedRoute } from '@/demo/recording';
import { demoKey } from '@/demo/routes';

const API = 'http://localhost:8080/api';
const FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

function routeOf(entries: Array<[string, unknown]>): RecordedRoute<unknown> {
  return { keys: entries.map(([key]) => key), at: entries.map((_, i) => i), bodies: entries.map(([, body]) => body) };
}

// Each test records only the answers it reads; the bodies are partial, as the demo passes them through unread.
function recordingWith(parts: Record<string, RecordedRoute<unknown>>): DemoRecording {
  const empty = { keys: [], at: [], bodies: [] };
  const none: DemoRecording = {
    me: empty, accounts: empty, analysisStatus: empty, similarityPreparation: empty, clusterFreshness: empty,
    activeDiscoveryJob: empty, recurringWeaknesses: empty, clusterPositions: empty, puzzles: empty, games: empty,
    gameAnalysis: empty, weaknesses: empty, occurrences: empty, longDecisions: empty, similar: empty, evaluateMove: empty,
    attemptCountById: empty, attemptCountByFen: empty, clusterProgressRows: empty, clusterProgress: empty,
    practicedPositions: empty, positionProgress: empty,
  };
  return Object.assign(none, parts);
}

afterEach(() => vi.restoreAllMocks());

describe('demoKey', () => {
  it('keeps only the parameters that change the answer, in a fixed order', () => {
    expect(demoKey(`${API}/positions/long-decisions?accountId=a&page=1&size=20&minSeverity=MINOR`)).toEqual({
      name: 'longDecisions',
      key: '/positions/long-decisions?minSeverity=MINOR&page=1',
    });
  });

  it('decodes path ids and tells literal routes from id routes', () => {
    expect(demoKey(`${API}/puzzles/attempt-count?fen=x&playerColor=WHITE`)?.name).toBe('attemptCountByFen');
    expect(demoKey(`${API}/puzzles/abc%20d/attempt-count?playerColor=WHITE`)?.key).toBe(
      '/puzzles/abc d/attempt-count?playerColor=WHITE'
    );
  });

  it('has no route for server actions', () => {
    expect(demoKey(`${API}/analysis/start`, 'POST')).toBeNull();
  });
});

describe('demoFetch', () => {
  it('answers a recorded read with its body and never calls the network', async () => {
    const network = vi.spyOn(globalThis, 'fetch');
    const demoFetch = createDemoFetch(
      recordingWith({ accounts: routeOf([['/accounts', [{ id: 'a', platform: 'CHESS_COM', username: 'p' }]]]) })
    );
    const response = await demoFetch(`${API}/accounts`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ id: 'a', platform: 'CHESS_COM', username: 'p' }]);
    expect(network).not.toHaveBeenCalled();
  });

  it('answers a recorded null body with 204', async () => {
    const demoFetch = createDemoFetch(recordingWith({ activeDiscoveryJob: routeOf([['/weaknesses/recurring/jobs/active', null]]) }));
    expect((await demoFetch(`${API}/weaknesses/recurring/jobs/active?accountId=a`)).status).toBe(204);
  });

  it('answers every continuation with 404, so a puzzle ends after one move', async () => {
    const response = await createDemoFetch(recordingWith({}))(`${API}/puzzles/continuation?fen=x&mode=ENGINE`);
    expect(response.status).toBe(404);
  });

  it('answers an unrecorded request with 501 carrying the demo message, and reports it', async () => {
    const listener = vi.fn();
    const stop = onDemoUnsupported(listener);
    const response = await createDemoFetch(recordingWith({}))(`${API}/analysis/start`, { method: 'POST' });
    stop();
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: DEMO_MESSAGE, details: [DEMO_MESSAGE] });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('echoes the submission id of a puzzle event', async () => {
    const response = await createDemoFetch(recordingWith({}))(`${API}/puzzles/events`, {
      method: 'POST',
      body: JSON.stringify({ positionId: 'p', submissionId: 's-1', eventType: 'SOLVED' }),
    });
    expect(await response.json()).toMatchObject({ submissionId: 's-1' });
  });

  it('adds the attempts of this visit to the recorded counts', async () => {
    const demoFetch = createDemoFetch(
      recordingWith({
        attemptCountById: routeOf([['/puzzles/p/attempt-count?playerColor=WHITE', { solvedCount: 2, failedCount: 1 }]]),
      })
    );
    const attempt = (body: object) => demoFetch(`${API}/puzzles/attempt`, { method: 'POST', body: JSON.stringify(body) });
    await attempt({ positionId: 'p', solved: true, outcome: 'SUBMITTED' });
    await attempt({ positionId: 'p', solved: false, outcome: 'SUBMITTED' });
    await attempt({ positionId: 'p', solved: false, outcome: 'CANCELLED' });
    const counts = await (await demoFetch(`${API}/puzzles/p/attempt-count?accountId=a&playerColor=WHITE`)).json();
    expect(counts).toEqual({ solvedCount: 3, failedCount: 2 });
  });

  it('counts attempts at a position with no stored row by its FEN, from zero', async () => {
    const demoFetch = createDemoFetch(recordingWith({}));
    await demoFetch(`${API}/puzzles/attempt`, {
      method: 'POST',
      body: JSON.stringify({ fen: FEN, playerColor: 'BLACK', solved: true, outcome: 'SUBMITTED' }),
    });
    const counts = await (
      await demoFetch(`${API}/puzzles/attempt-count?${new URLSearchParams({ fen: FEN, playerColor: 'BLACK' })}`)
    ).json();
    expect(counts).toEqual({ solvedCount: 1, failedCount: 0 });
  });

  it('cuts recorded similar results to the requested limit', async () => {
    const body = { results: [1, 2, 3].map((rank) => ({ rank, fen: FEN })) };
    const demoFetch = createDemoFetch(
      recordingWith({ similar: routeOf([[`/positions/similar?fen=${FEN}&mode=DYNAMIC&excludeGameId=g`, body]]) })
    );
    const url = `${API}/positions/similar?${new URLSearchParams({ fen: FEN, mode: 'DYNAMIC', limit: '2', excludeGameId: 'g' })}`;
    const answer = await (await demoFetch(url)).json();
    expect(answer.results.map((result: { rank: number }) => result.rank)).toEqual([1, 2]);
  });
});
