import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GAME_POLL_MS, useGameAnalysis } from '../hooks/useGameAnalysis';
import { AnalysisError, fetchGameAnalysis, startGameAnalysis, type GameAnalysisResponse } from '../services/api';
import { activeUsernameStore, readAnalysisToken, storeAnalysisToken } from '../utils/browserStores';

vi.mock('../services/api', async (original) => ({
  ...(await original<typeof import('../services/api')>()),
  fetchGameAnalysis: vi.fn(),
  startGameAnalysis: vi.fn(),
}));

const read = vi.mocked(fetchGameAnalysis);
const start = vi.mocked(startGameAnalysis);
const analysis = (analysisStatus: GameAnalysisResponse['analysisStatus']): GameAnalysisResponse => ({
  gameId: 'g',
  whiteUsername: 'hero',
  blackUsername: 'rival',
  analysisStatus,
  plies: [],
});
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const render = (options: Partial<Parameters<typeof useGameAnalysis>[1]> = {}) =>
  renderHook(() => useGameAnalysis('g', { ready: true, ...options }));

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  activeUsernameStore.invalidate();
  read.mockReset();
  start.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('useGameAnalysis', () => {
  it('reads the stored analysis without starting one', async () => {
    read.mockResolvedValue(analysis('ANALYZED'));
    const { result } = render();
    await flush();
    await wait(GAME_POLL_MS * 3);
    expect(result.current.analysis?.analysisStatus).toBe('ANALYZED');
    expect(read).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('starts once when asked on opening, then follows it until it ends', async () => {
    start.mockResolvedValue({ analysis: analysis('IN_PROGRESS'), retryAfterMs: null });
    read.mockResolvedValueOnce(analysis('IN_PROGRESS')).mockResolvedValue(analysis('ANALYZED'));
    const { result } = render({ startOnOpen: true });
    await flush();
    await wait(GAME_POLL_MS);
    await wait(GAME_POLL_MS);
    await wait(GAME_POLL_MS * 3);
    expect(start).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.analysis?.analysisStatus).toBe('ANALYZED');
  });

  it('keeps what it has when a read fails, and tries again', async () => {
    read.mockResolvedValueOnce(analysis('IN_PROGRESS')).mockRejectedValueOnce(new AnalysisError(500)).mockResolvedValue(analysis('ANALYZED'));
    const { result } = render();
    await flush();
    await wait(GAME_POLL_MS);
    expect(result.current.analysis?.analysisStatus).toBe('IN_PROGRESS');
    await wait(GAME_POLL_MS);
    expect(result.current.analysis?.analysisStatus).toBe('ANALYZED');
  });

  it('shows the busy engine with what is stored, and the wait the server asked for', async () => {
    start.mockResolvedValue({ analysis: analysis('NOT_ANALYZED'), retryAfterMs: 5000 });
    const { result } = render({ startOnOpen: true });
    await flush();
    expect(result.current.busy).toEqual({ retryAfterMs: 5000 });
    start.mockResolvedValue({ analysis: analysis('ANALYZED'), retryAfterMs: null });
    act(() => result.current.start());
    await flush();
    expect(result.current.busy).toBeNull();
    expect(result.current.analysis?.analysisStatus).toBe('ANALYZED');
  });

  it('starts a never analysed game only when a link asked for it', async () => {
    read.mockResolvedValue(analysis('NOT_ANALYZED'));
    start.mockResolvedValue({ analysis: analysis('ANALYZED'), retryAfterMs: null });
    render({ startIfNotAnalysed: true });
    await flush();
    await wait(GAME_POLL_MS);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('names the guest, sends their token and keeps the new one', async () => {
    activeUsernameStore.set('hero');
    storeAnalysisToken('hero', 'old');
    start.mockResolvedValue({ analysis: { ...analysis('ANALYZED'), accessToken: 'new' }, retryAfterMs: null });
    render({ startOnOpen: true, guestUsername: 'hero' });
    await flush();
    expect(start).toHaveBeenCalledWith('g', 'hero', 'old');
    expect(readAnalysisToken('hero')).toBe('new');
  });

  it('reads a game the guest has no token for as not analysed', async () => {
    read.mockRejectedValue(new AnalysisError(404));
    const { result } = render({ guestUsername: 'hero' });
    await flush();
    await wait(GAME_POLL_MS * 3);
    expect(result.current.notReadable).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([
    [409, 'An analysis is already running for this account.'],
    [500, "We couldn't start the analysis."],
  ])('says why a start answered %i', async (code, message) => {
    start.mockRejectedValue(new AnalysisError(code));
    read.mockResolvedValue(analysis('NOT_ANALYZED'));
    const { result } = render({ startOnOpen: true });
    await flush();
    expect(result.current.startError).toBe(message);
  });
});
