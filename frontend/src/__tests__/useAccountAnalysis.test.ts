import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_POLL_MS, useAccountAnalysis } from '../hooks/useAccountAnalysis';
import { AnalysisError, fetchAnalysisStatus, startAnalysis, type AccountAnalysis } from '../services/api';
import { activeUsernameStore, clearAuthenticatedAccountState, readAnalysisToken, storeAnalysisToken } from '../utils/browserStores';

vi.mock('../services/api', async (original) => ({
  ...(await original<typeof import('../services/api')>()),
  fetchAnalysisStatus: vi.fn(),
  startAnalysis: vi.fn(),
}));

const status = vi.mocked(fetchAnalysisStatus);
const start = vi.mocked(startAnalysis);
const running: AccountAnalysis = { state: 'RUNNING', positionsAnalysed: 1, positionsTotal: 3 };
const done: AccountAnalysis = { state: 'ANALYSED', newGamesSinceAnalysis: 0 };

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const render = (props: { accountId?: string; username?: string; refreshKey?: string }) =>
  renderHook((p: typeof props) => useAccountAnalysis(p.accountId, p.username, p.refreshKey), { initialProps: props });

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  activeUsernameStore.invalidate();
  status.mockReset();
  start.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('useAccountAnalysis', () => {
  it('reads nothing without an account or username', async () => {
    const { result } = render({});
    await flush();
    expect(status).not.toHaveBeenCalled();
    expect(result.current.status).toBeNull();
  });

  it('polls while the analysis runs and stops when it ends', async () => {
    status.mockResolvedValueOnce(running).mockResolvedValue(done);
    const { result } = render({ accountId: 'a' });
    await flush();
    expect(result.current.status).toEqual(running);
    await wait(ANALYSIS_POLL_MS);
    expect(result.current.status).toEqual(done);
    await wait(ANALYSIS_POLL_MS * 5);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('keeps the last state and retries when a read fails', async () => {
    status.mockResolvedValueOnce(running).mockRejectedValueOnce(new AnalysisError(500)).mockResolvedValue(done);
    const { result } = render({ accountId: 'a' });
    await flush();
    await wait(ANALYSIS_POLL_MS);
    expect(result.current.status).toEqual(running);
    await wait(ANALYSIS_POLL_MS * 3);
    expect(result.current.status).toEqual(done);
  });

  it('drops one account\'s state and late answers when the account changes or goes', async () => {
    let answerA!: (value: AccountAnalysis) => void;
    status.mockImplementationOnce(() => new Promise((resolve) => { answerA = resolve; })).mockResolvedValue(done);
    const { result, rerender } = render({ accountId: 'a' });
    rerender({ accountId: 'b' });
    await flush();
    await act(async () => answerA(running));
    expect(result.current.status).toEqual(done);

    rerender({});
    await wait(ANALYSIS_POLL_MS * 5);
    expect(result.current.status).toBeNull();
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('reads an unknown guest as having no games', async () => {
    status.mockRejectedValue(new AnalysisError(404));
    const { result } = render({ username: 'nobody' });
    await flush();
    expect(result.current.status).toEqual({ state: 'NO_GAMES' });
  });

  it('asks a guest without the run\'s token to start, with no state', async () => {
    status.mockRejectedValue(new AnalysisError(401));
    const { result } = render({ username: 'guest' });
    await flush();
    expect(result.current.status).toBeNull();
    expect(result.current.needsToken).toBe(true);
  });

  it('keeps a guest\'s token from any start answer and sends it afterwards', async () => {
    activeUsernameStore.set('guest');
    status.mockResolvedValue(done);
    start.mockResolvedValue({ ...done, accessToken: 'secret' });
    const { result } = render({ username: 'guest' });
    await flush();
    await act(async () => result.current.start());
    await flush();
    expect(readAnalysisToken('guest')).toBe('secret');
    expect(status).toHaveBeenLastCalledWith({ username: 'guest' }, 'secret');
  });

  it('sends one start however often it is pressed, and shows its progress', async () => {
    status.mockResolvedValueOnce(done).mockResolvedValue(running);
    start.mockResolvedValue(running);
    const { result } = render({ accountId: 'a' });
    await flush();
    await act(async () => {
      result.current.start();
      result.current.start();
    });
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    expect(result.current.status).toEqual(running);
  });

  it.each([
    [409, 'An analysis is already running for this account.'],
    [500, "We couldn't start the analysis."],
  ])('says why a start answered %i', async (code, message) => {
    status.mockResolvedValue(done);
    start.mockRejectedValue(new AnalysisError(code));
    const { result } = render({ accountId: 'a' });
    await flush();
    await act(async () => result.current.start());
    expect(result.current.startError).toBe(message);
  });

  it.each([400, 403])('stops reading after a refusal (%i) that retrying cannot change', async (code) => {
    status.mockRejectedValue(new AnalysisError(code));
    render({ accountId: 'a' });
    await flush();
    await wait(ANALYSIS_POLL_MS * 5);
    expect(status).toHaveBeenCalledTimes(1);
  });

  it('does not leave the button disabled when the username changes while a start is unanswered', async () => {
    let answer!: (value: AccountAnalysis) => void;
    status.mockResolvedValue(done);
    start.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const { result, rerender } = render({ username: 'first' });
    await flush();
    act(() => result.current.start());
    rerender({ username: 'second' });
    await act(async () => answer(running));
    rerender({ username: 'first' });
    expect(result.current.isStarting).toBe(false);
  });

  it('forgets the guest token with the rest of the personal data', () => {
    storeAnalysisToken('guest', 'secret');
    clearAuthenticatedAccountState();
    expect(readAnalysisToken('guest')).toBeNull();
  });
});
