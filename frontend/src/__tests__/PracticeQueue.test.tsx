import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PracticePuzzlesView, type PracticePuzzlesViewHandle } from '../components/PracticePuzzlesView';
import * as api from '../services/api';
import type { Puzzle } from '../types/puzzle';

vi.mock('../services/api', async () => ({
  ...await vi.importActual<typeof import('../services/api')>('../services/api'),
  fetchPuzzles: vi.fn(), fetchGames: vi.fn(), fetchClusterFreshness: vi.fn(),
  fetchPuzzleAttemptCount: vi.fn(), recordPuzzleEvent: vi.fn(), submitTrainingAttempt: vi.fn(), fetchPuzzleContinuation: vi.fn(),
  evaluateMove: vi.fn(),
}));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true) },
}));
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { onPieceDrop: (move: { sourceSquare: string; targetSquare: string }) => boolean } }) => (
    <button onClick={() => options.onPieceDrop({ sourceSquare: 'a2', targetSquare: 'a3' })}>Play a wrong move</button>
  ),
}));

const puzzle = (puzzleId: string, indexInWeakness: number): Puzzle => ({
  puzzleId, positionId: puzzleId, playerColor: 'WHITE', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  targetMove: 'e4', openingTitle: puzzleId, acceptableMoves: [], movesPlayed: [], priority: 1, timesReached: 2, mistakeCount: 1,
  mistakeRate: 50,
  weakness: { clusterId: 'c1', clusterType: 'STRUCTURAL', rank: 1, criticality: 'MISTAKE', puzzleCount: 2, indexInWeakness },
});
const QUEUE = [puzzle('first', 1), puzzle('second', 2)];
const board = () => screen.getByTestId('practice-board-area');
const games = (totalElements: number) => ({ content: [], totalElements, totalPages: 1, number: 0, size: 1 });
const built = (completedAt: string) => ({ built: true, completedAt, newAnalyzedGames: 0 });

const view = (hidden = false) => (
  <PracticePuzzlesView
    hidden={hidden}
    sessionStatus="authenticated"
    sessionUserId="user-1"
    activeAccountId="acc-1"
    activeUsername="player"
    sessionGatePromise={Promise.resolve(true)}
    sessionGateOpen
    onNavigateTab={vi.fn()}
  />
);
const next = async () => act(async () => { fireEvent.click(screen.getByTitle('Next Puzzle')); });

describe('the practice queue', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(api.fetchPuzzles).mockResolvedValue(QUEUE);
    vi.mocked(api.fetchGames).mockResolvedValue(games(3));
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(built('2026-11-30T12:00:00Z'));
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.recordPuzzleEvent).mockResolvedValue(undefined);
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (payload) => ({ ...payload, recordedAt: '2026-12-04T00:00:00Z' }));
    // The evaluation service rejects the wrong move the mock board plays (a3).
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({
      fen, move, bestMove: 'e4', bestEvalCp: 30, evalCp: -90, evalLoss: 1.2, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    }));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('shows the load error with Retry when the games read fails', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.fetchGames).mockRejectedValueOnce(new Error('HTTP 500'));
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No weaknesses to practise yet.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Filter by Type')).not.toBeInTheDocument();
  });

  it("tells a guest the backend has no account for to import games, not that loading failed", async () => {
    vi.mocked(api.fetchPuzzles).mockRejectedValue(new Error('ACCOUNT_NOT_FOUND'));
    render(
      <PracticePuzzlesView
        sessionStatus="unauthenticated"
        activeUsername="never-imported"
        sessionGatePromise={Promise.resolve(false)}
        sessionGateOpen={false}
        onNavigateTab={vi.fn()}
      />
    );
    expect(await screen.findByText('Import your games to start practising.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('looks again when the tab is shown with nothing to practise', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const shown = render(view());
    await screen.findByText('No weaknesses to practise yet.');
    shown.rerender(view(true));
    shown.rerender(view(false));
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'first'));
  });

  it('restarts from the top after the move that finds the clusters rebuilt, and drops the note on the next', async () => {
    render(view());
    await screen.findByText('Puzzle 1 of 2 · Structural weakness 1 · Mistake');
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(built('2026-12-01T18:00:00Z'));
    await next();
    expect(await screen.findByText('Your weaknesses were rebuilt.')).toBeInTheDocument();
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'first'));
    await next();
    expect(screen.queryByText('Your weaknesses were rebuilt.')).not.toBeInTheDocument();
  });

  it('resumes the saved place on the first queue only', async () => {
    localStorage.setItem('chessecho_puzzle_id', 'second c1');
    render(view());
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'second'));
    fireEvent.change(screen.getByLabelText('Filter by Speed'), { target: { value: 'RAPID' } });
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'first'));
    expect(api.fetchPuzzles).toHaveBeenLastCalledWith('acc-1', expect.objectContaining({ timeControl: 'RAPID' }));
  });

  it("brings a puzzle back after its countdown reaches Time's up", async () => {
    render(view());
    await screen.findByTestId('practice-board-area');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    await act(async () => { vi.advanceTimersByTime(10); });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));
    await act(async () => { vi.advanceTimersByTime(30_100); });
    await next();
    expect(board()).toHaveAttribute('data-puzzle-id', 'second');
    await next();
    expect(board()).toHaveAttribute('data-puzzle-id', 'first');
  });

  it('ends a queue opened on one weakness with Done, which a miss turns back into Next Puzzle', async () => {
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    const onReturnToTab = vi.fn();
    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="player"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen
        onNavigateTab={vi.fn()}
        onReturnToTab={onReturnToTab}
      />
    );
    await screen.findByTestId('practice-board-area');
    const only = puzzle('only', 1);
    act(() => actionsRef.current!.selectPracticeFromLibrary(only, [only], 'weaknesses', true));

    expect(screen.queryByRole('button', { name: /Weakness$/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Filter by Type')).not.toBeInTheDocument();
    expect(screen.getByTitle('Done')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
    await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT'));
    await next();
    expect(board()).toHaveAttribute('data-puzzle-id', 'only');
    await act(async () => { fireEvent.click(screen.getByTitle('Done')); });
    expect(onReturnToTab).toHaveBeenCalledWith('weaknesses');
  });

  it('keeps the Library puzzle as the saved place when opening it resets the filters', async () => {
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="player"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen
        onNavigateTab={vi.fn()}
      />
    );
    await screen.findByTestId('practice-board-area');
    fireEvent.change(screen.getByLabelText('Filter by Speed'), { target: { value: 'RAPID' } });
    await waitFor(() => expect(api.fetchPuzzles).toHaveBeenCalledTimes(2));
    await screen.findByTestId('practice-board-area');
    const lib = puzzle('lib', 1);
    act(() => actionsRef.current!.selectPracticeFromLibrary(lib, [lib], 'weaknesses', true));
    await waitFor(() => expect(api.fetchPuzzles).toHaveBeenCalledTimes(3));
    await act(async () => {});
    expect(localStorage.getItem('chessecho_puzzle_id')).toBe('lib c1');
  });

  it('keeps the queue when the side already chosen is pressed again', async () => {
    render(view());
    await screen.findByTestId('practice-board-area');
    await next();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Both Sides' })); });
    expect(board()).toHaveAttribute('data-puzzle-id', 'second');
    expect(api.fetchPuzzles).toHaveBeenCalledTimes(1);
  });

  it('keeps focus on a filter while the queue it asked for loads', async () => {
    render(view());
    await screen.findByTestId('practice-board-area');
    screen.getByLabelText('Filter by Speed').focus();
    fireEvent.change(screen.getByLabelText('Filter by Speed'), { target: { value: 'BLITZ' } });
    await waitFor(() => expect(api.fetchPuzzles).toHaveBeenCalledTimes(2));
    await screen.findByTestId('practice-board-area');
    expect(screen.getByLabelText('Filter by Speed')).toHaveFocus();
  });
});
