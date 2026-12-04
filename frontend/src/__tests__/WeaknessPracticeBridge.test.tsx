import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WeaknessesList } from '../components/WeaknessesList';
import * as api from '../services/api';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    fetchWeaknesses: vi.fn().mockResolvedValue([]),
    fetchRecurringWeaknesses: vi.fn(),
    getClusterPositions: vi.fn(),
    triggerRecurringDiscovery: vi.fn(),
    getRecurringDiscoveryJobStatus: vi.fn(),
    cancelRecurringDiscoveryJob: vi.fn(),
  };
});

describe('Thematic Weakness Clusters & Practice Bridge (#735)', () => {
  const onSelectPractice = vi.fn();
  const defaultProps = {
    accountId: 'test-account-uuid',
    username: 'magnus',
    onSelectPractice,
    mode: 'library' as const,
  };

  const mockCluster: api.RecurringWeaknessResponse = {
    clusterId: 'cluster-uuid-1',
    clusterType: 'STRUCTURAL',
    representativeFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    memberPositionCount: 4,
    totalOccurrences: 18,
    distinctGamesCount: 14,
    mistakeCount: 10,
    rates: { inaccuracy: 10, mistake: 20, blunder: 25 },
    meanMistakeLoss: 1.1,
    criticality: 'MISTAKE',
    playablePositionCount: 1,
    results: { wins: 2, draws: 1, losses: 1, scoreRate: 62.5 },
    evaluatedOccurrences: 18,
    unevaluatedOccurrences: 0,
    evalLossDistribution: { '0.8-1.5': 6, '1.5-3.0': 4 },
    evalLossPercentages: { '0.8-1.5': 60, '1.5-3.0': 40 },
    timeControlDecisionStats: [],
    formatBreakdown: { RAPID: 10, BLITZ: 8 },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(api, 'fetchClusterFreshness').mockResolvedValue({ built: true, completedAt: null, newAnalyzedGames: 0 });
    vi.spyOn(api, 'fetchActiveDiscoveryJob').mockResolvedValue(null);
    vi.spyOn(api, 'fetchSimilarityPreparation').mockResolvedValue({ state: 'READY', preparedPositions: 0, totalPositions: 0 });
  });

  it('triggers onSelectPractice with playable playlist when "Practice" is clicked on a cluster card', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockCluster]);
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 100,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
      positions: [
        {
          positionId: 'pos-123',
          fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
          playerColor: 'WHITE',
          movePlayed: 'Bc4',
          targetMove: 'Bb5',
          acceptableMoves: [{ move: 'Bb5', evalLoss: 0.0 }],
          evalLoss: 0.85,
          mistakeSeverity: 'INACCURACY',
          decisionTimeMs: 3200,
          decisionSeverity: 'NO_CONCERN',
          timeControl: 'RAPID',
          gameId: 'game-1',
          platformGameId: 'chesscom_1',
          plyNumber: 5,
          moveNumber: 3,
        },
      ],
    });

    render(<WeaknessesList {...defaultProps} />);

    const practiceBtn = await screen.findByRole('button', { name: /^Practice$/ });
    expect(practiceBtn).toBeInTheDocument();

    fireEvent.click(practiceBtn);

    await waitFor(() => {
      expect(api.getClusterPositions).toHaveBeenCalledWith(
        'cluster-uuid-1',
        expect.objectContaining({ playableOnly: true, size: 100, accountId: 'test-account-uuid' })
      );
      expect(onSelectPractice).toHaveBeenCalledWith(
        expect.objectContaining({
          puzzleId: 'pos-123',
          targetMove: 'Bb5',
          openingTitle: 'Cluster Weakness: Move 3',
          movesPlayed: [expect.objectContaining({ move: 'Bc4' })],
        }),
        expect.arrayContaining([
          expect.objectContaining({
            puzzleId: 'pos-123',
            targetMove: 'Bb5',
          }),
        ]),
        expect.objectContaining({
          practisedClusterId: 'cluster-uuid-1',
        })
      );
    });
  });

  it('pre-fetches all pages when cluster contains more than 100 positions and passes all puzzles to onSelectPractice', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockCluster]);

    const page0Positions = Array.from({ length: 100 }, (_, i) => ({
      positionId: `pos-p0-${i}`,
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      playerColor: 'WHITE' as const,
      movePlayed: 'Bc4',
      targetMove: 'Bb5',
      acceptableMoves: [{ move: 'Bb5', evalLoss: 0.0 }],
      evalLoss: 0.85,
      mistakeSeverity: 'INACCURACY' as const,
      decisionTimeMs: 3200,
      decisionSeverity: 'NO_CONCERN' as const,
      timeControl: 'RAPID',
      gameId: `game-p0-${i}`,
      platformGameId: `chesscom_p0_${i}`,
      plyNumber: 5,
      moveNumber: 3,
    }));

    const page1Positions = Array.from({ length: 20 }, (_, i) => ({
      positionId: `pos-p1-${i}`,
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      playerColor: 'WHITE' as const,
      movePlayed: 'Bc4',
      targetMove: 'Bb5',
      acceptableMoves: [{ move: 'Bb5', evalLoss: 0.0 }],
      evalLoss: 0.90,
      mistakeSeverity: 'INACCURACY' as const,
      decisionTimeMs: 2800,
      decisionSeverity: 'NO_CONCERN' as const,
      timeControl: 'RAPID',
      gameId: `game-p1-${i}`,
      platformGameId: `chesscom_p1_${i}`,
      plyNumber: 5,
      moveNumber: 3,
    }));

    vi.mocked(api.getClusterPositions)
      .mockResolvedValueOnce({
        page: 0,
        size: 100,
        totalElements: 120,
        totalPages: 2,
        hasNext: true,
        positions: page0Positions,
      })
      .mockResolvedValueOnce({
        page: 1,
        size: 100,
        totalElements: 120,
        totalPages: 2,
        hasNext: false,
        positions: page1Positions,
      });

    render(<WeaknessesList {...defaultProps} />);

    const practiceBtn = await screen.findByRole('button', { name: /^Practice$/ });
    fireEvent.click(practiceBtn);

    await waitFor(() => {
      expect(api.getClusterPositions).toHaveBeenCalledTimes(2);
      expect(api.getClusterPositions).toHaveBeenNthCalledWith(
        1,
        'cluster-uuid-1',
        expect.objectContaining({ page: 0, size: 100, playableOnly: true })
      );
      expect(api.getClusterPositions).toHaveBeenNthCalledWith(
        2,
        'cluster-uuid-1',
        expect.objectContaining({ page: 1, size: 100, playableOnly: true })
      );

      expect(onSelectPractice).toHaveBeenCalledWith(
        expect.objectContaining({ puzzleId: 'pos-p0-0' }),
        expect.any(Array),
        expect.objectContaining({
          practisedClusterId: 'cluster-uuid-1',
        })
      );
    });

    expect(onSelectPractice.mock.calls[0][1]).toHaveLength(120);
  });

  it('renders inline alert when cluster contains zero playable positions', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockCluster]);
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 100,
      totalElements: 0,
      totalPages: 0,
      hasNext: false,
      positions: [],
    });

    render(<WeaknessesList {...defaultProps} />);

    const practiceBtn = await screen.findByRole('button', { name: /^Practice$/ });
    fireEvent.click(practiceBtn);

    await waitFor(() => {
      expect(screen.getByText(/No verified engine solutions available to practice for this cluster/i)).toBeInTheDocument();
      expect(onSelectPractice).not.toHaveBeenCalled();
    });
  });

  it('renders inline alert when practice playlist retrieval fails', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockCluster]);
    vi.mocked(api.getClusterPositions).mockRejectedValueOnce(new Error('Network error on practice'));

    render(<WeaknessesList {...defaultProps} />);

    const practiceBtn = await screen.findByRole('button', { name: /^Practice$/ });
    fireEvent.click(practiceBtn);

    await waitFor(() => {
      expect(screen.getByText(/Network error on practice/i)).toBeInTheDocument();
      expect(onSelectPractice).not.toHaveBeenCalled();
    });
  });

  it('does not launch practice and displays error when page returns empty positions with hasNext=true', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockCluster]);
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 100,
      totalElements: 10,
      totalPages: 1,
      hasNext: true,
      positions: [],
    });

    render(<WeaknessesList {...defaultProps} />);

    const practiceBtn = await screen.findByRole('button', { name: /^Practice$/ });
    fireEvent.click(practiceBtn);

    await waitFor(() => {
      expect(screen.getByText(/Inconsistent pagination metadata: empty page received with hasNext=true/i)).toBeInTheDocument();
      expect(onSelectPractice).not.toHaveBeenCalled();
    });
  });

  it('does not launch practice and displays error when later page fails in multi-page playlist', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockCluster]);
    vi.mocked(api.getClusterPositions)
      .mockResolvedValueOnce({
        page: 0,
        size: 100,
        totalElements: 120,
        totalPages: 2,
        hasNext: true,
        positions: [
          {
            positionId: 'pos-1',
            fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
            playerColor: 'WHITE',
            movePlayed: 'Bc4',
            targetMove: 'Bb5',
            acceptableMoves: [{ move: 'Bb5', evalLoss: 0.0 }],
            evalLoss: 0.85,
            mistakeSeverity: 'INACCURACY',
            decisionTimeMs: 3200,
            decisionSeverity: 'NO_CONCERN',
            timeControl: 'RAPID',
            gameId: 'game-1',
            platformGameId: 'chesscom_1',
            plyNumber: 5,
            moveNumber: 3,
          },
        ],
      })
      .mockRejectedValueOnce(new Error('Network failure on page 1'));

    render(<WeaknessesList {...defaultProps} />);

    const practiceBtn = await screen.findByRole('button', { name: /^Practice$/ });
    fireEvent.click(practiceBtn);

    await waitFor(() => {
      expect(screen.getByText(/Network failure on page 1/i)).toBeInTheDocument();
      expect(onSelectPractice).not.toHaveBeenCalled();
    });
  });

  it('does not launch practice and displays error when pagination metadata is inconsistent with totalElements', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([mockCluster]);
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 100,
      totalElements: 50,
      totalPages: 1,
      hasNext: false,
      positions: [
        {
          positionId: 'pos-1',
          fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
          playerColor: 'WHITE',
          movePlayed: 'Bc4',
          targetMove: 'Bb5',
          acceptableMoves: [{ move: 'Bb5', evalLoss: 0.0 }],
          evalLoss: 0.85,
          mistakeSeverity: 'INACCURACY',
          decisionTimeMs: 3200,
          decisionSeverity: 'NO_CONCERN',
          timeControl: 'RAPID',
          gameId: 'game-1',
          platformGameId: 'chesscom_1',
          plyNumber: 5,
          moveNumber: 3,
        },
      ],
    });

    render(<WeaknessesList {...defaultProps} />);

    const practiceBtn = await screen.findByRole('button', { name: /^Practice$/ });
    fireEvent.click(practiceBtn);

    await waitFor(() => {
      expect(screen.getByText(/Incomplete playlist: retrieved 1 of 50 positions/i)).toBeInTheDocument();
      expect(onSelectPractice).not.toHaveBeenCalled();
    });
  });
});
