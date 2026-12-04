import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Home from '../app/page';
import * as api from '../services/api';
import { activeTabStore } from '../utils/browserStores';

vi.mock('react-chessboard', () => ({
  Chessboard: ({
    options,
  }: {
    options: {
      position: string;
      onPieceDrop?: (args: { sourceSquare: string; targetSquare: string }) => boolean;
    };
  }) => (
    <div data-testid="mock-board" data-position={options.position}>
      <button
        data-testid="play-d4-drop"
        onClick={() => options.onPieceDrop?.({ sourceSquare: 'd2', targetSquare: 'd4' })}
      >
        Play d4
      </button>
      {options.position}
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
    fetchSimilarPositions: vi.fn(),
    fetchRecurringWeaknesses: vi.fn().mockResolvedValue([]),
    fetchWeaknesses: vi.fn().mockResolvedValue([]),
    fetchPuzzleContinuation: vi.fn(),
    evaluateMove: vi.fn(),
  };
});

const mockAccount: api.AccountSummary = {
  id: '550e8400-e29b-41d4-a716-446655440010',
  platform: 'CHESS_COM',
  username: 'carlsen',
};

const validFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
const similarFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 3';

const mockSimilarResponse: api.SimilarPositionsResponse = {
  queryFen: validFen,
  candidatesEvaluated: 150,
  shortlistedCandidatesCount: 100,
  engineCompletedCount: 98,
  dynamicSimilarityApplied: true,
  fallbackReason: null,
  queryStatus: 'COMPLETED',
  queryAchievedDepth: 8,
  queryPrincipalVariations: [{ rank: 1, moves: ['Nf3'], achievedDepth: 8 }],
  results: [
    {
      rank: 1,
      score: 19.5,
      staticScore: 15.0,
      dynamicScore: 19.5,
      positionId: 'pos-abc-1',
      fen: similarFen,
      canonicalFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq -',
      searchStatus: 'COMPLETED',
      achievedDepth: 8,
      principalVariations: [{ rank: 1, moves: ['Nc3'], achievedDepth: 8 }],
      occurrences: [
        {
          id: 'occ-abc-1',
          platformGameId: 'https://www.chess.com/game/live/999888',
          playedMove: 'Nc3',
          plyNumber: 5,
          playerColor: 'WHITE',
          playedAt: '2026-03-01T12:00:00Z',
          opponentUsername: 'nakamura',
          timeControl: '180',
          gameResult: 'win',
          chessComUrl: 'https://www.chess.com/game/live/999888?move=5',
        },
      ],
    },
  ],
};

/** Presses the one way back and waits for the browser to arrive. */
async function goBack() {
  const arrived = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Back to / }));
    await arrived;
  });
}

describe('SimilarPositions navigation and exploration bridge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.location.hash = '';
    activeTabStore.set('puzzles');
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({
      status: 'authenticated',
      userId: 'user-1',
    });
    vi.mocked(api.fetchAccounts).mockResolvedValue([mockAccount]);
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.fetchSimilarPositions).mockResolvedValue(mockSimilarResponse);
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);
    vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
  });

  it('switches to Similar Positions tab and displays search view', async () => {
    render(<Home />);

    const toolsBtn = await screen.findByRole('button', { name: /Explore \/ Tools/i });
    fireEvent.click(toolsBtn);
    const similarTabBtn = await screen.findByRole('menuitem', { name: /Similar Positions/i });
    fireEvent.click(similarTabBtn);

    expect(await screen.findByRole('heading', { name: /Find similar positions/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/FEN Position/i)).toBeInTheDocument();
  });

  it('explores position from SimilarPositionsView and restores state upon Exit Exploration', async () => {
    render(<Home />);

    // 1. Navigate to Similar Positions tab
    const toolsBtn = await screen.findByRole('button', { name: /Explore \/ Tools/i });
    fireEvent.click(toolsBtn);
    const similarTabBtn = await screen.findByRole('menuitem', { name: /Similar Positions/i });
    fireEvent.click(similarTabBtn);

    // 2. Perform search
    const fenInput = screen.getByLabelText(/FEN Position/i);
    fireEvent.change(fenInput, { target: { value: validFen } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    const exploreBtn = await screen.findByRole('button', { name: 'Practice' });
    expect(exploreBtn).toBeInTheDocument();
    expect(screen.getAllByText('Similar position')[0]).toBeInTheDocument();

    // 3. Click "Practice"
    fireEvent.click(exploreBtn);

    // 4. Verify opening in the shared puzzle shell in unified puzzle-solving state
    expect(activeTabStore.getSnapshot()).toBe('puzzles');
    expect(screen.getByRole('button', { name: 'Practice Puzzles' })).toBeInTheDocument();
    expect(screen.getByText(/Find (White|Black)'s best move/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue Exploration/i })).not.toBeInTheDocument();


    // 5. Exit Exploration and verify restoration of Similar Positions view
    await goBack();

    await waitFor(() => {
      expect(activeTabStore.getSnapshot()).toBe('similar-positions');
    });

    expect(await screen.findByRole('heading', { name: /Find similar positions/i })).toBeInTheDocument();
    expect(screen.getAllByText('Similar position')[0]).toBeInTheDocument();
    expect(screen.queryByText(/Rank #/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Score:/i)).not.toBeInTheDocument();
    // Verify no redundant API re-fetch was triggered upon returning
    expect(api.fetchSimilarPositions).toHaveBeenCalledTimes(1);
  });

  it('executes a legal move through rendered board mechanism on explored Similar Position and receives evaluation feedback', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValueOnce({
      fen: similarFen,
      move: 'd4',
      bestMove: 'd4',
      bestEvalCp: 25,
      evalCp: 25,
      evalLoss: 0,
      maxEvalLoss: 0.8,
      threshold: 0.8,
      acceptable: true,
    });

    render(<Home />);

    // 1. Navigate to Similar Positions tab and search
    const toolsBtn = await screen.findByRole('button', { name: /Explore \/ Tools/i });
    fireEvent.click(toolsBtn);
    const similarTabBtn = await screen.findByRole('menuitem', { name: /Similar Positions/i });
    fireEvent.click(similarTabBtn);

    const fenInput = screen.getByLabelText(/FEN Position/i);
    fireEvent.change(fenInput, { target: { value: validFen } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    const exploreBtn = await screen.findByRole('button', { name: 'Practice' });
    fireEvent.click(exploreBtn);

    // 2. Verify exact matched position is loaded on the active visible board
    const visibleBoard = screen
      .getAllByTestId('mock-board')
      .find((element) => !element.closest('[hidden]'));
    expect(visibleBoard).toBeDefined();
    expect(visibleBoard).toHaveAttribute('data-position', similarFen);

    // 3. Make a legal move (d2-d4 -> SAN d4) through the rendered board interaction mechanism
    const playBtn = screen
      .getAllByTestId('play-d4-drop')
      .find((element) => !element.closest('[hidden]'));
    expect(playBtn).toBeDefined();
    fireEvent.click(playBtn!);

    // 4. Verify evaluation was invoked with the exact pre-move position and submitted SAN
    await waitFor(() => {
      expect(api.evaluateMove).toHaveBeenCalledWith(similarFen, 'd4');
    });

    // 5. Verify post-evaluation feedback
    expect(await screen.findByText('Puzzle Solved! 🎉')).toBeInTheDocument();

    // 6. Verify return navigation preserves Similar Positions context
    await goBack();

    await waitFor(() => {
      expect(activeTabStore.getSnapshot()).toBe('similar-positions');
    });
    expect(await screen.findByRole('heading', { name: /Find similar positions/i })).toBeInTheDocument();
  });
});
