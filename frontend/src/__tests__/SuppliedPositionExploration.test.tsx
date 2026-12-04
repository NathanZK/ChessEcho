import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Home from '../app/page';
import * as api from '../services/api';
import { continuationService, moveEvaluationService } from '../services/continuationService';
import { activeTabStore } from '../utils/browserStores';
import { StopwatchTimer } from '../utils/timedTraining';

vi.mock('react-chessboard', () => ({
  Chessboard: ({
    options,
  }: {
    options: {
      position: string;
      onPieceDrop?: (args: { sourceSquare: string; targetSquare: string }) => boolean;
    };
  }) => (
    <div data-testid="board-position" data-position={options.position}>
      <button
        data-testid="play-e4"
        onClick={() => options.onPieceDrop?.({ sourceSquare: 'e2', targetSquare: 'e4' })}
      >
        Play e4
      </button>
      <button
        data-testid="play-d4"
        onClick={() => options.onPieceDrop?.({ sourceSquare: 'd2', targetSquare: 'd4' })}
      >
        Play d4
      </button>
      <button
        data-testid="play-black-c5"
        onClick={() => options.onPieceDrop?.({ sourceSquare: 'c7', targetSquare: 'c5' })}
      >
        Play c5
      </button>
    </div>
  ),
}));

vi.mock('../services/soundService', () => ({
  playSound: vi.fn(),
  soundService: {
    playSound: vi.fn(),
    playMoveSound: vi.fn(),
    isSoundEnabled: vi.fn().mockReturnValue(true),
  },
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchPuzzles: vi.fn(),
    fetchCurrentSession: vi.fn(),
    fetchAccounts: vi.fn(),
    fetchLongDecisions: vi.fn(),
    fetchPuzzleAttemptCount: vi.fn(),
    submitTrainingAttempt: vi.fn(),
    fetchPuzzleContinuation: vi.fn(),
    evaluateMove: vi.fn(),
    recordPuzzleEvent: vi.fn(),
    fetchRecurringWeaknesses: vi.fn().mockResolvedValue([]),
    fetchWeaknesses: vi.fn().mockResolvedValue([]),
  };
});

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const BLACK_TO_MOVE_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1';
const AFTER_D4_FEN = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';

const getVisibleBoard = () => {
  const board = screen.getAllByTestId('board-position').find((element) => !element.closest('[hidden]'));
  if (!board) throw new Error('The active chessboard was not found.');
  return board;
};

/** Presses the one way back and waits for the browser to arrive. */
async function goBack() {
  const arrived = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Back to / }));
    await arrived;
  });
}

describe('user-supplied position exploration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    continuationService.clear();
    moveEvaluationService.clear();
    localStorage.clear();
    window.history.replaceState(null, '', '#puzzles');
    activeTabStore.set('puzzles');
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'unauthenticated' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([]);
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: START_FEN,
      move: 'e4',
      bestMove: 'e4',
      bestEvalCp: 20,
      evalCp: 20,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue({
      fen: AFTER_E4_FEN,
      requestedMode: 'ENGINE',
      effectiveProvider: 'ENGINE',
      candidates: [
        {
          move: 'Nf3',
          resultingFen: AFTER_E4_FEN,
          providerType: 'ENGINE',
          evalLoss: 0,
        },
      ],
    });
  });

  function openExploreModal() {
    fireEvent.click(screen.getByRole('button', { name: 'Explore / Tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Explore a position…' }));
  }

  it('opens Header Explore Position in Practice Puzzles shell in IDLE, evaluates moves dynamically, and enters Line Exploration', async () => {
    render(<Home />);
    await waitFor(() => expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument());
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('FEN Position'), { target: { value: START_FEN } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    expect(getVisibleBoard()).toHaveAttribute('data-position', START_FEN);
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
    expect(screen.getByText(/Find (White|Black)'s best move/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue Exploration/i })).not.toBeInTheDocument();

    fireEvent.click(within(getVisibleBoard()).getByTestId('play-e4'));
    await waitFor(
      () => expect(api.evaluateMove).toHaveBeenCalledWith(START_FEN, 'e4'),
      { timeout: 1500 },
    );
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Continue Exploration/i })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: /Continue Exploration/i }));
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
  });

  it('launches exploration from the exact black-to-move Long Decisions FEN without requiring its historical move', async () => {
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'alice' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([
      { id: 'account-a', username: 'fixture', platform: 'CHESS_COM' },
    ]);
    vi.mocked(api.fetchLongDecisions).mockResolvedValue({
      content: [{
        id: 'occurrence-a',
        positionId: 'position-a',
        fen: BLACK_TO_MOVE_FEN,
        playerColor: 'BLACK',
        plyNumber: 2,
        movePlayed: 'e5',
        decisionTimeMs: 45_000,
        timeControl: 'RAPID',
        severity: 'SIGNIFICANT',
        platformGameId: 'game-a',
        playedAt: '2026-02-03T12:00:00Z',
        opponentUsername: 'opponent',
      }],
      page: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
    });
    activeTabStore.set('long-decisions');
    render(<Home />);

    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'SIGNIFICANT' } });
    await waitFor(() => expect(api.fetchAccounts).toHaveBeenCalled());
    await waitFor(() => expect(api.fetchLongDecisions).toHaveBeenCalledWith(
      'account-a',
      { minSeverity: 'SIGNIFICANT', timeControl: undefined },
      0,
      20,
    ));
    expect(await screen.findByText('45.0 s')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Practice this decision' }));

    expect(getVisibleBoard()).toHaveAttribute('data-position', BLACK_TO_MOVE_FEN);
    // Opened in the main puzzle experience, not raw Line Exploration
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
    expect(screen.getByText(/Find (White|Black)'s best move/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue Exploration/i })).not.toBeInTheDocument();

    // User can attempt a move from the position with dynamic evaluation
    fireEvent.click(within(getVisibleBoard()).getByTestId('play-black-c5'));
    await waitFor(() => expect(api.evaluateMove).toHaveBeenCalledWith(BLACK_TO_MOVE_FEN, 'c5'));
    // A decision is no recurring weakness, so spaced repetition hears nothing of it
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();

    // User can transition into Line Exploration
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Continue Exploration/i })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: /Continue Exploration/i }));
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();

    // Exit Exploration returns to the solved position; only "Back to" leaves practice
    fireEvent.click(screen.getByTitle('Exit Exploration'));
    expect(screen.getByRole('button', { name: /Continue Exploration/i })).toBeInTheDocument();
    await goBack();
    expect(screen.getByRole('region', { name: /Decision Timing|Long Decisions/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Severity')).toHaveValue('SIGNIFICANT');
    expect(screen.getByText('45.0 s')).toBeInTheDocument();
  });

  it('starts a fresh timed practice after leaving Decision Timing practice mid-exploration', async () => {
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'alice' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([
      { id: 'account-a', username: 'fixture', platform: 'CHESS_COM' },
    ]);
    vi.mocked(api.fetchLongDecisions).mockResolvedValue({
      content: [{
        id: 'occurrence-a',
        positionId: 'position-a',
        fen: BLACK_TO_MOVE_FEN,
        playerColor: 'BLACK',
        plyNumber: 2,
        movePlayed: 'e5',
        decisionTimeMs: 45_000,
        timeControl: 'RAPID',
        severity: 'SIGNIFICANT',
        platformGameId: 'game-a',
        playedAt: '2026-02-03T12:00:00Z',
        opponentUsername: 'opponent',
      }],
      page: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
    });
    activeTabStore.set('long-decisions');
    render(<Home />);

    fireEvent.click(await screen.findByRole('button', { name: 'Practice this decision' }));
    fireEvent.click(within(getVisibleBoard()).getByTestId('play-black-c5'));
    fireEvent.click(await screen.findByRole('button', { name: /Continue Exploration/i }));
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();

    // Leave through the practice header instead of the workbench Exit button
    await goBack();
    expect(screen.getByRole('region', { name: /Decision Timing|Long Decisions/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Practice this decision' }));
    expect(getVisibleBoard()).toHaveAttribute('data-position', BLACK_TO_MOVE_FEN);
    expect(screen.getByText(/Find Black's best move/i)).toBeInTheDocument();
  });

  it.each([
    ['practice', false],
    ['Line Exploration', true],
  ])('preserves Decision Timing filters, results and scroll position when returning from %s', async (_label, viaExploration) => {
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'alice' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([
      { id: 'account-a', username: 'fixture', platform: 'CHESS_COM' },
    ]);
    vi.mocked(api.fetchLongDecisions).mockResolvedValue({
      content: [{
        id: 'occurrence-a',
        positionId: 'position-a',
        fen: BLACK_TO_MOVE_FEN,
        playerColor: 'BLACK',
        plyNumber: 2,
        movePlayed: 'e5',
        decisionTimeMs: 45_000,
        timeControl: 'BLITZ',
        severity: 'SIGNIFICANT',
        platformGameId: 'game-a',
        playedAt: '2026-02-03T12:00:00Z',
        opponentUsername: 'opponent',
      }],
      page: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
    });
    activeTabStore.set('long-decisions');
    render(<Home />);

    await waitFor(() => expect(api.fetchAccounts).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Blitz' }));
    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'CRITICAL' } });
    expect(await screen.findByText('45.0 s')).toBeInTheDocument();
    const searchCount = vi.mocked(api.fetchLongDecisions).mock.calls.length;

    const main = screen.getByRole('main');
    main.scrollTop = 480;
    fireEvent.click(screen.getByRole('button', { name: 'Practice this decision' }));
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
    main.scrollTop = 0;
    if (viaExploration) {
      fireEvent.click(within(getVisibleBoard()).getByTestId('play-black-c5'));
      fireEvent.click(await screen.findByRole('button', { name: /Continue Exploration/i }));
      expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
    }

    await goBack();

    expect(screen.getByRole('region', { name: /Decision Timing|Long Decisions/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Blitz' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Severity')).toHaveValue('CRITICAL');
    expect(screen.getByText('45.0 s')).toBeInTheDocument();
    expect(api.fetchLongDecisions).toHaveBeenCalledTimes(searchCount);
    await waitFor(() => expect(main.scrollTop).toBe(480));
  });

  it('restores the selected puzzle board history and feedback after Long Decisions exploration', async () => {
    const puzzle = {
      puzzleId: 'preserved-puzzle',
      positionId: 'preserved-puzzle',
      fen: START_FEN,
      playerColor: 'WHITE' as const,
      targetMove: 'e4',
      acceptableMoves: [],
      movesPlayed: [],
      openingTitle: 'Restorable puzzle',
      priority: 1,
      timesReached: 3,
      mistakeCount: 1,
      mistakeRate: 33,
    };
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'alice' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([
      { id: 'account-a', username: 'fixture', platform: 'CHESS_COM' },
    ]);
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle]);
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.recordPuzzleEvent).mockResolvedValue();
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (request) => ({
      ...request,
      recordedAt: '2026-02-03T12:00:00Z',
    }));
    vi.mocked(api.fetchLongDecisions).mockResolvedValue({
      content: [{
        id: 'occurrence-a',
        positionId: 'position-a',
        fen: BLACK_TO_MOVE_FEN,
        playerColor: 'BLACK',
        plyNumber: 2,
        movePlayed: 'e5',
        decisionTimeMs: 45_000,
        timeControl: 'RAPID',
        severity: 'SIGNIFICANT',
        platformGameId: 'game-a',
        playedAt: '2026-02-03T12:00:00Z',
        opponentUsername: 'opponent',
      }],
      page: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
    });
    const pauseStopwatch = vi.spyOn(StopwatchTimer.prototype, 'pause');
    const resumeStopwatch = vi.spyOn(StopwatchTimer.prototype, 'resume');
    // The evaluation service rejects d4 (#956: every non-target move is judged there), so the board rolls back.
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: START_FEN, move: 'd4', bestMove: 'e4', bestEvalCp: 20, evalCp: -90, evalLoss: 1.1, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    });
    render(<Home />);

    await screen.findByText('Restorable puzzle');
    fireEvent.click(screen.getByRole('button', { name: 'Stopwatch' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    fireEvent.click(screen.getByTestId('play-d4'));
    await screen.findByText('Not the Recommended Move');
    await waitFor(() => expect(api.recordPuzzleEvent).toHaveBeenCalledTimes(1));
    const recordedPuzzleAttempts = vi.mocked(api.recordPuzzleEvent).mock.calls.length;
    // The clock also pauses while the move is judged; count from the moment the user leaves.
    const pauses = pauseStopwatch.mock.calls.length;
    const resumes = resumeStopwatch.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: /Explore \/ Tools/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Decision Timing|Long Decisions/i }));
    await screen.findByText('45.0 s');
    fireEvent.click(screen.getByRole('button', { name: 'Practice this decision' }));
    expect(pauseStopwatch).toHaveBeenCalledTimes(pauses + 1);
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
    await goBack();
    fireEvent.click(screen.getByRole('button', { name: 'Practice Puzzles' }));
    expect(resumeStopwatch).toHaveBeenCalledTimes(resumes + 1);

    expect(screen.getByText('Restorable puzzle')).toBeInTheDocument();
    expect(getVisibleBoard()).toHaveAttribute('data-position', START_FEN);
    expect(screen.getByText('Not the Recommended Move')).toBeInTheDocument();
    expect(screen.getByText(/0:\d{2}/)).toBeInTheDocument();
    expect(api.recordPuzzleEvent).toHaveBeenCalledTimes(recordedPuzzleAttempts);
  });

  it('keeps Long Decisions and selected puzzle state unchanged when an occurrence FEN is invalid', async () => {
    const puzzle = {
      puzzleId: 'preserved-puzzle',
      fen: START_FEN,
      playerColor: 'WHITE' as const,
      targetMove: 'e4',
      acceptableMoves: [],
      movesPlayed: [],
      openingTitle: 'Restorable puzzle',
      priority: 1,
      timesReached: 3,
      mistakeCount: 1,
      mistakeRate: 33,
    };
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'alice' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([
      { id: 'account-a', username: 'fixture', platform: 'CHESS_COM' },
    ]);
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle]);
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.fetchLongDecisions).mockResolvedValue({
      content: [{
        id: 'invalid-occurrence',
        positionId: 'position-a',
        fen: 'not a valid FEN',
        playerColor: 'BLACK',
        plyNumber: 2,
        movePlayed: 'e5',
        decisionTimeMs: 45_000,
        timeControl: 'RAPID',
        severity: 'SIGNIFICANT',
        platformGameId: 'game-a',
        playedAt: '2026-02-03T12:00:00Z',
        opponentUsername: 'opponent',
      }],
      page: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
    });
    // The evaluation service rejects d4 (#956: every non-target move is judged there), so the board rolls back.
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: START_FEN, move: 'd4', bestMove: 'e4', bestEvalCp: 20, evalCp: -90, evalLoss: 1.1, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    });
    render(<Home />);

    await screen.findByText('Restorable puzzle');
    fireEvent.click(screen.getByRole('button', { name: 'Stopwatch' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    fireEvent.click(screen.getByTestId('play-d4'));
    await screen.findByText('Not the Recommended Move');

    fireEvent.click(screen.getByRole('button', { name: /Explore \/ Tools/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Decision Timing|Long Decisions/i }));
    await screen.findByText('45.0 s');
    fireEvent.click(screen.getByRole('button', { name: 'Practice this decision' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Could not start practice');
    expect(screen.getByRole('region', { name: /Decision Timing|Long Decisions/ })).toBeInTheDocument();
    expect(screen.getByText('45.0 s')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Practice Puzzles' }));
    expect(screen.getByText('Restorable puzzle')).toBeInTheDocument();
    expect(getVisibleBoard()).toHaveAttribute('data-position', START_FEN);
    expect(screen.getByText('Not the Recommended Move')).toBeInTheDocument();
    expect(screen.getByText(/0:\d{2}/)).toBeInTheDocument();
  });

  it('starts from the selected PGN ply into the Practice Puzzles shell and allows Line Exploration', async () => {
    render(<Home />);
    await waitFor(() => expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument());
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'PGN' }));
    fireEvent.change(within(dialog).getByLabelText('PGN'), {
      target: { value: '1. e4 e5 2. Nf3' },
    });
    fireEvent.change(within(dialog).getByLabelText('Choose a position'), { target: { value: '3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    const selectedFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
    expect(getVisibleBoard()).toHaveAttribute('data-position', selectedFen);
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
    expect(screen.getByText(/Find (White|Black)'s best move/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue Exploration/i })).not.toBeInTheDocument();
    // Opened from Practice Puzzles itself, so there is nowhere to go back to
    expect(screen.queryByRole('button', { name: /^Back to / })).not.toBeInTheDocument();
  });

  it('preserves ordinary Practice Puzzles context when opening a supplied position and restores previous puzzle on exit', async () => {
    const puzzle = {
      puzzleId: 'active-practice-puzzle',
      fen: START_FEN,
      playerColor: 'WHITE' as const,
      targetMove: 'e4',
      acceptableMoves: [],
      movesPlayed: [],
      openingTitle: 'King\'s Pawn Opening',
      priority: 1,
      timesReached: 10,
      mistakeCount: 2,
      mistakeRate: 20,
    };
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'alice' });
    vi.mocked(api.fetchAccounts).mockResolvedValue([
      { id: 'account-a', username: 'fixture', platform: 'CHESS_COM' },
    ]);
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle]);
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 5, failedCount: 2 });

    render(<Home />);
    await screen.findByText('King\'s Pawn Opening');
    expect(getVisibleBoard()).toHaveAttribute('data-position', START_FEN);

    // Open Header Explore Position
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('FEN Position'), { target: { value: AFTER_D4_FEN } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    // Verify supplied position in Practice Puzzles shell
    expect(getVisibleBoard()).toHaveAttribute('data-position', AFTER_D4_FEN);
    expect(screen.queryByText('King\'s Pawn Opening')).not.toBeInTheDocument();
    expect(screen.getByText(/Find (White|Black)'s best move/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue Exploration/i })).not.toBeInTheDocument();

    // The Practice Puzzles tab ends the supplied position and shows the queue
    fireEvent.click(screen.getByRole('button', { name: 'Practice Puzzles' }));

    // Verify previous ordinary puzzle context is restored cleanly without empty state
    expect(screen.queryByText('Sign in to see your positions.')).not.toBeInTheDocument();
    expect(screen.getByText('King\'s Pawn Opening')).toBeInTheDocument();
    expect(getVisibleBoard()).toHaveAttribute('data-position', START_FEN);
  });

  it('displays explicit best-move badge and evaluation when best move is played on supplied position', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: START_FEN,
      move: 'e4',
      bestMove: 'e4',
      bestEvalCp: 20,
      evalCp: 20,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });

    render(<Home />);
    await waitFor(() => expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument());
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('FEN Position'), { target: { value: START_FEN } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    fireEvent.click(within(getVisibleBoard()).getByTestId('play-e4'));
    await waitFor(() => expect(api.evaluateMove).toHaveBeenCalledWith(START_FEN, 'e4'));

    await waitFor(() => {
      expect(screen.getByText('Puzzle Solved! 🎉')).toBeInTheDocument();
      expect(screen.getByText(/is the best move!/i)).toBeInTheDocument();
      expect(screen.queryByText(/is an acceptable alternative!/i)).not.toBeInTheDocument();
    });
  });

  it('displays acceptable alternative feedback naming engine best move on supplied position', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: START_FEN,
      move: 'd4',
      bestMove: 'e4',
      bestEvalCp: 20,
      evalCp: 15,
      evalLoss: 0.05,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });

    render(<Home />);
    await waitFor(() => expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument());
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('FEN Position'), { target: { value: START_FEN } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    fireEvent.click(within(getVisibleBoard()).getByTestId('play-d4'));
    await waitFor(() => expect(api.evaluateMove).toHaveBeenCalledWith(START_FEN, 'd4'));

    await waitFor(() => {
      expect(screen.getByText('Good Move! 👍')).toBeInTheDocument();
      expect(screen.getByText(/is an acceptable alternative!/i)).toHaveTextContent('e4 is #1 best');
      expect(screen.queryByText('Puzzle Solved! 🎉')).not.toBeInTheDocument();
    });
  });

  it('rejects inaccurate move (>0.80 loss) with clear feedback and resets board to pre-move position', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: START_FEN,
      move: 'd4',
      bestMove: 'e4',
      bestEvalCp: 20,
      evalCp: -80,
      evalLoss: 1.0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: false,
    });

    render(<Home />);
    await waitFor(() => expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument());
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('FEN Position'), { target: { value: START_FEN } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    fireEvent.click(within(getVisibleBoard()).getByTestId('play-d4'));
    await waitFor(() => expect(api.evaluateMove).toHaveBeenCalledWith(START_FEN, 'd4'));

    await waitFor(() => {
      expect(screen.getByText('Not the Recommended Move')).toBeInTheDocument();
      expect(getVisibleBoard()).toHaveAttribute('data-position', START_FEN);
    });
  });

  it('locks board against second move during delayed evaluation, preserves provisional attempt across retry, and permits post-evaluation exploration', async () => {
    let rejectEval: (err: unknown) => void = () => {};
    const deferredEval = new Promise<api.MoveEvaluationResponse | null>((_resolve, reject) => {
      rejectEval = reject;
    });

    vi.mocked(api.evaluateMove).mockReturnValue(deferredEval);

    render(<Home />);
    await waitFor(() => expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument());
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('FEN Position'), { target: { value: START_FEN } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    // 1. Submit initial move
    fireEvent.click(within(getVisibleBoard()).getByTestId('play-e4'));
    expect(await screen.findByText('Evaluating move...')).toBeInTheDocument();
    expect(screen.getByText('Evaluating…')).toHaveAttribute('role', 'status');
    expect(getVisibleBoard()).toHaveAttribute('data-position', AFTER_E4_FEN);
    expect(api.evaluateMove).toHaveBeenCalledTimes(1);

    // 2. Attempt second move while evaluation is in-flight -> MUST BE REJECTED
    fireEvent.click(within(getVisibleBoard()).getByTestId('play-d4'));
    expect(getVisibleBoard()).toHaveAttribute('data-position', AFTER_E4_FEN);
    expect(api.evaluateMove).toHaveBeenCalledTimes(1);

    // 3. Evaluation fails with network error
    rejectEval(new Error('Network connection dropped'));
    expect(await screen.findByText('Move Evaluation Failed')).toBeInTheDocument();
    expect(screen.queryByText('Evaluating…')).not.toBeInTheDocument();
    expect(screen.getByText('Network connection dropped')).toBeInTheDocument();
    // Provisional position must be preserved
    expect(getVisibleBoard()).toHaveAttribute('data-position', AFTER_E4_FEN);

    // 4. Attempt second move while in retryable error state -> MUST BE REJECTED
    fireEvent.click(within(getVisibleBoard()).getByTestId('play-d4'));
    expect(getVisibleBoard()).toHaveAttribute('data-position', AFTER_E4_FEN);
    expect(api.evaluateMove).toHaveBeenCalledTimes(1);

    // 5. Retry evaluation evaluates the original attempt against immutable preMoveFen
    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: START_FEN,
      move: 'e4',
      bestMove: 'e4',
      bestEvalCp: 20,
      evalCp: 20,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });

    fireEvent.click(screen.getByRole('button', { name: /Retry evaluation/i }));
    await waitFor(() => expect(api.evaluateMove).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.evaluateMove).mock.calls[1]).toEqual([START_FEN, 'e4']);
    expect(api.recordPuzzleEvent).not.toHaveBeenCalled();

    // 6. On success, post-evaluation exploration actions become available
    expect(await screen.findByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    expect(screen.queryByText('Evaluating…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Continue Exploration/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Continue Exploration/i }));
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
  });

  it.each([
    ['answers', false],
    ['fails', true],
  ])('shows "Evaluating…" on the board for an exploration move until the engine %s', async (_, fails) => {
    render(<Home />);
    await waitFor(() => expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument());
    openExploreModal();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('FEN Position'), { target: { value: START_FEN } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));
    fireEvent.click(within(getVisibleBoard()).getByTestId('play-e4'));
    fireEvent.click(await screen.findByRole('button', { name: /Continue Exploration/i }));

    let succeed: (value: null) => void = () => {};
    let fail: (reason: Error) => void = () => {};
    vi.mocked(api.evaluateMove).mockReturnValueOnce(new Promise((resolve, reject) => { succeed = resolve; fail = reject; }));
    fireEvent.click(within(getVisibleBoard()).getByTestId('play-black-c5'));

    expect(await screen.findByText('Evaluating…')).toBeInTheDocument();

    await act(async () => (fails ? fail(new Error('offline')) : succeed(null)));

    await waitFor(() => expect(screen.queryByText('Evaluating…')).not.toBeInTheDocument());
  });
});
