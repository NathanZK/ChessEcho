import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { PracticePuzzlesView, type PracticePuzzlesViewHandle } from '../components/PracticePuzzlesView';
import * as api from '../services/api';
import { continuationService, moveEvaluationService } from '../services/continuationService';
import type { Puzzle } from '@/types/puzzle';
import { buildSimilarPositionPracticePuzzle } from '../utils/gameAnalysisPuzzle';
import { CountdownTimer } from '../utils/timedTraining';

const DROPS: Array<[string, string]> = [['e2', 'e4'], ['d2', 'd4'], ['g1', 'f3'], ['e7', 'e5']];

vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { position: string; onPieceDrop?: (args: { sourceSquare: string; targetSquare: string }) => boolean } }) => (
    <div data-testid="mock-chessboard" data-position={options.position}>
      {DROPS.map(([from, to]) => (
        <button key={from + to} data-testid={`drop-${from}-${to}`} onClick={() => options.onPieceDrop?.({ sourceSquare: from, targetSquare: to })} />
      ))}
    </div>
  ),
}));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(),
  soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true), toggleSound: vi.fn() },
}));
vi.mock('../services/api', async () => ({
  ...(await vi.importActual<typeof import('../services/api')>('../services/api')),
  fetchPuzzles: vi.fn(),
  fetchPuzzleContinuation: vi.fn(),
  evaluateMove: vi.fn(),
  fetchPuzzleAttemptCount: vi.fn(),
  recordPuzzleEvent: vi.fn(),
  submitTrainingAttempt: vi.fn(),
}));

const START = new Chess().fen();
const after = (...moves: string[]) => {
  const game = new Chess();
  moves.forEach((move) => game.move(move));
  return game.fen();
};
const puzzle: Puzzle = {
  puzzleId: 'p-1', positionId: 'p-1', fen: START, playerColor: 'WHITE', targetMove: 'e4', openingTitle: 'Line puzzle',
  acceptableMoves: [], movesPlayed: [], priority: 1, timesReached: 5, mistakeCount: 2, mistakeRate: 40,
};
/** After 1.e4 the line still forces one more White move: ...e5, Nf3, ...Nc6. */
const forcedReply = (fen: string): api.ContinuationResponse => ({
  fen, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE',
  candidates: [{ move: 'e5', resultingFen: after('e4', 'e5'), providerType: 'ENGINE', continuationSanMoves: ['Nf3', 'Nc6'] }],
});

const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
// One promise for every render, as the page passes it: a new one would reload the queue.
const gate = Promise.resolve(true);
const view = (hidden = false) => (
  <PracticePuzzlesView
    hidden={hidden} actionsRef={actionsRef} sessionStatus="authenticated" sessionUserId="user-1"
    activeAccountId="account-1" activeUsername="tester" sessionGatePromise={gate}
    sessionGateOpen onNavigateTab={vi.fn()}
  />
);
const boardFen = () => screen.getByTestId('practice-board-area').getAttribute('data-board-fen');
const drop = (move: string) => fireEvent.click(screen.getByTestId(`drop-${move}`));
const attempts = () => vi.mocked(api.submitTrainingAttempt).mock.calls.map(([payload]) => payload);
async function open() {
  const rendered = render(view());
  await screen.findByText('Line puzzle');
  return rendered;
}

describe('practice session regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    continuationService.clear();
    moveEvaluationService.clear();
    localStorage.clear();
    window.history.replaceState(null, '', '#puzzles');
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle]);
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (fen) => (fen === after('e4') ? forcedReply(fen) : null));
    // The evaluation service agrees with the stored target (1.e4) and rejects any other first move.
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => {
      const good = fen !== START || move === 'e4';
      return {
        fen, move, bestMove: good ? move : 'e4', bestEvalCp: 20, evalCp: good ? 20 : -140,
        evalLoss: good ? 0 : 1.6, maxEvalLoss: 0.8, threshold: 0.8, acceptable: good,
      };
    });
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.recordPuzzleEvent).mockResolvedValue(undefined);
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (payload) => ({ ...payload, recordedAt: '2026-12-04T00:00:00Z' }));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('plays a forced reply that arrived while the position was off screen', async () => {
    let answer!: (value: api.ContinuationResponse) => void;
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation((fen) =>
      fen === after('e4') ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(null));
    const rendered = await open();
    drop('e2-e4');
    rendered.rerender(view(true));
    await act(async () => { answer(forcedReply(after('e4'))); });
    rendered.rerender(view(false));
    await waitFor(() => expect(boardFen()).toBe(after('e4', 'e5')));
  });

  it('does not score a move the engine cannot compare, even on a position with a stored target (PO-DEC-05, #956)', async () => {
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({
      fen, move, bestMove: 'e4', bestEvalCp: -9970, evalCp: null, evalLoss: 0, maxEvalLoss: 0.8, threshold: 0.8, acceptable: true,
    }));
    await open();
    drop('d2-d4');
    await waitFor(() => expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'UNSCORED'));
    expect(boardFen()).toBe(START);
    expect(attempts()).toHaveLength(0);
  });

  it('keeps the schedule of a practised position opened without recurrence counts, as from Progress (#956)', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([{ ...puzzle, timesReached: 0, mistakeCount: 0, mistakeRate: 0, practised: true }]);
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    await open();
    drop('e2-e4');
    await waitFor(() => expect(api.recordPuzzleEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'SOLVED' })));
    expect(screen.queryByText('Mistake Rate')).toBeNull();
  });

  it('leaves blindfold on Try again', async () => {
    await open();
    drop('d2-d4');
    await screen.findByText('Not the Recommended Move');
    fireEvent.click(screen.getByRole('button', { name: /train blindfold/i }));
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.queryByText('Blindfold continuation')).toBeNull();
    expect(screen.getByTestId('mock-chessboard').getAttribute('data-position')).toBe(START);
  });

  it('keeps a solved position solved when Reset is pressed during exploration', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    await open();
    drop('e2-e4');
    fireEvent.click(await screen.findByRole('button', { name: /continue exploration/i }));
    fireEvent.click(screen.getByTitle('Reset Position'));
    expect(screen.getByRole('button', { name: /continue exploration/i })).toBeInTheDocument();
    drop('d2-d4');
    expect(attempts()).toHaveLength(1);
  });

  it('keeps "Time\'s up" for the position when the timer mode changes', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));
    await act(async () => { vi.advanceTimersByTime(10); });
    await act(async () => { vi.advanceTimersByTime(31_000); });
    fireEvent.click(screen.getByRole('button', { name: 'Stopwatch' }));
    await act(async () => { vi.advanceTimersByTime(10); });
    drop('e2-e4');
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(attempts().at(-1)).toMatchObject({ solved: false, outcome: 'CANCELLED' });
    expect(screen.queryByText(/Solved in/)).toBeNull();
  });

  it('reports the line\'s first move after stepping back to the start and forward again', async () => {
    await open();
    drop('e2-e4');
    await waitFor(() => expect(boardFen()).toBe(after('e4', 'e5')));
    fireEvent.click(screen.getByTitle(/Previous Move/i));
    fireEvent.click(screen.getByTitle(/Next Move/i));
    drop('g1-f3');
    await waitFor(() => expect(api.recordPuzzleEvent).toHaveBeenCalled());
    expect(vi.mocked(api.recordPuzzleEvent).mock.calls[0][0].submittedMove).toBe('e4');
  });

  it('shows the queue when browser Back leaves a position opened from Practice Puzzles', async () => {
    await open();
    await act(async () => {
      actionsRef.current?.explorePosition({ fen: after('e4'), sanHistory: [] }, 'puzzles');
    });
    expect(screen.getByText('Custom Position')).toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    expect(screen.getByText('Line puzzle')).toBeInTheDocument();
  });

  it('shows no "Solved in" for a missed Decision Timing move', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({
      fen, move, bestMove: 'd4', bestEvalCp: 20, evalCp: -90, evalLoss: 1.1, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    }));
    await open();
    await act(async () => {
      actionsRef.current?.exploreLongDecision({
        id: 'd-1', positionId: 'pos-d-1', fen: START, playerColor: 'WHITE', plyNumber: 1, movePlayed: 'e4',
        decisionTimeMs: 45_000, timeControl: 'RAPID', severity: 'CRITICAL', platformGameId: 'g', playedAt: null, opponentUsername: null,
      });
    });
    drop('d2-d4');
    await screen.findByText('Not the Recommended Move');
    expect(screen.queryByText(/Solved in/)).toBeNull();
  });

  it('asks for a best move on a My Games similar position', () => {
    const similar = buildSimilarPositionPracticePuzzle(
      { rank: 1, score: 1, staticScore: 1, dynamicScore: 1, positionId: 'pos-s', fen: START, canonicalFen: START, searchStatus: null, achievedDepth: 0, principalVariations: [], occurrences: [] },
      { gameId: 'g', whiteUsername: 'a', blackUsername: 'b', analysisStatus: 'ANALYZED', plies: [] }
    );
    expect(similar.prompt).toBe('best move or an acceptable alternative from this matching pawn structure.');
  });

  it('records a solve after Hint as unsolved, with no "Solved in"', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
    drop('e2-e4');
    await screen.findByText('Puzzle Solved! 🎉');
    await waitFor(() => expect(attempts()).toHaveLength(1));
    expect(attempts()[0]).toMatchObject({ solved: false, outcome: 'SUBMITTED' });
    expect(screen.queryByText(/Solved in/)).toBeNull();
  });

  it('holds the clock while the browser tab is hidden and carries on afterwards', async () => {
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stopwatch' }));
    await act(async () => { vi.advanceTimersByTime(2_000); });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByText('0:02')).toBeInTheDocument();
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(screen.getByText('0:05')).toBeInTheDocument();
    hidden.mockRestore();
  });

  it('shows "Solved" equal to "solved n times", and no best line while the solve is not stored', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 3, failedCount: 0, bestSolvedMs: 60_000 });
    vi.mocked(api.submitTrainingAttempt).mockRejectedValueOnce(new TypeError('offline'));
    await open();
    drop('e2-e4');
    await screen.findByText('Could not confirm this answer was recorded.');
    expect(screen.queryByText(/solved \d+ times/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /retry recording answer/i }));
    await screen.findByText(/solved 4 times/);
    expect(screen.getByText('Solved: 4')).toBeInTheDocument();
  });

  it('counts a move made just as the countdown ends as time up', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    // The allowance is used up, but the clock's next tick has not run yet.
    const remaining = vi.spyOn(CountdownTimer.prototype, 'getRemaining').mockReturnValue(0);
    drop('e2-e4');
    await waitFor(() => expect(attempts().length).toBe(2));
    expect(attempts().map((a) => [a.outcome, a.solved])).toEqual([['EXPIRED', false], ['CANCELLED', false]]);
    remaining.mockRestore();
  });

  it('puts the moves-left counter back to its full count on Try again', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (fen) =>
      fen === START
        ? { fen, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE', candidates: [{ move: 'e4', resultingFen: after('e4'), providerType: 'ENGINE', continuationSanMoves: ['e5', 'Nf3'] }] }
        : null);
    await open();
    await screen.findByText('2 moves left');
    drop('d2-d4');
    await screen.findByText('Not the Recommended Move');
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('2 moves left')).toBeInTheDocument();
    expect(boardFen()).toBe(START);
  });
});
