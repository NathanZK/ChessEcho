import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePuzzleAttemptCount, type AnswerAttempt, type PuzzleAttemptContext } from '../hooks/usePuzzleAttemptCount';
import * as api from '../services/api';

vi.mock('../services/api', () => ({
  fetchPuzzleAttemptCount: vi.fn(),
  fetchAttemptCountByFen: vi.fn(),
  recordPuzzleEvent: vi.fn(),
  submitTrainingAttempt: vi.fn(),
  PuzzleSubmissionError: class extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));

const context: PuzzleAttemptContext = { userId: 'alice', accountId: 'account-a', puzzleId: 'puzzle-a', positionId: 'puzzle-a', playerColor: 'WHITE', schedules: true };
const answer = (solved: boolean, elapsedMs = 5_000): AnswerAttempt => ({ solved, mode: 'STOPWATCH', outcome: 'SUBMITTED', elapsedMs });
const move = (san: string, correct: boolean) => [answer(correct), { san, correct }] as const;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('personal submitted-answer count lifecycle', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.recordPuzzleEvent).mockResolvedValue(undefined);
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (payload) => ({ ...payload, recordedAt: '2026-12-04T00:00:00Z' }));
  });

  it('counts correct and incorrect submissions without using timer identities', async () => {
    const { result } = renderHook(() => usePuzzleAttemptCount(context, context.userId));
    await waitFor(() => expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 0, failedCount: 0 }));
    await act(async () => { await result.current.submit(...move('d4', false)); });
    expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 0, failedCount: 1 });
    await act(async () => { await result.current.submit(...move('e4', true)); });
    const calls = vi.mocked(api.recordPuzzleEvent).mock.calls;
    expect(calls.map(([request]) => request.eventType)).toEqual(['FAILED', 'SOLVED']);
    expect(calls[0][0]).toMatchObject({ accountId: 'account-a', positionId: 'puzzle-a', submittedMove: 'd4' });
    expect(calls[0][0].submissionId).not.toEqual(calls[1][0].submissionId);
    expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 1, failedCount: 1, bestSolvedMs: 5_000 });
    // Each stored attempt is read back, and an answer the server has not caught up with is not lost.
    expect(api.fetchPuzzleAttemptCount).toHaveBeenCalledTimes(3);
    const attempts = vi.mocked(api.submitTrainingAttempt).mock.calls.map(([payload]) => payload);
    expect(attempts[0].attemptId).not.toEqual(attempts[1].attemptId);
    expect(attempts[1]).toMatchObject({ positionId: 'puzzle-a', accountId: 'account-a', solved: true, elapsedMs: 5_000 });
  });

  it('counts a typed-in position by FEN and sends nothing to scheduling', async () => {
    vi.mocked(api.fetchAttemptCountByFen).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    const typed: PuzzleAttemptContext = { userId: 'alice', puzzleId: 'typed-1', fen: '8/8/8/8/8/8/8/K6k w - - 0 1', playerColor: 'WHITE' };
    const { result } = renderHook(() => usePuzzleAttemptCount(typed, typed.userId));
    await waitFor(() => expect(result.current.state.status).toBe('loaded'));
    await act(async () => { await result.current.submit({ solved: true, mode: 'OFF', outcome: 'SUBMITTED' }, { san: 'Kb2', correct: true }); });
    const sent = vi.mocked(api.submitTrainingAttempt).mock.calls[0][0];
    expect(sent).toMatchObject({ fen: typed.fen, playerColor: 'WHITE', mode: 'OFF' });
    expect(sent).not.toHaveProperty('elapsedMs');
    expect(sent).not.toHaveProperty('positionId');
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ solvedCount: 1, failedCount: 0 });
  });

  it('retries only the event when the attempt was stored, so the count rises once', async () => {
    const { result } = renderHook(() => usePuzzleAttemptCount(context, context.userId));
    await waitFor(() => expect(result.current.state.status).toBe('loaded'));
    vi.mocked(api.recordPuzzleEvent).mockRejectedValueOnce(new TypeError('Lost response'));
    await act(async () => { await result.current.submit(...move('e4', true)); });
    await act(async () => { await result.current.retry(result.current.pending[0].id); });
    expect(api.submitTrainingAttempt).toHaveBeenCalledTimes(1);
    expect(api.recordPuzzleEvent).toHaveBeenCalledTimes(2);
    expect(result.current.state).toMatchObject({ solvedCount: 1, failedCount: 0 });
  });

  it('counts a cancelled move in neither number', async () => {
    const { result } = renderHook(() => usePuzzleAttemptCount(context, context.userId));
    await waitFor(() => expect(result.current.state.status).toBe('loaded'));
    await act(async () => { await result.current.submit({ solved: false, mode: 'COUNTDOWN', outcome: 'CANCELLED', elapsedMs: 15_000 }); });
    expect(result.current.state).toMatchObject({ solvedCount: 0, failedCount: 0 });
  });

  it('retains an immutable identity for retry after a lost write response', async () => {
    const { result } = renderHook(() => usePuzzleAttemptCount(context, context.userId));
    await waitFor(() => expect(result.current.state.status).toBe('loaded'));
    vi.mocked(api.recordPuzzleEvent).mockRejectedValueOnce(new TypeError('Lost response'));
    await act(async () => { await result.current.submit(...move('e4', true)); });
    expect(result.current.pending[0]).toMatchObject({ retryable: true });
    const original = vi.mocked(api.recordPuzzleEvent).mock.calls[0][0];
    await act(async () => { await result.current.retry(original.submissionId!); });
    expect(vi.mocked(api.recordPuzzleEvent).mock.calls[1][0]).toEqual(original);
    expect(result.current.pending).toHaveLength(0);
    expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 1, failedCount: 0 });
  });

  it('does not fabricate zero after read failure and permits recovery', async () => {
    vi.mocked(api.fetchPuzzleAttemptCount).mockRejectedValueOnce(new Error('Unavailable'));
    const { result } = renderHook(() => usePuzzleAttemptCount(context, context.userId));
    await waitFor(() => expect(result.current.state.status).toBe('error'));
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 2, failedCount: 3 });
    await act(async () => { await result.current.reload(); });
    expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 2, failedCount: 3 });
  });

  it('does not let an older read replace a newer read for the same context', async () => {
    const old = deferred<{ solvedCount: number; failedCount: number }>();
    vi.mocked(api.fetchPuzzleAttemptCount).mockReturnValueOnce(old.promise);
    const { result } = renderHook(() => usePuzzleAttemptCount(context, context.userId));
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 1, failedCount: 1 });
    await act(async () => { await result.current.reload(); });
    await act(async () => { old.resolve({ solvedCount: 0, failedCount: 0 }); });
    expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 1, failedCount: 1 });
  });

  it('does not expose another puzzle count when a delayed read completes', async () => {
    const old = deferred<{ solvedCount: number; failedCount: number }>();
    vi.mocked(api.fetchPuzzleAttemptCount).mockReturnValueOnce(old.promise);
    const { result, rerender } = renderHook(({ selected }) => usePuzzleAttemptCount(selected, selected?.userId),
      { initialProps: { selected: context as PuzzleAttemptContext | null } });
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 3, failedCount: 4 });
    rerender({ selected: { ...context, puzzleId: 'puzzle-b' } });
    await waitFor(() => expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 3, failedCount: 4 }));
    await act(async () => { old.resolve({ solvedCount: 99, failedCount: 99 }); });
    expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 3, failedCount: 4 });
    rerender({ selected: null });
    expect(result.current.state.status).toBe('hidden');
  });

  it('retains multiple failures separately and restores them only to their own context', async () => {
    vi.mocked(api.recordPuzzleEvent).mockRejectedValue(new TypeError('Offline'));
    const { result, rerender } = renderHook(({ selected }) => usePuzzleAttemptCount(selected, context.userId),
      { initialProps: { selected: context } });
    await waitFor(() => expect(result.current.state.status).toBe('loaded'));
    await act(async () => { await result.current.submit(...move('e4', true)); await result.current.submit(...move('e4', true)); });
    expect(result.current.pending).toHaveLength(2);
    rerender({ selected: { ...context, accountId: 'account-b' } });
    expect(result.current.pending).toHaveLength(0);
    rerender({ selected: context });
    expect(result.current.pending).toHaveLength(2);
  });

  it('does not retry terminal rejection and clears pending answers on logout', async () => {
    const { result, rerender } = renderHook(({ owner }) => usePuzzleAttemptCount(owner ? context : null, owner),
      { initialProps: { owner: context.userId as string | undefined } });
    await waitFor(() => expect(result.current.state.status).toBe('loaded'));
    vi.mocked(api.recordPuzzleEvent).mockRejectedValue(new api.PuzzleSubmissionError('Conflict', 409));
    await act(async () => { await result.current.submit(...move('e4', true)); });
    expect(result.current.pending[0].retryable).toBe(false);
    await act(async () => { await result.current.retry(result.current.pending[0].id); });
    expect(api.recordPuzzleEvent).toHaveBeenCalledTimes(1);
    rerender({ owner: undefined });
    rerender({ owner: context.userId });
    expect(result.current.pending).toHaveLength(0);
  });

  it('does not let a write completion reconcile another account', async () => {
    const write = deferred<void>();
    vi.mocked(api.recordPuzzleEvent).mockReturnValueOnce(write.promise);
    const { result, rerender } = renderHook(({ selected }) => usePuzzleAttemptCount(selected, context.userId),
      { initialProps: { selected: context } });
    await waitFor(() => expect(result.current.state.status).toBe('loaded'));
    let submission!: Promise<void>;
    act(() => { submission = result.current.submit(...move('e4', true)); });
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 3, failedCount: 4 });
    rerender({ selected: { ...context, accountId: 'account-b' } });
    await waitFor(() => expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 3, failedCount: 4 }));
    await act(async () => { write.resolve(); await submission; });
    expect(result.current.state).toMatchObject({ status: 'loaded', solvedCount: 3, failedCount: 4 });
    expect(vi.mocked(api.recordPuzzleEvent).mock.calls[0][0].accountId).toBe('account-a');
  });
});
