import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Home from '../app/page';
import * as api from '../services/api';
import { activeAccountStore } from '../utils/browserStores';

vi.mock('../services/api', async () => ({
  ...await vi.importActual<typeof import('../services/api')>('../services/api'),
  fetchCurrentSession: vi.fn(), fetchAccounts: vi.fn(), fetchPuzzles: vi.fn(),
  fetchPuzzleAttemptCount: vi.fn(), recordPuzzleEvent: vi.fn(),
  submitTrainingAttempt: vi.fn(), fetchPuzzleContinuation: vi.fn(), evaluateMove: vi.fn(),
}));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true) },
}));
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { onPieceDrop: (move: { sourceSquare: string; targetSquare: string }) => boolean } }) => (
    <div>
      <button onClick={() => options.onPieceDrop({ sourceSquare: 'e2', targetSquare: 'e4' })}>Submit best answer</button>
      <button onClick={() => options.onPieceDrop({ sourceSquare: 'd2', targetSquare: 'd4' })}>Submit historical mistake</button>
      <button onClick={() => options.onPieceDrop({ sourceSquare: 'g1', targetSquare: 'f3' })}>Submit alternative</button>
      <button onClick={() => options.onPieceDrop({ sourceSquare: 'c2', targetSquare: 'c4' })}>Submit other incorrect answer</button>
      <button onClick={() => options.onPieceDrop({ sourceSquare: 'e2', targetSquare: 'e5' })}>Try illegal answer</button>
    </div>
  ),
}));

const puzzle = {
  puzzleId: 'puzzle-a', positionId: 'puzzle-a', playerColor: 'WHITE' as const,
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  targetMove: 'e4', acceptableMoves: [{ move: 'Nf3', evalLoss: 0.1 }],
  movesPlayed: [{ move: 'd4', timesPlayed: 2, averageLoss: 1.5 }],
  openingTitle: 'Count fixture', priority: 1, timesReached: 10, mistakeCount: 4, mistakeRate: 40,
};
let counts: { solvedCount: number; failedCount: number };
async function open() {
  window.history.replaceState(null, '', '#puzzles');
  render(<Home />);
  await screen.findByText('Count fixture', {}, { timeout: 1000 });
}
function count() { return screen.getByRole('region', { name: 'Your puzzle attempts' }); }
function expectCounts(solved: number, failed: number) {
  expect(count()).toHaveTextContent(`Solved: ${solved}`);
  expect(count()).toHaveTextContent(`Failed: ${failed}`);
  expect(count()).not.toHaveTextContent('Your attempts:');
}

describe('submitted-answer count in the production puzzle page', () => {
  beforeEach(() => {
    cleanup(); localStorage.clear();
    window.history.replaceState(null, '', '#puzzles'); vi.resetAllMocks(); counts = { solvedCount: 0, failedCount: 0 };
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'alice' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([{ id: 'account-a', username: 'fixture', platform: 'CHESS_COM' }]);
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle]);
    vi.mocked(api.fetchPuzzleAttemptCount).mockImplementation(async () => ({ ...counts }));
    vi.mocked(api.recordPuzzleEvent).mockResolvedValue(undefined);
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    // The evaluation service rejects the other incorrect answer (c4); the stored data judges the rest.
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({
      fen, move, bestMove: 'e4', bestEvalCp: 30, evalCp: -80, evalLoss: 1.1, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    }));
    // The counts come from the attempts alone, as the server computes them
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (payload) => {
      if (payload.solved) counts.solvedCount++;
      else if (payload.outcome !== 'CANCELLED') counts.failedCount++;
      return { ...payload, recordedAt: '2026-12-04T00:00:00Z' };
    });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  const events = () => vi.mocked(api.recordPuzzleEvent).mock.calls.map(([request]) => request.eventType);
  const attempts = () => vi.mocked(api.submitTrainingAttempt).mock.calls.map(([payload]) => [payload.outcome, payload.solved]);

  it('keeps a miss a miss when the retry is solved, and counts a solve once the position is opened again', async () => {
    await open();
    await waitFor(() => expectCounts(0, 0));
    fireEvent.click(screen.getByRole('button', { name: 'Submit historical mistake' }));
    await waitFor(() => expectCounts(0, 1));
    fireEvent.click(screen.getByTitle('Reset Position'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    await waitFor(() => expect(attempts()).toEqual([['SUBMITTED', false], ['CANCELLED', false]]));
    expectCounts(0, 1);
    expect(events()).toEqual(['FAILED']);
    cleanup(); await open();
    await waitFor(() => expectCounts(0, 1));
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    await waitFor(() => expectCounts(1, 1));
    expect(events()).toEqual(['FAILED', 'SOLVED']);
  });

  it('counts acceptable alternatives and other incorrect answers but not illegal moves or resets', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Try illegal answer' }));
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Submit other incorrect answer' }));
    await waitFor(() => expectCounts(0, 1));
    cleanup(); await open();
    await waitFor(() => expectCounts(0, 1));
    fireEvent.click(screen.getByRole('button', { name: 'Submit alternative' }));
    await waitFor(() => expectCounts(1, 1));
    expect(events()).toEqual(['FAILED', 'SOLVED']);
  });

  it('records a solve after Hint as a miss and tells scheduling it failed', async () => {
    await open();
    await waitFor(() => expectCounts(0, 0));
    fireEvent.click(screen.getByRole('button', { name: /Hint/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    await waitFor(() => expectCounts(0, 1));
    expect(attempts()).toEqual([['SUBMITTED', false]]);
    await waitFor(() => expect(events()).toEqual(['FAILED']));
  });

  it("tells scheduling once that a position solved after Time's up was missed", async () => {
    await open();
    await waitFor(() => expectCounts(0, 0));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    await act(async () => { vi.advanceTimersByTime(10); });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));
    await act(async () => { vi.advanceTimersByTime(30_100); });
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(attempts()).toEqual([['EXPIRED', false], ['CANCELLED', false]]);
    expect(events()).toEqual(['FAILED']);
  });

  it('does not fetch or display a personal count for a guest', async () => {
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'unauthenticated' });
    localStorage.setItem('chessecho_username', 'fixture');
    await open();
    expect(screen.queryByRole('region', { name: 'Your puzzle attempts' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    expect(api.fetchPuzzleAttemptCount).not.toHaveBeenCalled();
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();
  });

  // Wrong answers stay retryable; a solved puzzle is locked until Line Exploration (issue 841).
  it('counts identical answers separately after undo, not undo or redo themselves', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Submit historical mistake' }));
    await waitFor(() => expectCounts(0, 1));
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(api.recordPuzzleEvent).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.click(screen.getByRole('button', { name: 'Submit historical mistake' }));
    await waitFor(() => expectCounts(0, 2));
    const requests = vi.mocked(api.recordPuzzleEvent).mock.calls.map(([request]) => request);
    expect(requests[0].submittedMove).toBe(requests[1].submittedMove);
    expect(requests[0].submissionId).not.toBe(requests[1].submissionId);
  });

  it('does not count a second answer after undo on a solved puzzle (issue 841)', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    await waitFor(() => expectCounts(1, 0));
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.click(screen.getByTitle('Reset Position'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    expect(api.recordPuzzleEvent).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('recovers a failed response with persistence=%s by replaying the same answer', async (persisted) => {
    const saved = new Set<string>();
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (payload) => {
      if (!saved.has(payload.attemptId)) {
        saved.add(payload.attemptId);
        if (persisted) counts.solvedCount++;
        throw new TypeError('Response lost');
      }
      if (!persisted) counts.solvedCount++;
      return { ...payload, recordedAt: '2026-12-04T00:00:00Z' };
    });
    await open();
    await waitFor(() => expectCounts(0, 0));
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    await screen.findByText('Could not confirm this answer was recorded.');
    expectCounts(0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Retry recording answer 1' }));
    await waitFor(() => expectCounts(1, 0));
    const requests = vi.mocked(api.submitTrainingAttempt).mock.calls.map(([request]) => request);
    expect(requests[1]).toEqual(requests[0]);
  });

  it('does not submit the old puzzle under a replacement account while loading', async () => {
    await open();
    await waitFor(() => expectCounts(0, 0));
    vi.mocked(api.fetchPuzzles).mockReturnValue(new Promise(() => {}));
    act(() => { activeAccountStore.set({ id: 'account-b', username: 'fixture', platform: 'CHESS_COM' }); });
    const staleButton = screen.queryByRole('button', { name: 'Submit best answer' });
    if (staleButton) fireEvent.click(staleButton);
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Your puzzle attempts' })).not.toBeInTheDocument();
  });

  it('counts one timed answer but not later countdown expiry telemetry', async () => {
    await open();
    await waitFor(() => expectCounts(0, 0));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    await act(async () => { vi.advanceTimersByTime(10); });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));
    await act(async () => { vi.advanceTimersByTime(1); });
    fireEvent.click(screen.getByRole('button', { name: 'Submit best answer' }));
    await act(async () => { vi.advanceTimersByTime(30_100); });
    expect(api.recordPuzzleEvent).toHaveBeenCalledTimes(1);
    // Completed session must not emit late expiry attempt telemetry
    expect(api.submitTrainingAttempt).toHaveBeenCalledTimes(1);
    expect(counts).toEqual({ solvedCount: 1, failedCount: 0 });
  });

  it('counts a countdown expiry as a miss, with no scheduling event', async () => {
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    await act(async () => { vi.advanceTimersByTime(10); });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));
    await act(async () => { vi.advanceTimersByTime(1); });
    await act(async () => { vi.advanceTimersByTime(30_100); });
    expect(api.submitTrainingAttempt).toHaveBeenCalledTimes(1);
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();
    expect(counts).toEqual({ solvedCount: 0, failedCount: 1 });
  });
});
