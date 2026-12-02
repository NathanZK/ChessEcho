import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ClusterEvidenceModal } from '../components/ClusterEvidenceModal';
import * as api from '../services/api';

vi.mock('react-chessboard', () => ({
  Chessboard: (props: { options?: Record<string, unknown> }) => (
    <div data-testid="mock-chessboard" data-options={JSON.stringify(props?.options || {})}>
      Mock Chessboard
    </div>
  ),
}));

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    getClusterPositions: vi.fn(),
  };
});

describe('ClusterEvidenceModal Component (#758)', () => {
  const onClose = vi.fn();
  const mockCluster: api.RecurringWeaknessResponse = {
    clusterId: 'cluster-uuid-1',
    clusterType: 'STRUCTURAL',
    recommendationPriority: 0.3,
    representativeFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    memberPositionCount: 4,
    totalOccurrences: 20,
    distinctGamesCount: 15,
    mistakeCount: 12,
    mistakeFrequency: 60,
    blunderRate: 25,
    evaluatedOccurrences: 18,
    unevaluatedOccurrences: 2,
    evalLossDistribution: {
      NO_CONCERN: 0,
      INACCURACY: 6,
      MISTAKE: 7,
      BLUNDER: 5,
      UNEVALUATED: 2,
    },
    evalLossPercentages: {
      NO_CONCERN: 0,
      INACCURACY: 30,
      MISTAKE: 35,
      BLUNDER: 25,
      UNEVALUATED: 10,
    },
    timingProfile: { FAST: 2, NORMAL: 10, SLOW: 8 },
    formatBreakdown: { RAPID: 12, BLITZ: 6, BULLET: 2 },
  };

  const mockEvaluatedPosition: api.ClusterMemberPosition = {
    positionId: 'pos-1',
    fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    playerColor: 'WHITE',
    movePlayed: 'Bc4',
    targetMove: 'Bb5',
    acceptableMoves: [{ move: 'Bb5', evalLoss: 0.0 }, { move: 'd4', evalLoss: 0.15 }],
    evalLoss: 0.85,
    mistakeSeverity: 'MISTAKE',
    decisionTimeMs: 3200,
    decisionSeverity: 'NO_CONCERN',
    timeControl: 'RAPID',
    gameId: 'game-1',
    platformGameId: '123456789',
    plyNumber: 5,
    moveNumber: 3,
  };

  const mockUnevaluatedPosition: api.ClusterMemberPosition = {
    positionId: 'pos-2',
    fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 3',
    playerColor: 'BLACK',
    movePlayed: 'exd4',
    targetMove: null,
    acceptableMoves: null,
    evalLoss: null,
    mistakeSeverity: 'UNEVALUATED',
    decisionTimeMs: null,
    decisionSeverity: 'UNKNOWN',
    timeControl: 'BLITZ',
    gameId: 'game-2',
    platformGameId: '987654321',
    plyNumber: 6,
    moveNumber: 3,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders modal dialog with accessibility attributes and header metrics', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 10,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
      positions: [mockEvaluatedPosition],
    });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        onClose={onClose}
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-labelledby');
    expect(screen.getByRole('heading', { name: /Cluster Evidence Inspection/i })).toBeInTheDocument();

    // Aggregate stats in header
    expect(screen.getByText(/4 variations/i)).toBeInTheDocument();
    expect(screen.getByText(/20 occurrences/i)).toBeInTheDocument();
  });

  it('closes dialog on ESC key or close button', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 10,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
      positions: [mockEvaluatedPosition],
    });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        onClose={onClose}
      />
    );

    const closeBtn = screen.getByRole('button', { name: /close dialog/i });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('displays aggregate evaluation-loss distribution and TimeControl breakdown', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 10,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
      positions: [mockEvaluatedPosition],
    });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        onClose={onClose}
      />
    );

    // Evaluation-loss distribution, by band name only
    await waitFor(() => {
      expect(screen.getByText('Played well: 0 (0%)')).toBeInTheDocument();
      expect(screen.getByText('Inaccuracy: 6 (30%)')).toBeInTheDocument();
      expect(screen.getByText('Mistake: 7 (35%)')).toBeInTheDocument();
      expect(screen.getByText('Blunder: 5 (25%)')).toBeInTheDocument();
      expect(screen.getByText('Not analysed: 2 (10%)')).toBeInTheDocument();
    });

    // TimeControl breakdown
    expect(screen.getByText(/Rapid: 12/i)).toBeInTheDocument();
    expect(screen.getByText(/Blitz: 6/i)).toBeInTheDocument();
    expect(screen.getByText(/Bullet: 2/i)).toBeInTheDocument();
  });

  it('renders all 8 position attributes for evaluated and unevaluated positions', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 10,
      totalElements: 2,
      totalPages: 1,
      hasNext: false,
      positions: [mockEvaluatedPosition, mockUnevaluatedPosition],
    });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        onClose={onClose}
      />
    );

    // Evaluated position card
    await waitFor(() => {
      expect(screen.getByText('Bc4')).toBeInTheDocument();
      expect(screen.getByText('Bb5')).toBeInTheDocument();
      expect(screen.getByText(/0.85 pawns/i)).toBeInTheDocument();
      expect(screen.getByText('3.2s')).toBeInTheDocument();
      expect(screen.getByText('No concern')).toBeInTheDocument();
      expect(screen.getByText('Move 3 (ply 5)')).toBeInTheDocument();
    });

    // Acceptable alternatives
    expect(screen.getByText(/d4 \[0\.15\]/i)).toBeInTheDocument();

    // Unevaluated position card
    expect(screen.getByText('exd4')).toBeInTheDocument();
    expect(screen.getByText('Pending analysis')).toBeInTheDocument();
    expect(screen.getAllByText('Not analysed').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('Move 3 (ply 6)')).toBeInTheDocument();
  });

  it('handles pagination navigation between pages', async () => {
    vi.mocked(api.getClusterPositions)
      .mockResolvedValueOnce({
        page: 0,
        size: 1,
        totalElements: 2,
        totalPages: 2,
        hasNext: true,
        positions: [mockEvaluatedPosition],
      })
      .mockResolvedValueOnce({
        page: 1,
        size: 1,
        totalElements: 2,
        totalPages: 2,
        hasNext: false,
        positions: [mockUnevaluatedPosition],
      });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        onClose={onClose}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Page 1 of 2/i)).toBeInTheDocument();
    });

    const nextBtn = screen.getByRole('button', { name: /next page/i });
    expect(nextBtn).not.toBeDisabled();
    fireEvent.click(nextBtn);

    await waitFor(() => {
      expect(api.getClusterPositions).toHaveBeenCalledWith(
        'cluster-uuid-1',
        expect.objectContaining({ page: 1, accountId: 'test-account' })
      );
      expect(screen.getByText(/Page 2 of 2/i)).toBeInTheDocument();
    });
  });

  it('displays retryable error banner when fetching positions fails', async () => {
    vi.mocked(api.getClusterPositions)
      .mockRejectedValueOnce(new Error('Failed to load evidence positions'))
      .mockResolvedValueOnce({
        page: 0,
        size: 10,
        totalElements: 1,
        totalPages: 1,
        hasNext: false,
        positions: [mockEvaluatedPosition],
      });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        onClose={onClose}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Failed to load evidence positions/i)).toBeInTheDocument();
    });

    const retryBtn = screen.getByRole('button', { name: /retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(api.getClusterPositions).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Bc4')).toBeInTheDocument();
    });
  });

  it('renders an individual Practice Position button for each member position and launches practice for that specific position', async () => {
    const onSelectPractice = vi.fn();
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 10,
      totalElements: 1,
      totalPages: 1,
      hasNext: false,
      positions: [mockEvaluatedPosition],
    });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        onClose={onClose}
        onSelectPractice={onSelectPractice}
      />
    );

    const practicePosBtn = await screen.findByRole('button', { name: /Practice Position/i });
    expect(practicePosBtn).toBeInTheDocument();

    fireEvent.click(practicePosBtn);

    expect(onSelectPractice).toHaveBeenCalledTimes(1);
    const calledArgs = onSelectPractice.mock.calls[0];
    const practicePuzzle = calledArgs[0];
    expect(practicePuzzle.puzzleId).toBe(mockEvaluatedPosition.positionId);
    expect(practicePuzzle.fen).toBe(mockEvaluatedPosition.fen);
    expect(practicePuzzle.playerColor).toBe(mockEvaluatedPosition.playerColor);
    expect(practicePuzzle.targetMove).toBe(mockEvaluatedPosition.targetMove);
    expect(onClose).toHaveBeenCalled();
  });

  it('renders backend-scaled rates without rescaling and names the evaluated denominator (#828)', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 10,
      totalElements: 0,
      totalPages: 1,
      hasNext: false,
      positions: [],
    });

    render(
      <ClusterEvidenceModal
        cluster={{ ...mockCluster, mistakeFrequency: 16.67, blunderRate: 41.67, evaluatedOccurrences: 12 }}
        accountId="test-account"
        onClose={onClose}
      />
    );

    expect(screen.getByText(/Blunder Rate: 42% of 12 evaluated/i)).toBeInTheDocument();
    expect(screen.getByText(/Mistake Freq: 17% of 12 evaluated/i)).toBeInTheDocument();
    expect(screen.queryByText(/4167%/)).not.toBeInTheDocument();
  });

  it('opens on initialPage and reports the current page when launching practice (#828)', async () => {
    const onSelectPractice = vi.fn();
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 1,
      size: 10,
      totalElements: 11,
      totalPages: 2,
      hasNext: false,
      positions: [mockEvaluatedPosition],
    });

    render(
      <ClusterEvidenceModal
        cluster={mockCluster}
        accountId="test-account"
        initialPage={1}
        onClose={onClose}
        onSelectPractice={onSelectPractice}
      />
    );

    expect(await screen.findByText(/Page 2 of 2/i)).toBeInTheDocument();
    expect(api.getClusterPositions).toHaveBeenCalledTimes(1);
    expect(api.getClusterPositions).toHaveBeenCalledWith(
      'cluster-uuid-1',
      expect.objectContaining({ page: 1 })
    );

    fireEvent.click(screen.getByRole('button', { name: /Practice Position/i }));

    expect(onSelectPractice).toHaveBeenCalledWith(
      expect.objectContaining({ puzzleId: mockEvaluatedPosition.positionId }),
      expect.any(Array),
      1
    );
  });

  it('labels severity chip percentages as shares of all occurrences and rounds them (#828)', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({
      page: 0,
      size: 10,
      totalElements: 0,
      totalPages: 1,
      hasNext: false,
      positions: [],
    });

    render(
      <ClusterEvidenceModal
        cluster={{
          ...mockCluster,
          totalOccurrences: 194,
          evaluatedOccurrences: 12,
          unevaluatedOccurrences: 182,
          blunderRate: 16.67,
          evalLossDistribution: { NO_CONCERN: 0, INACCURACY: 6, MISTAKE: 4, BLUNDER: 2, UNEVALUATED: 182 },
          evalLossPercentages: { NO_CONCERN: 0, INACCURACY: 3.09, MISTAKE: 2.06, BLUNDER: 1.03, UNEVALUATED: 93.81 },
        }}
        accountId="test-account"
        onClose={onClose}
      />
    );

    expect(screen.getByText(/% of 194 total/i)).toBeInTheDocument();
    expect(screen.getByText('Blunder: 2 (1%)')).toBeInTheDocument();
    expect(screen.getByText('Not analysed: 182 (94%)')).toBeInTheDocument();
  });
});
