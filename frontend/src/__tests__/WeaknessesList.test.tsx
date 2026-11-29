import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WeaknessesList, adaptWeaknessToPuzzle, formatLastSeen } from '../components/WeaknessesList';
import * as api from '../services/api';
import { WeaknessResponse } from '../services/api';

// Mock react-chessboard to prevent canvas / window rendering issues in jsdom environment
vi.mock('react-chessboard', () => ({
  Chessboard: (props: { options?: Record<string, unknown> }) => (
    <div data-testid="mock-chessboard" data-options={JSON.stringify(props?.options || {})}>
      Mock Chessboard
    </div>
  ),
}));

class MockIntersectionObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}
Object.defineProperty(window, 'IntersectionObserver', { writable: true, configurable: true, value: MockIntersectionObserver });
Object.defineProperty(global, 'IntersectionObserver', { writable: true, configurable: true, value: MockIntersectionObserver });

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchWeaknesses: vi.fn(),
    fetchRecurringWeaknesses: vi.fn().mockResolvedValue([]),
    getClusterPositions: vi.fn().mockResolvedValue({
      page: 0,
      size: 10,
      totalElements: 0,
      totalPages: 0,
      hasNext: false,
      positions: [],
    }),
  };
});

const mockWeaknessItem: WeaknessResponse = {
  positionId: 'w-pos-123',
  playerColor: 'BLACK',
  fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  timesReached: 15,
  mistakeCount: 5,
  mistakeRate: 33.3,
  averageLoss: 1.25,
  priority: 4.2,
  bestMove: 'Nc6',
  acceptableMoves: [{ move: 'Nf6', evalLoss: 0.1 }],
  movesPlayed: [
    { move: 'Bc5', timesPlayed: 4, averageLoss: 1.3 },
    { move: 'f5', timesPlayed: 1, averageLoss: 1.05 },
  ],
  gameUrls: [
    'https://www.chess.com/game/live/10001',
    'https://www.chess.com/game/live/10002',
  ],
  evalCp: 35,
  phaseStats: {
    MIDDLEGAME: {
      timesReached: 10,
      mistakeCount: 3,
      mistakeRate: 0.3,
      averageLoss: 1.0,
    },
  },
  practicalEvidence: {
    scope: 'POSITION',
    decisionSan: null,
    candidateGames: 4,
    eligibleGames: 4,
    ineligibleGames: 0,
    excludedGames: 0,
    wins: 2,
    draws: 1,
    losses: 1,
    sideCorroborationConflictGames: 0,
    scoreRate: 0.625,
    comparatorMethod: 'NONE',
    comparatorScoreRate: null,
    confidenceMethod: 'DISABLED',
    confidenceLowerBound: null,
    confidenceUpperBound: null,
    confidenceState: 'INSUFFICIENT',
    practicalAssessment: 'MIXED',
    sampleFloor: 10,
    meaningfulDifference: null,
    observationWindowDays: null,
    cohort: 'STANDARD_ALL_IMPORTED_TIME_CONTROLS',
    policyVersion: 'v1',
    configurationState: 'ENABLED',
    rankingApplied: false,
  },
};

describe('Weaknesses Tab MVP', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.fetchWeaknesses).mockResolvedValue([mockWeaknessItem]);
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Weakness Library Redesign & View Modes', () => {
    it('supports switching between Grid and List views with loaded position count display', async () => {
      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByText(/33.3% \(5x\)/i)).toBeInTheDocument();
      });

      // Position count indicator
      expect(screen.getByTestId('weakness-count-indicator')).toHaveTextContent('1');

      // Grid view button is active by default
      const btnGrid = screen.getByRole('button', { name: /^Grid$/i });
      const btnList = screen.getByRole('button', { name: /^List$/i });
      expect(btnGrid).toBeInTheDocument();
      expect(btnList).toBeInTheDocument();

      // Switch to List view
      fireEvent.click(btnList);
      expect(screen.getByTestId('weakness-list-container')).toBeInTheDocument();

      // Switch back to Grid view
      fireEvent.click(btnGrid);
      expect(screen.getByTestId('weakness-grid-container')).toBeInTheDocument();
    });

    it('renders dense list row with opening ECO link and metrics and suppresses bestMove', async () => {
      const weaknessWithEco: WeaknessResponse = {
        ...mockWeaknessItem,
        bestMove: 'Nc6',
        openingContext: {
          eco: 'B12',
          ecoUrl: 'https://www.chess.com/openings/Caro-Kann-Defense',
        },
      };
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([weaknessWithEco]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /^List$/i })).toBeInTheDocument();
      });

      // Switch to list view
      fireEvent.click(screen.getByRole('button', { name: /^List$/i }));

      // List row elements
      expect(screen.getByRole('link', { name: 'ECO B12' })).toHaveAttribute(
        'href',
        'https://www.chess.com/openings/Caro-Kann-Defense'
      );
      expect(screen.getByText(/W \/ D \/ L/i)).toBeInTheDocument();
      expect(screen.getByText(/Score Rate \/ Win Rate/i)).toBeInTheDocument();

      // Suppresses optimal move (Nc6)
      expect(screen.queryByText('Nc6')).not.toBeInTheDocument();
      expect(screen.queryByText(/^Optimal Move/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Best Move|Engine Solution/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Critical Leak/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Queue Rank Score/i)).not.toBeInTheDocument();
    });
  });

  describe('1. API Service Serialization', () => {
    it('serializes fetchWeaknesses params with uppercase platform, playerColor, page, and size', async () => {
      const actualApi = await vi.importActual<typeof import('../services/api')>('../services/api');

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [mockWeaknessItem],
      }));

      const res = await actualApi.fetchWeaknesses('hikaru', 'chess_com', 'both', 0.8, 3, 0, 20);

      expect(global.fetch).toHaveBeenCalledTimes(1);
      const url = vi.mocked(global.fetch).mock.calls[0][0] as string;

      expect(url).toContain('platform=CHESS_COM');
      expect(url).toContain('username=hikaru');
      expect(url).toContain('playerColor=BOTH');
      expect(url).toContain('minEvalLoss=0.8');
      expect(url).toContain('minMistakeCount=3');
      expect(url).toContain('page=0');
      expect(url).toContain('size=20');
      expect(res).toEqual([mockWeaknessItem]);
    });

    it('uses an accountId selector for authenticated UUID reads', async () => {
      const actualApi = await vi.importActual<typeof import('../services/api')>('../services/api');
      const accountId = '550e8400-e29b-41d4-a716-446655440470';

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [mockWeaknessItem],
      }));

      await actualApi.fetchWeaknesses(accountId, 'chess_com', 'both', 0.8, 3, 0, 20);

      const url = vi.mocked(global.fetch).mock.calls[0][0] as string;
      expect(url).toContain(`accountId=${accountId}`);
      expect(url).not.toContain('username=');
    });
  });

  describe('2. WeaknessResponse to Puzzle Adapter', () => {
    it('correctly adapts WeaknessResponse into Puzzle model with turn derived from FEN and targetMove derived from bestMove', () => {
      const puzzle = adaptWeaknessToPuzzle(mockWeaknessItem);

      expect(puzzle.puzzleId).toBe('w-pos-123');
      expect(puzzle.fen).toBe(mockWeaknessItem.fen);
      expect(puzzle.playerColor).toBe('BLACK'); // derived from 'b' in FEN
      expect(puzzle.targetMove).toBe('Nc6');
      expect(puzzle.timesReached).toBe(15);
      expect(puzzle.mistakeCount).toBe(5);
      expect(puzzle.mistakeRate).toBe(33.3);
      expect(puzzle.gameUrls).toEqual(mockWeaknessItem.gameUrls);
    });

    it('handles white FEN turn correctly', () => {
      const whiteItem: WeaknessResponse = {
        ...mockWeaknessItem,
        fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        bestMove: 'Bb5',
      };
      const puzzle = adaptWeaknessToPuzzle(whiteItem);
      expect(puzzle.playerColor).toBe('WHITE');
      expect(puzzle.targetMove).toBe('Bb5');
    });
  });

  describe('3. WeaknessesList UX States & Interactions', () => {
    it('renders disconnected state when no username is provided', () => {
      render(<WeaknessesList username={undefined} onSelectPractice={vi.fn()} />);

      expect(screen.getByText('No Connected Account')).toBeInTheDocument();
      expect(screen.getByText(/Connect your Chess\.com account in the Import Games tab/i)).toBeInTheDocument();
      expect(api.fetchWeaknesses).not.toHaveBeenCalled();
    });

    it('renders loading spinner while fetching data', async () => {
      let resolveFn: (data: WeaknessResponse[]) => void;
      const pendingPromise = new Promise<WeaknessResponse[]>((resolve) => {
        resolveFn = resolve;
      });
      vi.mocked(api.fetchWeaknesses).mockReturnValue(pendingPromise);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      expect(screen.getByText('Loading Recurring Weaknesses...')).toBeInTheDocument();

      resolveFn!([mockWeaknessItem]);

      await waitFor(() => {
        expect(screen.getByText('33.3% (5x)')).toBeInTheDocument();
      });
    });

    it('renders empty response state when API returns no weaknesses', async () => {
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
      const accountId = '550e8400-e29b-41d4-a716-446655440470';

      render(
        <WeaknessesList
          accountId={accountId}
          username="chess-player-470"
          onSelectPractice={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('No Recurring Weaknesses Found')).toBeInTheDocument();
        expect(screen.getByText(/No positions met your weakness filter criteria/i)).toBeInTheDocument();
        expect(screen.getByText(/chess-player-470/i)).toBeInTheDocument();
      });
      expect(screen.queryByText(accountId)).not.toBeInTheDocument();
      expect(api.fetchWeaknesses).toHaveBeenCalledWith(accountId, 'CHESS_COM', 'BOTH', 0.8, 3, 0, 20);
    });

    it('does not render an account selector as a name when the username is unavailable', async () => {
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
      const accountId = '550e8400-e29b-41d4-a716-446655440470';

      render(
        <WeaknessesList
          accountId={accountId}
          username={undefined}
          isAnalysisActive
          onSelectPractice={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(api.fetchWeaknesses).toHaveBeenCalledWith(accountId, 'CHESS_COM', 'BOTH', 0.8, 3, 0, 20);
        expect(screen.getByText('No Recurring Weaknesses Found')).toBeInTheDocument();
      });
      expect(screen.queryByText(accountId)).not.toBeInTheDocument();
      expect(screen.queryByText(/Stockfish Engine Analysis Active/i)).not.toBeInTheDocument();
    });

    it('renders error state (not the empty state) when API call fails', async () => {
      vi.mocked(api.fetchWeaknesses).mockRejectedValue(new Error('Network error'));

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByText(/We couldn't load your weaknesses/i)).toBeInTheDocument();
      });

      // A failed load must be distinguished from an empty successful result.
      expect(screen.queryByText('No Recurring Weaknesses Found')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
    });

    it('renders real weakness card with evidence metrics without displaying raw priority value', async () => {
      const onWeaknessCountChange = vi.fn();
      render(
        <WeaknessesList
          username="hikaru"
          onSelectPractice={vi.fn()}
          onWeaknessCountChange={onWeaknessCountChange}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Playing as Black')).toBeInTheDocument();
        expect(screen.getByText('33.3% (5x)')).toBeInTheDocument();
        expect(screen.getByText('15')).toBeInTheDocument();
        expect(screen.getByText('-1.25 pawns')).toBeInTheDocument();
        expect(screen.queryByText('4.20')).not.toBeInTheDocument();
        expect(screen.getByText(/Your Decisions in Source Games:/i)).toBeInTheDocument();
        expect(screen.getByText(/Bc5 \(4x, -1\.30 pawns\)/i)).toBeInTheDocument();
        expect(screen.getByText(/Actual-game results at this exact position/i)).toBeInTheDocument();
        expect(screen.getByText(/Wins 2 · Draws 1 · Losses 1/i)).toBeInTheDocument();
        expect(screen.getByText(/62\.5% score rate/i)).toBeInTheDocument();
        expect(screen.getByText(/4 eligible games/i)).toBeInTheDocument();
      });

      await waitFor(() => {
        expect(onWeaknessCountChange).toHaveBeenCalledWith(1);
      });
    });

    it.each(['INSUFFICIENT', 'INCONCLUSIVE'] as const)(
      'shows actual-game outcomes without internal labels for %s confidence',
      async (confidenceState) => {
        vi.mocked(api.fetchWeaknesses).mockResolvedValue([{
          ...mockWeaknessItem,
          practicalEvidence: {
            ...mockWeaknessItem.practicalEvidence!,
            candidateGames: 25,
            eligibleGames: 25,
            wins: 9,
            draws: 1,
            losses: 15,
            scoreRate: 0.38,
            confidenceState,
          },
        }]);

        render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

        const title = await screen.findByText('Actual-game results at this exact position');
        const results = within(title.parentElement!);
        expect(results.getByText('Wins 9 · Draws 1 · Losses 15')).toBeInTheDocument();
        expect(results.getByText('38.0% score rate')).toBeInTheDocument();
        expect(results.getByText('25 eligible games')).toBeInTheDocument();
        expect(results.queryByText(/evidence confidence|insufficient|inconclusive|ranking eligible|practical evidence|training/i)).not.toBeInTheDocument();
      }
    );

    it.each([
      { scoreRate: null, eligibleGames: 0 },
      { scoreRate: null, eligibleGames: 4 },
      { scoreRate: 0.625, eligibleGames: 0 },
    ])('shows neutral unavailable-score wording for $scoreRate score and $eligibleGames eligible games', async ({ scoreRate, eligibleGames }) => {
      const itemWithoutUsableEvidence: WeaknessResponse = {
        ...mockWeaknessItem,
        practicalEvidence: {
          ...mockWeaknessItem.practicalEvidence!,
          wins: 0,
          draws: 0,
          losses: 0,
          eligibleGames,
          scoreRate,
          confidenceState: 'INSUFFICIENT',
        },
      };
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([itemWithoutUsableEvidence]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      const title = await screen.findByText('Actual-game results at this exact position');
      const results = within(title.parentElement!);
      expect(results.getByText(`No score available from actual games (${eligibleGames} eligible games)`)).toBeInTheDocument();
      expect(results.queryByText(/%|score rate/i)).not.toBeInTheDocument();
      expect(results.queryByText(/evidence confidence|insufficient|inconclusive|ranking eligible|practical evidence|training/i)).not.toBeInTheDocument();
    });

    it('omits actual-game results when the payload is absent', async () => {
      const { practicalEvidence, ...itemWithoutEvidence } = mockWeaknessItem;
      expect(practicalEvidence).toBeDefined();
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([itemWithoutEvidence]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      expect(await screen.findByText('33.3% (5x)')).toBeInTheDocument();
      expect(screen.queryByText('Actual-game results at this exact position')).not.toBeInTheDocument();
    });

    it('refetches and resets page 0 when color filter, min mistake count, or minEvalLoss threshold changes', async () => {
      const onMinEvalLossChange = vi.fn();
      const accountId = '550e8400-e29b-41d4-a716-446655440470';
      render(
        <WeaknessesList
          accountId={accountId}
          username="chess-player-470"
          minEvalLoss={0.8}
          onMinEvalLossChange={onMinEvalLossChange}
          onSelectPractice={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(api.fetchWeaknesses).toHaveBeenCalledWith(accountId, 'CHESS_COM', 'BOTH', 0.8, 3, 0, 20);
      });

      vi.clearAllMocks();

      // Change Color Filter to White
      const whiteFilterBtn = screen.getByRole('button', { name: /^WHITE$/i });
      fireEvent.click(whiteFilterBtn);

      await waitFor(() => {
        expect(api.fetchWeaknesses).toHaveBeenCalledWith(accountId, 'CHESS_COM', 'WHITE', 0.8, 3, 0, 20);
      });

      vi.clearAllMocks();

      // Change Mistake Threshold selector
      const thresholdSelect = screen.getByLabelText('Filter by Threshold');
      fireEvent.change(thresholdSelect, { target: { value: '0.5' } });

      expect(onMinEvalLossChange).toHaveBeenCalledWith(0.5);
    });

    it('opens historical games modal when View Games is clicked', async () => {
      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByText(/View Games \(2\)/i)).toBeInTheDocument();
      });

      const viewGamesBtn = screen.getByText(/View Games \(2\)/i);
      fireEvent.click(viewGamesBtn);

      expect(screen.getByText('Source Games')).toBeInTheDocument();
      expect(screen.getByText(/Game #1: https:\/\/www\.chess\.com\/game\/live\/10001/i)).toBeInTheDocument();
      expect(screen.getByText(/Game #2: https:\/\/www\.chess\.com\/game\/live\/10002/i)).toBeInTheDocument();

      // Close modal
      const closeBtn = screen.getByRole('button', { name: /^Close$/i });
      fireEvent.click(closeBtn);

      expect(screen.queryByText('Source Games')).not.toBeInTheDocument();
      expect(screen.queryByText('Historical Games')).not.toBeInTheDocument();
    });

    it('renders engine analysis active indicator when isAnalysisActive is true and hides it when false', async () => {
      const accountId = '550e8400-e29b-41d4-a716-446655440470';
      const { rerender } = render(
        <WeaknessesList
          accountId={accountId}
          username="chess-player-470"
          onSelectPractice={vi.fn()}
          isAnalysisActive={true}
        />
      );

      expect(screen.getByText('chess-player-470').closest('span')).toHaveTextContent(
        'Stockfish Engine Analysis Active: Evaluating positions for chess-player-470.'
      );
      expect(screen.queryByText(accountId)).not.toBeInTheDocument();
      expect(api.fetchWeaknesses).toHaveBeenCalledWith(accountId, 'CHESS_COM', 'BOTH', 0.8, 3, 0, 20);

      rerender(
        <WeaknessesList
          accountId={accountId}
          username="chess-player-470"
          onSelectPractice={vi.fn()}
          isAnalysisActive={false}
        />
      );

      expect(screen.queryByText(/Stockfish Engine Analysis Active/i)).not.toBeInTheDocument();
    });

    it('re-fetches weaknesses automatically when refreshKey is updated', async () => {
      const accountId = '550e8400-e29b-41d4-a716-446655440470';
      const { rerender } = render(
        <WeaknessesList
          accountId={accountId}
          username="chess-player-470"
          onSelectPractice={vi.fn()}
          refreshKey={0}
        />
      );

      await waitFor(() => {
        expect(api.fetchWeaknesses).toHaveBeenCalledTimes(1);
        expect(api.fetchWeaknesses).toHaveBeenLastCalledWith(accountId, 'CHESS_COM', 'BOTH', 0.8, 3, 0, 20);
      });

      rerender(
        <WeaknessesList
          accountId={accountId}
          username="chess-player-470"
          onSelectPractice={vi.fn()}
          refreshKey={1}
        />
      );

      await waitFor(() => {
        expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2);
        expect(api.fetchWeaknesses).toHaveBeenLastCalledWith(accountId, 'CHESS_COM', 'BOTH', 0.8, 3, 0, 20);
      });
    });

    it('invokes onSelectPractice with adapted Puzzle when Practice Position is clicked', async () => {
      const onSelectPractice = vi.fn();
      render(<WeaknessesList username="hikaru" onSelectPractice={onSelectPractice} />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Practice Position/i })).toBeInTheDocument();
      });

      const practiceBtn = screen.getByRole('button', { name: /Practice Position/i });
      fireEvent.click(practiceBtn);

      expect(onSelectPractice).toHaveBeenCalledTimes(1);
      const adaptedPuzzle = onSelectPractice.mock.calls[0][0];

      expect(adaptedPuzzle.puzzleId).toBe('w-pos-123');
      expect(adaptedPuzzle.targetMove).toBe('Nc6');
      expect(adaptedPuzzle.playerColor).toBe('BLACK');
    });

    it('maintains persistent sentinel element in DOM and appends page 1', async () => {
      const accountId = '550e8400-e29b-41d4-a716-446655440470';
      const page0Items: WeaknessResponse[] = Array.from({ length: 20 }, (_, idx) => ({
        ...mockWeaknessItem,
        positionId: `pos-p0-${idx}`,
      }));

      const page1Items: WeaknessResponse[] = Array.from({ length: 5 }, (_, idx) => ({
        ...mockWeaknessItem,
        positionId: `pos-p1-${idx}`,
      }));

      vi.mocked(api.fetchWeaknesses)
        .mockResolvedValueOnce(page0Items)
        .mockResolvedValueOnce(page1Items);

      render(
        <WeaknessesList
          accountId={accountId}
          username="chess-player-470"
          onSelectPractice={vi.fn()}
        />
      );

      // Verify persistent sentinel div is mounted in DOM
      const sentinel = await screen.findByTestId('weaknesses-sentinel');
      expect(sentinel).toBeInTheDocument();

      const loadMoreBtn = await screen.findByRole('button', { name: /Load More Weaknesses/i });
      fireEvent.click(loadMoreBtn);

      await waitFor(() => {
        expect(api.fetchWeaknesses).toHaveBeenCalledWith(accountId, 'CHESS_COM', 'BOTH', 0.8, 3, 1, 20);
      });

      // After loading page 1 (5 items < 20), sentinel remains mounted but loadMore button is no longer shown
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /Load More Weaknesses/i })).not.toBeInTheDocument();
        expect(screen.getByTestId('weaknesses-sentinel')).toBeInTheDocument();
      });
    });
  });

  describe('4. lastSeenAt Display & Formatting', () => {
    it('formats lastSeenAt correctly into relative time and returns null for invalid/null dates', async () => {
      const { formatLastSeen } = await import('../components/WeaknessesList');
      expect(formatLastSeen(null)).toBeNull();
      expect(formatLastSeen(undefined)).toBeNull();
      expect(formatLastSeen('invalid-date')).toBeNull();

      const nowISO = new Date().toISOString();
      expect(formatLastSeen(nowISO)).toBe('Last seen today');

      const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      expect(formatLastSeen(threeDaysAgo)).toBe('Last seen 3 days ago');
    });

    it('renders lastSeenAt relative date text when present', async () => {
      const itemWithLastSeen: WeaknessResponse = {
        ...mockWeaknessItem,
        lastSeenAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
      };
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([itemWithLastSeen]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByText(/Last seen 3 days ago/i)).toBeInTheDocument();
      });
    });

    it('renders cleanly without crashing or displaying invalid date when lastSeenAt is missing or null', async () => {
      const itemNullLastSeen: WeaknessResponse = {
        ...mockWeaknessItem,
        lastSeenAt: undefined,
      };
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([itemNullLastSeen]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByText('Weakness Position')).toBeInTheDocument();
      });

      expect(screen.queryByText(/Last seen/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/NaN/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Invalid Date/i)).not.toBeInTheDocument();
    });
  });

  describe('formatLastSeen Local Calendar Day Formatting', () => {
    it('returns null for null, undefined, or invalid date strings', () => {
      expect(formatLastSeen(null)).toBeNull();
      expect(formatLastSeen(undefined)).toBeNull();
      expect(formatLastSeen('not-a-valid-date')).toBeNull();
    });

    it('returns "Last seen today" for a game played earlier today', () => {
      const now = new Date();
      const earlierToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 1, 0, 0);
      expect(formatLastSeen(earlierToday.toISOString())).toBe('Last seen today');
    });

    it('returns "Last seen yesterday" for a game played yesterday late at night (fewer than 24h elapsed)', () => {
      const now = new Date();
      const yesterdayNight = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 30, 0);
      expect(formatLastSeen(yesterdayNight.toISOString())).toBe('Last seen yesterday');
    });

    it('returns "Last seen yesterday" for a timestamp near midnight yesterday (e.g. 23:59:59 yesterday)', () => {
      const now = new Date();
      const yesterdayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59);
      expect(formatLastSeen(yesterdayMidnight.toISOString())).toBe('Last seen yesterday');
    });

    it('returns "Last seen 2 days ago" for a game played 2 local calendar days ago', () => {
      const now = new Date();
      const twoDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2, 15, 0, 0);
      expect(formatLastSeen(twoDaysAgo.toISOString())).toBe('Last seen 2 days ago');
    });

    it('renders with expanded responsive container max-width max-w-[1536px]', () => {
      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);
      const container = screen.getByText(/Exact-Position Analysis/i).closest('.max-w-\\[1536px\\]');
      expect(container).toBeInTheDocument();
    });
  });
  describe('5. Phase Filter Interactions', () => {
    it('filters weaknesses by phase and displays phase-specific stats when a phase filter is applied', async () => {
      const itemWithOpening = {
        ...mockWeaknessItem,
        positionId: 'w-pos-opening',
        phaseStats: {
          OPENING: { timesReached: 20, mistakeCount: 5, mistakeRate: 0.25, averageLoss: 0.8 }
        }
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([mockWeaknessItem, itemWithOpening]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      const phaseSelect = await screen.findByLabelText('Filter by Phase');
      fireEvent.change(phaseSelect, { target: { value: 'OPENING' } });

      await waitFor(() => {
        expect(screen.getByText('25.0% (5x)')).toBeInTheDocument();
      });
    });
  });

  describe('6. Per-Time-Control Practical Breakdown', () => {
    it('renders separate Bullet, Blitz, and Rapid performance in card view and omits zero-game categories', async () => {
      const itemWithTcStats: api.WeaknessResponse = {
        ...mockWeaknessItem,
        positionId: 'w-pos-tc-breakdown',
        timeControlStats: {
          BULLET: {
            timesReached: 5,
            mistakeCount: 2,
            mistakeRate: 0.4,
            averageLoss: 1.1,
            eligibleGames: 3,
            wins: 2,
            draws: 0,
            losses: 1,
            scoreRate: 0.667,
          },
          BLITZ: {
            timesReached: 10,
            mistakeCount: 3,
            mistakeRate: 0.3,
            averageLoss: 0.9,
            eligibleGames: 6,
            wins: 3,
            draws: 2,
            losses: 1,
            scoreRate: 0.667,
          },
          RAPID: {
            timesReached: 2,
            mistakeCount: 0,
            mistakeRate: 0.0,
            averageLoss: 0.0,
            eligibleGames: 0,
            wins: 0,
            draws: 0,
            losses: 0,
            scoreRate: null,
          },
        },
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([itemWithTcStats]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      // Bullet and Blitz breakdowns rendered, Rapid omitted
      const breakdown = await screen.findByTestId('time-control-breakdown');
      expect(within(breakdown).getByText('Bullet')).toBeInTheDocument();
      expect(within(breakdown).getByText('2W · 0D · 1L')).toBeInTheDocument();
      expect(within(breakdown).getByText('66.7% score rate (3 games)')).toBeInTheDocument();

      expect(within(breakdown).getByText('Blitz')).toBeInTheDocument();
      expect(within(breakdown).getByText('3W · 2D · 1L')).toBeInTheDocument();
      expect(within(breakdown).getByText('66.7% score rate (6 games)')).toBeInTheDocument();

      // Rapid has 0 eligible games, so it must be omitted
      expect(within(breakdown).queryByText('Rapid')).not.toBeInTheDocument();
    });

    it('renders per-time-control breakdown in list view', async () => {
      const itemWithTcStats: api.WeaknessResponse = {
        ...mockWeaknessItem,
        positionId: 'w-pos-tc-list',
        timeControlStats: {
          BLITZ: {
            timesReached: 10,
            mistakeCount: 3,
            mistakeRate: 0.3,
            averageLoss: 0.9,
            eligibleGames: 4,
            wins: 2,
            draws: 1,
            losses: 1,
            scoreRate: 0.625,
          },
        },
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([itemWithTcStats]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      // Switch to list view
      const listViewBtn = await screen.findByRole('button', { name: /^list$/i });
      fireEvent.click(listViewBtn);

      const listBreakdown = await screen.findByTestId('time-control-breakdown-list');
      expect(within(listBreakdown).getByText(/Blitz:/i)).toBeInTheDocument();
      expect(within(listBreakdown).getByText(/2W·1D·1L/i)).toBeInTheDocument();
      expect(within(listBreakdown).getByText('62.5%')).toBeInTheDocument();
    });

    describe('7. Issue #664: Consistent Empty and Populated Structure & Actionable Guidance', () => {
      it('maintains space-y-4 container and full-width card styling without max-w-lg in empty state', async () => {
        vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
        render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

        await waitFor(() => {
          expect(screen.getByText('No Recurring Weaknesses Found')).toBeInTheDocument();
        });

        const emptyCard = screen.getByTestId('weakness-empty-state');
        expect(emptyCard).toBeInTheDocument();
        expect(emptyCard.parentElement).toHaveClass('space-y-4');
        expect(emptyCard).not.toHaveClass('max-w-lg');
        expect(emptyCard).not.toHaveClass('shadow-xl');

        // Header controls stay stable
        expect(screen.getByTestId('weakness-count-indicator')).toHaveTextContent('0');
        expect(screen.getByRole('button', { name: /^Grid$/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^List$/i })).toBeInTheDocument();
      });

      it('shows active filter badges and Reset Filters button when filters result in 0 weaknesses, and restores populated state on reset', async () => {
        vi.mocked(api.fetchWeaknesses).mockResolvedValue([mockWeaknessItem]);
        render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

        await waitFor(() => {
          expect(screen.getByText(/33.3% \(5x\)/i)).toBeInTheDocument();
        });

        // Change Phase filter to Opening (mockWeaknessItem only has MIDDLEGAME)
        const phaseSelect = screen.getByLabelText('Filter by Phase');
        fireEvent.change(phaseSelect, { target: { value: 'OPENING' } });

        await waitFor(() => {
          expect(screen.getByText('No Recurring Weaknesses Found')).toBeInTheDocument();
        });

        expect(screen.getByText(/Active filters:/i)).toBeInTheDocument();
        expect(screen.getByText(/Phase: Opening/i)).toBeInTheDocument();

        const resetBtn = screen.getByRole('button', { name: /Reset Filters/i });
        expect(resetBtn).toBeInTheDocument();

        // Clicking Reset Filters clears the active filter
        fireEvent.click(resetBtn);

        await waitFor(() => {
          expect(screen.getByText(/33.3% \(5x\)/i)).toBeInTheDocument();
        });
        expect(screen.queryByText('No Recurring Weaknesses Found')).not.toBeInTheDocument();
      });

      it('invokes parent filter callbacks when Reset Filters is clicked with non-default parent-controlled filters', async () => {
        vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
        const onColorFilterChange = vi.fn();
        const onMinEvalLossChange = vi.fn();
        const onMinMistakeCountChange = vi.fn();

        render(
          <WeaknessesList
            username="hikaru"
            activeColorFilter="WHITE"
            onColorFilterChange={onColorFilterChange}
            minEvalLoss={1.2}
            onMinEvalLossChange={onMinEvalLossChange}
            minMistakeCount={5}
            onMinMistakeCountChange={onMinMistakeCountChange}
            onSelectPractice={vi.fn()}
          />
        );

        await waitFor(() => {
          expect(screen.getByText('No Recurring Weaknesses Found')).toBeInTheDocument();
        });

        const emptyCard = screen.getByTestId('weakness-empty-state');
        expect(within(emptyCard).getByText(/Color: White/i)).toBeInTheDocument();
        expect(within(emptyCard).getByText(/Threshold: 1.2/i)).toBeInTheDocument();
        expect(within(emptyCard).getByText(/Min Mistakes: 5/i)).toBeInTheDocument();

        const resetBtn = within(emptyCard).getByRole('button', { name: /Reset Filters/i });
        fireEvent.click(resetBtn);

        expect(onColorFilterChange).toHaveBeenCalledWith('ALL');
        expect(onMinEvalLossChange).toHaveBeenCalledWith(0.8);
        expect(onMinMistakeCountChange).toHaveBeenCalledWith(3);
      });

      it('does not render Reset Filters button or filter badges when weaknesses are empty under default filter criteria', async () => {
        vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
        render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

        await waitFor(() => {
          expect(screen.getByText('No Recurring Weaknesses Found')).toBeInTheDocument();
        });

        expect(screen.queryByRole('button', { name: /Reset Filters/i })).not.toBeInTheDocument();
        expect(screen.queryByText(/Active filters:/i)).not.toBeInTheDocument();
        expect(screen.getByText(/Try lowering the minimum mistakes filter or importing more games/i)).toBeInTheDocument();
      });

      it('transitions to error banner if API fetch fails after clicking Reset Filters', async () => {
        vi.mocked(api.fetchWeaknesses).mockResolvedValue([mockWeaknessItem]);
        render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

        await waitFor(() => {
          expect(screen.getByText(/33.3% \(5x\)/i)).toBeInTheDocument();
        });

        // Set color filter to White, which returns empty
        vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
        const whiteBtn = screen.getByRole('button', { name: /^White$/i });
        fireEvent.click(whiteBtn);

        await waitFor(() => {
          expect(screen.getByRole('button', { name: /Reset Filters/i })).toBeInTheDocument();
        });

        // Next fetch on reset fails
        vi.mocked(api.fetchWeaknesses).mockRejectedValue(new Error('Network error on reset'));
        fireEvent.click(screen.getByRole('button', { name: /Reset Filters/i }));

        await waitFor(() => {
          expect(screen.getByText(/We couldn't load your weaknesses/i)).toBeInTheDocument();
        });
        expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
      });
    });
  });

  describe('Issue #666: Truthful Opening Context & Player Color Attribution', () => {
    it('binds player attribution context and board orientation to item.playerColor (WHITE) while deriving turn from FEN (b)', async () => {
      const whitePlayerBlackToMove: api.WeaknessResponse = {
        ...mockWeaknessItem,
        positionId: 'white-player-b-fen',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
        playerColor: 'WHITE',
        openingContext: {
          eco: 'C40',
          ecoUrl: 'https://www.chess.com/openings/Kings-Knight-Opening',
        },
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([whitePlayerBlackToMove]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      // Player attribution badge
      expect(await screen.findByText('Playing as White')).toBeInTheDocument();
      expect(screen.queryByText('Playing as Black')).not.toBeInTheDocument();

      // Board orientation matches playerColor 'white'
      const board = screen.getByTestId('mock-chessboard');
      const options = JSON.parse(board.getAttribute('data-options') || '{}');
      expect(options.boardOrientation).toBe('white');

      // Turn indicator derived from FEN active color ('b' -> Black to move)
      expect(screen.getByText('Turn: Black to move')).toBeInTheDocument();
      expect(screen.queryByText('Turn: White')).not.toBeInTheDocument();
      expect(screen.queryByText('Turn: Black')).not.toBeInTheDocument();

      // Opening context
      const openingLink = screen.getByRole('link', { name: 'Opening: C40' });
      expect(openingLink).toHaveAttribute('href', 'https://www.chess.com/openings/Kings-Knight-Opening');
    });

    it('binds player attribution context and board orientation to item.playerColor (BLACK) while deriving turn from FEN (w)', async () => {
      const blackPlayerWhiteToMove: api.WeaknessResponse = {
        ...mockWeaknessItem,
        positionId: 'black-player-w-fen',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
        playerColor: 'BLACK',
        openingContext: {
          eco: 'C20',
          ecoUrl: 'https://www.chess.com/openings/Kings-Pawn-Opening',
        },
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([blackPlayerWhiteToMove]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      // Player attribution badge
      expect(await screen.findByText('Playing as Black')).toBeInTheDocument();
      expect(screen.queryByText('Playing as White')).not.toBeInTheDocument();

      // Board orientation matches playerColor 'black'
      const board = screen.getByTestId('mock-chessboard');
      const options = JSON.parse(board.getAttribute('data-options') || '{}');
      expect(options.boardOrientation).toBe('black');

      // Turn indicator derived from FEN active color ('w' -> White to move)
      expect(screen.getByText('Turn: White to move')).toBeInTheDocument();

      // Opening context
      const openingLink = screen.getByRole('link', { name: 'Opening: C20' });
      expect(openingLink).toHaveAttribute('href', 'https://www.chess.com/openings/Kings-Pawn-Opening');
    });

    it('renders ECO link in list view without regex slug parsing', async () => {
      const itemWithEco: api.WeaknessResponse = {
        ...mockWeaknessItem,
        positionId: 'list-eco-item',
        playerColor: 'WHITE',
        openingContext: {
          eco: 'B01',
          ecoUrl: 'https://www.chess.com/openings/B01-Scandinavian-Defense',
        },
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([itemWithEco]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      const listViewBtn = await screen.findByRole('button', { name: /^list$/i });
      fireEvent.click(listViewBtn);

      const link = await screen.findByRole('link', { name: 'ECO B01' });
      expect(link).toHaveAttribute('href', 'https://www.chess.com/openings/B01-Scandinavian-Defense');
      expect(screen.getByText('Playing as White')).toBeInTheDocument();
    });

    it('does not guess player color or render attribution badge when playerColor is missing/unattributed', async () => {
      const unattributedItem: api.WeaknessResponse = {
        ...mockWeaknessItem,
        positionId: 'unattributed-item',
        playerColor: undefined,
        openingContext: null,
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([unattributedItem]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByText('Turn: Black to move')).toBeInTheDocument();
      });

      // Does not guess player color
      expect(screen.queryByText('Playing as White')).not.toBeInTheDocument();
      expect(screen.queryByText('Playing as Black')).not.toBeInTheDocument();
      expect(screen.queryByText('As WHITE')).not.toBeInTheDocument();
      expect(screen.queryByText('As BLACK')).not.toBeInTheDocument();

      // Missing opening context fallback
      expect(screen.getByText('Weakness Position')).toBeInTheDocument();
    });

    it('calls onViewProgress with item.playerColor', async () => {
      const onViewProgress = vi.fn();
      const item: api.WeaknessResponse = {
        ...mockWeaknessItem,
        positionId: 'progress-test-item',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
        playerColor: 'BLACK',
      };

      vi.mocked(api.fetchWeaknesses).mockResolvedValue([item]);

      render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} onViewProgress={onViewProgress} />);

      const progressBtn = await screen.findByTitle('View progress');
      fireEvent.click(progressBtn);

      expect(onViewProgress).toHaveBeenCalledWith('progress-test-item', 'BLACK', 0.8);
    });
  });

  describe('Cluster Evidence Inspection Modal (#758)', () => {
    const mockCluster: api.RecurringWeaknessResponse = {
      clusterId: 'c-100',
      clusterType: 'STRUCTURAL',
      recommendationPriority: 0.5,
      representativeFen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
      memberPositionCount: 3,
      totalOccurrences: 12,
      distinctGamesCount: 10,
      mistakeCount: 8,
      mistakeFrequency: 67,
      blunderRate: 25,
      evaluatedOccurrences: 10,
      unevaluatedOccurrences: 2,
      evalLossDistribution: { MINOR: 4, MODERATE: 3, SIGNIFICANT: 2, SEVERE: 1, UNEVALUATED: 2 },
      evalLossPercentages: { MINOR: 33, MODERATE: 25, SIGNIFICANT: 17, SEVERE: 8, UNEVALUATED: 17 },
      timingProfile: { FAST: 1, NORMAL: 5, SLOW: 6 },
      formatBreakdown: { RAPID: 8, BLITZ: 4 },
    };

    it('opens cluster evidence inspection modal when "Inspect Evidence" is clicked and closes on close button', async () => {
      vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([mockCluster]);
      vi.mocked(api.getClusterPositions).mockResolvedValue({
        page: 0,
        size: 10,
        totalElements: 1,
        totalPages: 1,
        hasNext: false,
        positions: [
          {
            positionId: 'pos-abc',
            fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
            playerColor: 'BLACK',
            movePlayed: 'Nc6',
            targetMove: 'Nf6',
            acceptableMoves: [{ move: 'Nf6', evalLoss: 0.0 }],
            evalLoss: 0.45,
            mistakeSeverity: 'MINOR',
            decisionTimeMs: 2500,
            decisionSeverity: 'NO_CONCERN',
            timeControl: 'RAPID',
            gameId: 'game-1',
            platformGameId: 'chesscom_123',
            plyNumber: 4,
            moveNumber: 2,
          },
        ],
      });

      render(<WeaknessesList mode="library" accountId="test-account" username="hikaru" onSelectPractice={vi.fn()} />);

      const structuralBtn = screen.getByRole('button', { name: /Structural Weakness Clusters/i });
      fireEvent.click(structuralBtn);

      const inspectBtn = await screen.findByRole('button', { name: /Inspect Evidence/i });
      expect(inspectBtn).toBeInTheDocument();

      fireEvent.click(inspectBtn);

      const modal = await screen.findByRole('dialog');
      expect(modal).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /Cluster Evidence Inspection/i })).toBeInTheDocument();

      // Check position details rendered in modal
      expect(await screen.findByText('Nc6')).toBeInTheDocument();
      expect(screen.getByText('Nf6')).toBeInTheDocument();

      // Close modal
      const closeBtn = screen.getByRole('button', { name: /close dialog/i });
      fireEvent.click(closeBtn);

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
    });

    it('restores the returned-to evidence page once and does not reopen it after a cluster reload (#828)', async () => {
      const fetchClusters = vi.mocked(api.fetchRecurringWeaknesses);
      fetchClusters.mockImplementation(async () => [{ ...mockCluster }]);
      vi.mocked(api.getClusterPositions).mockImplementation(async (_id, opts) => ({
        page: opts?.page ?? 0,
        size: 10,
        totalElements: 11,
        totalPages: 2,
        hasNext: (opts?.page ?? 0) === 0,
        positions: [],
      }));
      const props = {
        mode: 'library' as const,
        accountId: 'test-account',
        onSelectPractice: vi.fn(),
        initialClusterType: 'STRUCTURAL' as const,
        initialExpandedClusterId: 'c-100',
        initialEvidencePage: 1,
      };

      const { rerender } = render(<WeaknessesList {...props} />);

      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      expect(await screen.findByText(/Page 2 of 2/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /close dialog/i }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      const fetchesBeforeReload = fetchClusters.mock.calls.length;
      rerender(<WeaknessesList {...props} refreshKey={1} />);
      await waitFor(() => expect(fetchClusters.mock.calls.length).toBeGreaterThan(fetchesBeforeReload));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('Weakness Library On-Demand Dual Clustering & Exact-Position Analysis (#808)', () => {
    const mockStructuralCluster: api.RecurringWeaknessResponse = {
      clusterId: 'struct-1',
      clusterType: 'STRUCTURAL',
      recommendationPriority: 0.5,
      representativeFen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
      memberPositionCount: 3,
      totalOccurrences: 12,
      distinctGamesCount: 10,
      mistakeCount: 8,
      mistakeFrequency: 67,
      blunderRate: 25,
      evaluatedOccurrences: 10,
      unevaluatedOccurrences: 2,
      evalLossDistribution: { MINOR: 4, MODERATE: 3, SIGNIFICANT: 2, SEVERE: 1, UNEVALUATED: 2 },
      evalLossPercentages: { MINOR: 33, MODERATE: 25, SIGNIFICANT: 17, SEVERE: 8, UNEVALUATED: 17 },
      timingProfile: { FAST: 1, NORMAL: 5, SLOW: 6 },
      formatBreakdown: { RAPID: 8, BLITZ: 4 },
    };

    const mockDynamicCluster: api.RecurringWeaknessResponse = {
      clusterId: 'dyn-1',
      clusterType: 'DYNAMIC',
      recommendationPriority: 0.8,
      representativeFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      memberPositionCount: 2,
      totalOccurrences: 8,
      distinctGamesCount: 6,
      mistakeCount: 5,
      mistakeFrequency: 50,
      blunderRate: 20,
      evaluatedOccurrences: 8,
      unevaluatedOccurrences: 0,
      evalLossDistribution: { MINOR: 3, MODERATE: 2, SIGNIFICANT: 2, SEVERE: 1, UNEVALUATED: 0 },
      evalLossPercentages: { MINOR: 38, MODERATE: 25, SIGNIFICANT: 25, SEVERE: 12, UNEVALUATED: 0 },
      timingProfile: { FAST: 2, NORMAL: 4, SLOW: 2 },
      formatBreakdown: { RAPID: 4, BLITZ: 4 },
    };

    it('in mode="library", does not auto-fetch clusters on mount and displays explicit Structural and Dynamic buttons', async () => {
      vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);

      render(<WeaknessesList mode="library" accountId="test-account" onSelectPractice={vi.fn()} />);

      // fetchRecurringWeaknesses must NOT be called on mount
      expect(api.fetchRecurringWeaknesses).not.toHaveBeenCalled();

      // Explicit entry actions present
      const structuralBtn = screen.getByRole('button', { name: /Structural Weakness Clusters/i });
      const dynamicBtn = screen.getByRole('button', { name: /Dynamic Weakness Clusters/i });
      expect(structuralBtn).toBeInTheDocument();
      expect(dynamicBtn).toBeInTheDocument();

      // Prohibited: No obsolete switcher or filter bar in Weakness Library
      expect(screen.queryByText(/^Thematic Clusters$/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/^All Positions$/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: /Filter by Phase/i })).not.toBeInTheDocument();
    });

    it('in mode="library", clicking Structural Weakness Clusters fetches structural clusters and displays them', async () => {
      vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockStructuralCluster]);

      render(<WeaknessesList mode="library" accountId="test-account" onSelectPractice={vi.fn()} />);

      const structuralBtn = screen.getByRole('button', { name: /Structural Weakness Clusters/i });
      fireEvent.click(structuralBtn);

      await waitFor(() => {
        expect(api.fetchRecurringWeaknesses).toHaveBeenCalledWith('test-account', undefined, 'STRUCTURAL');
        expect(screen.getByText(/3 variations/i)).toBeInTheDocument();
      });
    });

    it('in mode="library", clicking Dynamic Weakness Clusters fetches dynamic clusters independently', async () => {
      vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockDynamicCluster]);

      render(<WeaknessesList mode="library" accountId="test-account" onSelectPractice={vi.fn()} />);

      const dynamicBtn = screen.getByRole('button', { name: /Dynamic Weakness Clusters/i });
      fireEvent.click(dynamicBtn);

      await waitFor(() => {
        expect(api.fetchRecurringWeaknesses).toHaveBeenCalledWith('test-account', undefined, 'DYNAMIC');
        expect(screen.getByText(/2 variations/i)).toBeInTheDocument();
      });
    });

    it('in mode="analysis", renders FiltersBar and fetches position weaknesses, without cluster discovery buttons', async () => {
      vi.mocked(api.fetchWeaknesses).mockResolvedValue([mockWeaknessItem]);

      render(<WeaknessesList mode="analysis" accountId="test-account" onSelectPractice={vi.fn()} />);

      // FiltersBar is present
      expect(await screen.findByRole('combobox', { name: /Filter by Phase/i })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: /Filter by Speed/i })).toBeInTheDocument();

      // Weakness positions are fetched
      expect(api.fetchWeaknesses).toHaveBeenCalled();

      // Cluster buttons are NOT present in analysis mode
      expect(screen.queryByRole('button', { name: /Structural Weakness Clusters/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Dynamic Weakness Clusters/i })).not.toBeInTheDocument();
    });
  });
});
