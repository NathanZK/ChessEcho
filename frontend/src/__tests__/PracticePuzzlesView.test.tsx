import React from 'react';
import { render, screen, waitFor, fireEvent, act, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PracticePuzzlesView, type PracticePuzzlesViewHandle } from '@/components/PracticePuzzlesView';
import * as api from '@/services/api';

vi.mock('@/services/api', async () => {
  const actual = await vi.importActual<typeof import('@/services/api')>('@/services/api');
  return {
    ...actual,
    fetchPuzzles: vi.fn(),
    fetchPuzzleContinuation: vi.fn(),
    evaluateMove: vi.fn(),
    submitTrainingAttempt: vi.fn().mockResolvedValue({
      attemptId: 'test-attempt',
      puzzleId: 'puzzle-1',
      mode: 'STOPWATCH',
      elapsedMs: 1000,
      outcome: 'SUBMITTED',
      recordedAt: '2026-03-01T12:00:00Z',
    }),
  };
});

vi.mock('react-chessboard', () => ({
  Chessboard: ({
    options,
  }: {
    options?: {
      position: string;
      onPieceDrop?: (args: { sourceSquare: string; targetSquare: string }) => boolean;
    };
  }) => (
    <div data-testid="mock-chessboard" data-position={options?.position}>
      <button
        data-testid="play-c5-drop"
        onClick={() => options?.onPieceDrop?.({ sourceSquare: 'c7', targetSquare: 'c5' })}
      >
        Play c5
      </button>
      <button
        data-testid="play-e5-drop"
        onClick={() => options?.onPieceDrop?.({ sourceSquare: 'e7', targetSquare: 'e5' })}
      >
        Play e5
      </button>
      <button
        data-testid="play-d4-drop"
        onClick={() => options?.onPieceDrop?.({ sourceSquare: 'd2', targetSquare: 'd4' })}
      >
        Play d4
      </button>
    </div>
  ),
}));

describe('PracticePuzzlesView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.submitTrainingAttempt).mockResolvedValue({
      attemptId: 'test-attempt',
      puzzleId: 'puzzle-1',
      mode: 'STOPWATCH',
      elapsedMs: 1000,
      outcome: 'SUBMITTED',
      recordedAt: '2026-03-01T12:00:00Z',
    });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('renders loading state initially while puzzles are loading', () => {
    vi.mocked(api.fetchPuzzles).mockReturnValue(new Promise(() => {}));

    render(
      <PracticePuzzlesView
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    expect(screen.getByText(/Loading Practice Puzzles/i)).toBeInTheDocument();
  });

  it('renders empty puzzle state when no puzzles are returned', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);

    render(
      <PracticePuzzlesView
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/No Practice Puzzles Available/i)).toBeInTheDocument();
    });
  });

  it('renders puzzle board and controls when puzzles are available, and toggles discovery catalog', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([
      {
        puzzleId: 'puzzle-1',
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        playerColor: 'WHITE',
        targetMove: 'e4',
        openingTitle: 'King Pawn Game',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
    ]);

    render(
      <PracticePuzzlesView
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    // Initial practice mode
    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Browse Puzzles/i })).toBeInTheDocument();
    });

    // Toggle to discovery catalog
    screen.getByRole('button', { name: /Browse Puzzles/i }).click();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Practice Puzzles/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Start Practice/i })).toBeInTheDocument();
      expect(screen.getByText('King Pawn Game')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Practice Puzzle/i })).toBeInTheDocument();
    });
  });

  it('transitions to practice shell when clicking Start Practice and returns to discovery via Browse Puzzles', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([
      {
        puzzleId: 'puzzle-1',
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        playerColor: 'WHITE',
        targetMove: 'e4',
        openingTitle: 'King Pawn Game',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
    ]);

    render(
      <PracticePuzzlesView
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    // Toggle to discovery catalog
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Browse Puzzles/i })).toBeInTheDocument();
    });
    screen.getByRole('button', { name: /Browse Puzzles/i }).click();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Start Practice/i })).toBeInTheDocument();
    });

    // Enter practice
    screen.getByRole('button', { name: /Start Practice/i }).click();

    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toBeInTheDocument();
    });
    // Without originating return context a back button would only reload this route (issue #834).
    expect(screen.queryByRole('button', { name: /Back to/i })).not.toBeInTheDocument();

    // Exit practice back to discovery
    screen.getByRole('button', { name: /Browse Puzzles/i }).click();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Practice Puzzles/i })).toBeInTheDocument();
      expect(screen.getByText('King Pawn Game')).toBeInTheDocument();
    });
  });

  it('transitions to practice shell when clicking Practice Puzzle on a catalog card', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([
      {
        puzzleId: 'puzzle-1',
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        playerColor: 'WHITE',
        targetMove: 'e4',
        openingTitle: 'Sicilian Defense',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
    ]);

    render(
      <PracticePuzzlesView
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    // Toggle to discovery catalog
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Browse Puzzles/i })).toBeInTheDocument();
    });
    screen.getByRole('button', { name: /Browse Puzzles/i }).click();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Practice Puzzle/i })).toBeInTheDocument();
    });

    screen.getByRole('button', { name: /Practice Puzzle/i }).click();

    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Back to/i })).not.toBeInTheDocument();
  });

  it('bypasses discovery catalog and mounts practice shell directly when selectPracticeFromLibrary is called', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();

    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });

    actionsRef.current!.selectPracticeFromLibrary({
      puzzleId: 'lib-puzzle-1',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      playerColor: 'BLACK',
      targetMove: 'c5',
      openingTitle: 'Sicilian Defense',
      acceptableMoves: [],
      movesPlayed: [],
      priority: 1,
      timesReached: 2,
      mistakeCount: 1,
      mistakeRate: 0.5,
      evalCp: 35,
    });

    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: /Practice Puzzles/i })).not.toBeInTheDocument();
    });
  });

  it('populates activePuzzle with source long-decision and longDecisionContext when exploring long decision', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();

    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });

    const testOccurrence: api.LongDecisionOccurrence = {
      id: 'occ-123',
      positionId: 'pos-123',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      playerColor: 'BLACK',
      plyNumber: 2,
      movePlayed: 'e5',
      decisionTimeMs: 45_000,
      timeControl: 'RAPID',
      platformGameId: 'game-123',
      playedAt: '2026-03-01T12:00:00Z',
      opponentUsername: 'opponent',
      chessComUrl: 'https://www.chess.com/game/live/123?move=2',
      severity: 'SIGNIFICANT',
    };

    let success = false;
    await waitFor(() => {
      success = actionsRef.current!.exploreLongDecision(testOccurrence);
    });

    expect(success).toBe(true);
    // Decision Timing metadata should be rendered
    // exploreLongDecision returns before React commits the board; wait for it instead of racing the commit.
    expect(await screen.findByText('Decision Timing')).toBeInTheDocument();
    expect(screen.getByText('RAPID')).toBeInTheDocument();
    // Pre-attempt secrecy: original move must strictly NOT be disclosed
    expect(screen.queryByText('e5')).not.toBeInTheDocument();
    expect(screen.getByText(/Find Black's best move\. Can you improve upon your game decision/i)).toBeInTheDocument();
    expect(screen.queryByText(/Target Opening Weakness/i)).not.toBeInTheDocument();
    // Statistics badges must NOT be rendered
    expect(screen.queryByText(/Mistake Rate/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Times Reached/i)).not.toBeInTheDocument();
  });

  it('restores captured originating tab when exiting exploration', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    const onReturnToTab = vi.fn();

    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
        onReturnToTab={onReturnToTab}
      />
    );

    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });

    // Explore position opened from 'import' tab
    actionsRef.current!.explorePosition(
      {
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
        sanHistory: [],
      },
      false,
      'import'
    );

    const exitBtn = await screen.findByRole('button', { name: /Exit/i });
    expect(exitBtn).toBeInTheDocument();
    exitBtn.click();

    expect(onReturnToTab).toHaveBeenCalledWith('import');
  });

  it('executes legal move on Decision Timing position, captures running practice stopwatch, and renders dual duration comparison', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    const onReturnToTab = vi.fn();

    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
        onReturnToTab={onReturnToTab}
      />
    );

    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });

    const testOccurrence: api.LongDecisionOccurrence = {
      id: 'occ-123',
      positionId: 'pos-123',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      playerColor: 'BLACK',
      plyNumber: 2,
      movePlayed: 'e5',
      decisionTimeMs: 45_000,
      timeControl: 'RAPID',
      platformGameId: 'game-123',
      playedAt: '2026-03-01T12:00:00Z',
      opponentUsername: 'opponent',
      chessComUrl: 'https://www.chess.com/game/live/123?move=2',
      severity: 'SIGNIFICANT',
    };

    await waitFor(() => {
      expect(actionsRef.current!.exploreLongDecision(testOccurrence)).toBe(true);
    });

    // 1. Verify expected position is loaded on the board
    // exploreLongDecision returns before React commits the board; wait for it instead of racing the commit.
    const board = await screen.findByTestId('mock-chessboard');
    expect(board).toHaveAttribute('data-position', testOccurrence.fen);

    // 2. Verify running practice stopwatch is visibly rendered before the first move
    expect(await screen.findByText(/0:0[0-9]/)).toBeInTheDocument();

    // 3. Verify pre-attempt secrecy: original move 'e5' and original duration '45s' are concealed
    expect(screen.queryByText('Played:')).not.toBeInTheDocument();
    expect(screen.queryByText('(0:45)')).not.toBeInTheDocument();

    // 4. Mock evaluation response
    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: testOccurrence.fen,
      move: 'c5',
      bestMove: 'c5',
      bestEvalCp: 20,
      evalCp: 20,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });

    // 5. Submit move 'c5' through the rendered chessboard interaction mechanism
    const playBtn = screen.getByTestId('play-c5-drop');
    playBtn.click();

    // 6. Verify evaluation receives the correct pre-move FEN and submitted move SAN
    await waitFor(() => {
      expect(api.evaluateMove).toHaveBeenCalledWith(testOccurrence.fen, 'c5');
    });

    // 7. Verify post-evaluation feedback and dual duration comparison are rendered
    expect(await screen.findByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    expect(screen.getByText('Decision Improved 🚀')).toBeInTheDocument();
    expect(screen.getByText('Played:')).toBeInTheDocument();
    expect(screen.getByText('e5')).toBeInTheDocument();
    expect(screen.getByText('(0:45)')).toBeInTheDocument();
    expect(screen.getByText(/Solved in [0-9.]+s vs\. original game thinking time of 0:45\./)).toBeInTheDocument();

    // 8. Verify return context remains intact and can exit back to long-decisions
    const exitBtn = screen.getAllByRole('button', { name: /Exit/i })[0];
    exitBtn.click();
    expect(onReturnToTab).toHaveBeenCalledWith('long-decisions');
  });

  it('preserves captured duration across evaluation failure and subsequent retry', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();

    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });

    const testOccurrence: api.LongDecisionOccurrence = {
      id: 'occ-123',
      positionId: 'pos-123',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      playerColor: 'BLACK',
      plyNumber: 2,
      movePlayed: 'e5',
      decisionTimeMs: 45_000,
      timeControl: 'RAPID',
      platformGameId: 'game-123',
      playedAt: '2026-03-01T12:00:00Z',
      opponentUsername: 'opponent',
      severity: 'SIGNIFICANT',
    };

    await waitFor(() => {
      expect(actionsRef.current!.exploreLongDecision(testOccurrence)).toBe(true);
    });

    // Initial evaluation returns null (failure)
    vi.mocked(api.evaluateMove).mockResolvedValueOnce(null);

    // Wait for running stopwatch before submitting move
    expect(await screen.findByText(/0:0[0-9]/)).toBeInTheDocument();

    // Submit move
    const playBtn = screen.getByTestId('play-c5-drop');
    playBtn.click();

    // Assert evaluation error state is rendered with retry button
    expect(await screen.findByText('Move Evaluation Failed')).toBeInTheDocument();
    const retryBtn = screen.getByRole('button', { name: /Retry evaluation/i });
    expect(retryBtn).toBeInTheDocument();

    // On retry, evaluation succeeds
    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: testOccurrence.fen,
      move: 'c5',
      bestMove: 'c5',
      bestEvalCp: 20,
      evalCp: 20,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });

    retryBtn.click();

    // Assert evaluation resolved successfully and preserved original captured duration in comparison
    expect(await screen.findByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    expect(screen.getByText(/Solved in [0-9.]+s vs\. original game thinking time of 0:45\./)).toBeInTheDocument();
  });

  it('resets board position and clears move history when navigating between puzzles sharing identical initialFen in weakness playlist', async () => {
    const SAME_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const POST_D4_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 3';

    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([
      {
        puzzleId: 'puzzle-1',
        fen: SAME_FEN,
        playerColor: 'WHITE',
        targetMove: 'd4',
        openingTitle: 'Ruy Lopez / Italian Game',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
      {
        puzzleId: 'puzzle-weakness-1',
        fen: SAME_FEN,
        playerColor: 'WHITE',
        targetMove: 'd4',
        openingTitle: 'Weakness Drill / Scotch Game',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 2,
        timesReached: 2,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 40,
      },
    ]);

    render(
      <PracticePuzzlesView
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    // Wait for puzzle-1 to load
    await waitFor(() => {
      expect(screen.getByText('Puzzle 1 of 2')).toBeInTheDocument();
      expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', SAME_FEN);
    });

    // Solve or make move d4 on puzzle-1
    screen.getByTestId('play-d4-drop').click();

    // Verify move is applied on board (solved, so the board is locked: issue 841)
    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', POST_D4_FEN);
    });

    // Click Next Puzzle to navigate to puzzle-weakness-1 (which has identical SAME_FEN)
    const nextBtn = screen.getAllByRole('button', { name: /Next Puzzle/i })[0];
    nextBtn.click();

    // Verify board resets to initial SAME_FEN, history index is 0, and Previous Move is disabled
    await waitFor(() => {
      expect(screen.getByText('Puzzle 2 of 2')).toBeInTheDocument();
      expect(screen.getByText('Weakness Drill / Scotch Game')).toBeInTheDocument();
      expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', SAME_FEN);
      expect(screen.getByTitle(/Previous Move/i)).toBeDisabled();
    });
  });

  it('pauses CountdownTimer during engine evaluation and halts completely upon puzzle completion', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();

    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([
      {
        puzzleId: 'puzzle-countdown-1',
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        playerColor: 'BLACK',
        targetMove: '',
        openingTitle: 'Sicilian Defense',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
    ]);

    const { unmount } = render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await vi.waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toBeInTheDocument();
    });

    // Open puzzle settings and activate Countdown mode
    fireEvent.click(screen.getByRole('button', { name: /puzzle settings/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));

    // Allow initial timer initialization
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // Initial countdown elapsed should display 0:00
    expect(screen.getByText('0:00')).toBeInTheDocument();

    // Let 2 seconds pass
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText('0:02')).toBeInTheDocument();

    // Simulate pending engine evaluation
    let resolveEvaluation!: (res: api.MoveEvaluationResponse) => void;
    vi.mocked(api.evaluateMove).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveEvaluation = resolve;
      })
    );

    // Play a move that triggers evaluation
    act(() => {
      screen.getByTestId('play-c5-drop').click();
    });

    // Advance 3 seconds while evaluation is pending
    act(() => {
      vi.advanceTimersByTime(3000);
    });

    // Countdown MUST be paused during engine evaluation - elapsed time remains 0:02
    expect(screen.getByText('0:02')).toBeInTheDocument();

    // Resolve evaluation with correct move
    act(() => {
      resolveEvaluation({
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        move: 'c5',
        bestMove: 'c5',
        bestEvalCp: 20,
        evalCp: 20,
        evalLoss: 0,
        maxEvalLoss: 0.5,
        threshold: 0.5,
        acceptable: true,
      });
    });

    // Wait for solved status
    await vi.waitFor(() => {
      expect(screen.getByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    });

    // Advance 10 seconds after puzzle completion
    act(() => {
      vi.advanceTimersByTime(10000);
    });

    // Countdown MUST stay completely halted and not continue incrementing or expire
    expect(screen.getByText('0:02')).toBeInTheDocument();
    expect(screen.queryByText(/Time Expired/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Time's up/i)).not.toBeInTheDocument();

    unmount();
    vi.useRealTimers();
  });

  it('allows retries on incorrect Decision Timing moves, keeps stopwatch running, and records successful elapsed time', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();

    const { unmount } = render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });

    const testOccurrence: api.LongDecisionOccurrence = {
      id: 'occ-retry-1',
      positionId: 'pos-retry-1',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      playerColor: 'BLACK',
      plyNumber: 2,
      movePlayed: 'e5',
      decisionTimeMs: 45_000,
      timeControl: 'RAPID',
      platformGameId: 'game-123',
      playedAt: '2026-03-01T12:00:00Z',
      opponentUsername: 'opponent',
      chessComUrl: 'https://www.chess.com/game/live/123?move=2',
      severity: 'SIGNIFICANT',
    };

    await waitFor(() => {
      expect(actionsRef.current!.exploreLongDecision(testOccurrence)).toBe(true);
    });

    // exploreLongDecision returns before React commits the board; wait for it instead of racing the commit.
    const board = await screen.findByTestId('mock-chessboard');
    expect(board).toHaveAttribute('data-position', testOccurrence.fen);

    // Initial running stopwatch
    expect(await screen.findByText(/0:0[0-9]/)).toBeInTheDocument();

    // First attempt is incorrect (e5 instead of c5)
    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: testOccurrence.fen,
      move: 'e5',
      bestMove: 'c5',
      bestEvalCp: 20,
      evalCp: -100,
      evalLoss: 1.2,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: false,
    });

    act(() => {
      screen.getByTestId('play-e5-drop').click();
    });

    expect(await screen.findByText('Not the Recommended Move')).toBeInTheDocument();

    // Board rolled back to initial position for retry
    expect(board).toHaveAttribute('data-position', testOccurrence.fen);

    // Wait 250ms for timer to advance during retry thought
    await new Promise((r) => setTimeout(r, 250));

    // Second attempt is acceptable (successful retry)
    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: testOccurrence.fen,
      move: 'c5',
      bestMove: 'c5',
      bestEvalCp: 20,
      evalCp: 20,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });

    act(() => {
      screen.getByTestId('play-c5-drop').click();
    });

    expect(await screen.findByText('Puzzle Solved! 🎉')).toBeInTheDocument();

    // The successful attempt must record an elapsed time strictly greater than the initial attempt
    const comparisonText = screen.getByText(/Solved in [0-9.]+s vs\. original game thinking time of 0:45\./).textContent;
    expect(comparisonText).toBeDefined();
    const secondsMatch = comparisonText?.match(/Solved in ([0-9.]+)s/);
    expect(secondsMatch).not.toBeNull();
    const elapsedSeconds = parseFloat(secondsMatch![1]);
    expect(elapsedSeconds).toBeGreaterThanOrEqual(0.2);

    unmount();
  });

  it('resets stopwatch to 0:00 when advancing between two consecutive distinct puzzles sharing identical FEN and playerColor with different identities', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();

    const IDENTICAL_FEN = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2';

    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([
      {
        puzzleId: 'puzzle-identity-alpha',
        fen: IDENTICAL_FEN,
        playerColor: 'WHITE',
        targetMove: 'd4',
        openingTitle: 'Identical FEN Puzzle Alpha',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
      {
        puzzleId: 'puzzle-identity-beta',
        fen: IDENTICAL_FEN,
        playerColor: 'WHITE',
        targetMove: 'd4',
        openingTitle: 'Identical FEN Puzzle Beta',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 2,
        timesReached: 2,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 40,
      },
    ]);

    const { unmount } = render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await vi.waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toBeInTheDocument();
    });

    // Open puzzle settings and activate Stopwatch mode
    fireEvent.click(screen.getByRole('button', { name: /puzzle settings/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Stopwatch' }));

    // Initialize timer
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // Initially stopwatch displays 0:00
    expect(screen.getByText('0:00')).toBeInTheDocument();

    // Advance 3 seconds while solving Puzzle Alpha
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText('0:03')).toBeInTheDocument();

    // Play target move 'd4' to complete Puzzle Alpha
    act(() => {
      screen.getByTestId('play-d4-drop').click();
    });

    await vi.waitFor(() => {
      expect(screen.getByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    });

    // Advance 5 seconds after solving Puzzle Alpha - stopwatch MUST remain frozen at 0:03 on the same puzzle
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('0:03')).toBeInTheDocument();

    // Advance to Puzzle Beta using Next Puzzle button
    const nextBtn = screen.getAllByRole('button', { name: /Next Puzzle/i })[0];
    act(() => {
      nextBtn.click();
    });

    await vi.waitFor(() => {
      expect(screen.getByText('Puzzle 2 of 2')).toBeInTheDocument();
      expect(screen.getByText('Identical FEN Puzzle Beta')).toBeInTheDocument();
    });

    // Allow timer initialization for Puzzle Beta
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // CRITICAL ADVERSARIAL ASSERTION:
    // Advancing to the distinct second puzzle sharing identical FEN MUST reset the stopwatch to 0:00
    // and must NOT retain or resume the 0:03 elapsed time from Puzzle Alpha!
    expect(screen.getByText('0:00')).toBeInTheDocument();
    expect(screen.queryByText('0:03')).not.toBeInTheDocument();

    // Advance 2 seconds on Puzzle Beta
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText('0:02')).toBeInTheDocument();

    unmount();
    vi.useRealTimers();
  });

  it('submits timer attempt to API on puzzle completion without leaving uncontrolled network requests', async () => {
    expect(vi.isMockFunction(api.submitTrainingAttempt)).toBe(true);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();

    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([
      {
        puzzleId: 'puzzle-isolation-check',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
        playerColor: 'WHITE',
        targetMove: 'd4',
        openingTitle: 'Isolation Check Puzzle',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
    ]);

    const { unmount } = render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

    await vi.waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toBeInTheDocument();
    });

    // Open puzzle settings and activate Stopwatch mode
    fireEvent.click(screen.getByRole('button', { name: /puzzle settings/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Stopwatch' }));

    // Initialize timer
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(screen.getByText('0:00')).toBeInTheDocument();

    // Advance 1 second
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('0:01')).toBeInTheDocument();

    // Play target move 'd4' to complete the puzzle
    act(() => {
      screen.getByTestId('play-d4-drop').click();
    });

    await vi.waitFor(() => {
      expect(screen.getByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    });

    // Verify submitTrainingAttempt was invoked via the mock rather than live network
    expect(api.submitTrainingAttempt).toHaveBeenCalledTimes(1);
    expect(api.submitTrainingAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        puzzleId: 'puzzle-isolation-check',
        mode: 'STOPWATCH',
        outcome: 'SUBMITTED',
        accountId: 'acc-1',
      })
    );

    unmount();
    vi.useRealTimers();
  });
});

describe('PracticePuzzlesView solved-puzzle board lock (issue 841)', () => {
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const POST_D4_FEN = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';

  beforeEach(() => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([
      {
        puzzleId: 'puzzle-lock-1',
        fen: START_FEN,
        playerColor: 'WHITE',
        targetMove: 'd4',
        openingTitle: 'Scotch Game',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
    ]);
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue({
      fen: POST_D4_FEN,
      requestedMode: 'ENGINE',
      effectiveProvider: 'ENGINE',
      candidates: [],
    });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.resetAllMocks();
  });

  const renderView = () =>
    render(
      <PracticePuzzlesView
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
      />
    );

  const solveWithD4 = async () => {
    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', START_FEN);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('play-d4-drop'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'CORRECT');
      expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', POST_D4_FEN);
    });
  };

  it('ignores piece drops on a solved puzzle so the move history stays unchanged', async () => {
    renderView();
    await solveWithD4();

    await act(async () => {
      fireEvent.click(screen.getByTestId('play-c5-drop'));
    });

    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', POST_D4_FEN);
    expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'CORRECT');
    expect(screen.getByTitle(/Next Move/i)).toBeDisabled();
    expect(api.evaluateMove).not.toHaveBeenCalled();
  });

  it('returns a precomputed puzzle to its decision position with Try again after a wrong move', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([
      {
        puzzleId: 'puzzle-retry-1',
        fen: START_FEN,
        playerColor: 'WHITE',
        targetMove: 'e4',
        openingTitle: 'King Pawn Game',
        acceptableMoves: [],
        movesPlayed: [],
        priority: 1,
        timesReached: 1,
        mistakeCount: 1,
        mistakeRate: 1,
        evalCp: 35,
      },
    ]);
    renderView();
    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', START_FEN);
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('play-d4-drop'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'INCORRECT');
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('retry-puzzle-button'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', START_FEN);
      expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'IDLE');
    });
    expect(screen.getByTitle(/Previous Move/i)).toBeDisabled();
  });

  it('keeps a solved board locked when Undo, the left arrow key or Reset is used', async () => {
    renderView();
    await solveWithD4();

    expect(screen.getByTitle(/Previous Move/i)).toBeDisabled();
    expect(screen.getByTitle(/Reset Position/i)).toBeDisabled();

    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
    });

    expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'CORRECT');
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', POST_D4_FEN);
    await act(async () => {
      fireEvent.click(screen.getByTestId('play-c5-drop'));
    });
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', POST_D4_FEN);
  });

  it('locks the board again after leaving Line Exploration on a solved puzzle', async () => {
    renderView();
    await solveWithD4();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Continue Exploration →/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByTitle(/Exit Exploration/i));
    });
    await waitFor(() => {
      expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'CORRECT');
    });
    const positionAfterExit = screen.getByTestId('mock-chessboard').getAttribute('data-position');

    await act(async () => {
      fireEvent.click(screen.getByTestId('play-d4-drop'));
    });

    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', positionAfterExit ?? '');
    expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'CORRECT');
  });

  it('makes the solved board playable again after entering Line Exploration', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: POST_D4_FEN,
      move: 'c5',
      bestMove: 'c5',
      bestEvalCp: 30,
      evalCp: 30,
      evalLoss: 0,
      maxEvalLoss: 0.5,
      threshold: 0.5,
      acceptable: true,
    });
    renderView();
    await solveWithD4();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Continue Exploration →/i }));
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('play-c5-drop'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('mock-chessboard')).not.toHaveAttribute('data-position', POST_D4_FEN);
    });
    expect(api.evaluateMove).toHaveBeenCalledWith(POST_D4_FEN, 'c5');
  });

  it('offers Try again and a named return action on a Decision Timing position', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
        hasLongDecisionReturnContext={true}
      />
    );
    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });
    const occurrenceFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    await waitFor(() => {
      expect(
        actionsRef.current?.exploreLongDecision({
          id: 'occ-841',
          positionId: 'pos-841',
          fen: occurrenceFen,
          playerColor: 'BLACK',
          plyNumber: 2,
          movePlayed: 'e5',
          decisionTimeMs: 45_000,
          timeControl: 'RAPID',
          platformGameId: 'game-841',
          playedAt: '2026-03-01T12:00:00Z',
          opponentUsername: 'opponent',
          chessComUrl: 'https://www.chess.com/game/live/841?move=2',
          severity: 'SIGNIFICANT',
        })
      ).toBe(true);
    });

    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: occurrenceFen,
      move: 'e5',
      bestMove: 'c5',
      bestEvalCp: 20,
      evalCp: -100,
      evalLoss: 1.2,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: false,
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('play-e5-drop'));
    });
    expect(await screen.findByText(/It loses 1\.20 pawns/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('retry-puzzle-button'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'IDLE');
    });
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', occurrenceFen);

    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: occurrenceFen,
      move: 'c5',
      bestMove: 'c5',
      bestEvalCp: 20,
      evalCp: 20,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('play-c5-drop'));
    });
    expect(await screen.findByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Return to Decision Timing' })).toBeInTheDocument();
  });
});

describe('PracticePuzzlesView solved-board lock on single-position sources (issue 841)', () => {
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const POST_D4_FEN = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';

  const acceptableD4 = {
    fen: START_FEN,
    move: 'd4',
    bestMove: 'd4',
    bestEvalCp: 30,
    evalCp: 30,
    evalLoss: 0,
    maxEvalLoss: 0.8,
    threshold: 0.8,
    acceptable: true,
  };

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.resetAllMocks();
  });

  const renderWithActions = async (props: Partial<React.ComponentProps<typeof PracticePuzzlesView>> = {}) => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="test_user"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen={true}
        onNavigateTab={vi.fn()}
        {...props}
      />
    );
    await waitFor(() => {
      expect(actionsRef.current).not.toBeNull();
    });
    return actionsRef;
  };

  const solveAndTryAnotherMove = async () => {
    vi.mocked(api.evaluateMove).mockResolvedValueOnce(acceptableD4);
    await act(async () => {
      fireEvent.click(screen.getByTestId('play-d4-drop'));
    });
    expect(await screen.findByTestId('puzzle-locked-notice')).toBeInTheDocument();
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', POST_D4_FEN);

    await act(async () => {
      fireEvent.click(screen.getByTestId('play-c5-drop'));
    });
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-position', POST_D4_FEN);
    expect(api.evaluateMove).toHaveBeenCalledTimes(1);
  };

  it('locks a solved supplied position and names the Import Games tab it came from', async () => {
    const actionsRef = await renderWithActions();
    await act(async () => {
      expect(actionsRef.current?.explorePosition({ fen: START_FEN, sanHistory: [] }, false, 'import')).toBe(true);
    });

    await solveAndTryAnotherMove();

    expect(screen.getByRole('button', { name: 'Return to Import Games' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Import Games' })).toBeInTheDocument();
    expect(screen.queryByText(/Decision Timing/)).not.toBeInTheDocument();
  });

  it('locks a solved similar position', async () => {
    const actionsRef = await renderWithActions();
    await act(async () => {
      expect(actionsRef.current?.exploreSimilarPositions({ fen: START_FEN, sanHistory: [] })).toBe(true);
    });

    await solveAndTryAnotherMove();

    expect(screen.getByRole('button', { name: 'Return to Similar Positions' })).toBeInTheDocument();
  });

  it('locks a solved Decision Timing position', async () => {
    const actionsRef = await renderWithActions({ hasLongDecisionReturnContext: true });
    await act(async () => {
      expect(actionsRef.current?.exploreLongDecision(START_FEN)).toBe(true);
    });

    await solveAndTryAnotherMove();

    expect(screen.getByRole('button', { name: 'Return to Decision Timing' })).toBeInTheDocument();
  });

  it('locks a solved Game Analysis position', async () => {
    const actionsRef = await renderWithActions({ hasGameAnalysisReturnContext: true });
    await act(async () => {
      expect(actionsRef.current?.explorePosition({ fen: START_FEN, sanHistory: [] }, false, 'game-analysis')).toBe(true);
    });

    await solveAndTryAnotherMove();

    expect(screen.getByRole('button', { name: 'Return to Game Analysis' })).toBeInTheDocument();
  });
});

