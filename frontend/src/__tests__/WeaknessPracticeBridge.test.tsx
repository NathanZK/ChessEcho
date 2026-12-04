import React from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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
    fetchPuzzles: vi.fn(),
    triggerRecurringDiscovery: vi.fn(),
    getRecurringDiscoveryJobStatus: vi.fn(),
    cancelRecurringDiscoveryJob: vi.fn(),
  };
});

describe('Practising a weakness from the Library', () => {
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

  const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  const queued = (puzzleId: string) => ({
    puzzleId, positionId: puzzleId, fen: FEN, playerColor: 'WHITE' as const, targetMove: 'Bb5', openingTitle: puzzleId,
    acceptableMoves: [], movesPlayed: [], priority: 1, timesReached: 5, mistakeCount: 1, mistakeRate: 20,
  });
  const QUEUE = [queued('pos-1'), queued('pos-2')];
  const position = (positionId: string): api.ClusterMemberPosition => ({
    positionId, fen: FEN, playerColor: 'WHITE', movePlayed: 'Bc4', targetMove: 'Bb5', acceptableMoves: [], evalLoss: 0.9,
    mistakeSeverity: 'MISTAKE', decisionTimeMs: 3200, decisionSeverity: 'NO_CONCERN', timeControl: 'RAPID', gameId: 'game-1',
    platformGameId: 'chesscom_1', plyNumber: 5, moveNumber: 3,
  } as api.ClusterMemberPosition);
  const page = (positions: api.ClusterMemberPosition[], extra: object = {}) =>
    ({ page: 0, size: 100, totalElements: positions.length, totalPages: 1, hasNext: false, positions, ...extra });
  const NOTHING = 'No verified engine solutions available to practice for this cluster.';

  const open = async (props: object = {}) => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([mockCluster]);
    render(<WeaknessesList {...defaultProps} {...props} />);
    return screen.findByRole('button', { name: /^Practice$/ });
  };
  const openVariations = async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /See variations/i }));
    return screen.findByRole('dialog');
  };
  const practiseVariation = async (positionId: string) => {
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([position(positionId)]));
    const dialog = await openVariations();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Practice position' }));
    return dialog;
  };

  it('asks for the queue of that weakness and starts at its first puzzle', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue(QUEUE);
    fireEvent.click(await open());
    await waitFor(() => expect(onSelectPractice).toHaveBeenCalledWith(QUEUE[0], QUEUE, expect.objectContaining({ practisedClusterId: 'cluster-uuid-1' })));
    expect(api.fetchPuzzles).toHaveBeenCalledWith('test-account-uuid', { clusterId: 'cluster-uuid-1' });
  });

  it('starts the queue at the variation practised and remembers the open dialog', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue(QUEUE);
    await practiseVariation('pos-2');
    await waitFor(() => expect(onSelectPractice).toHaveBeenCalledWith(QUEUE[1], QUEUE, { practisedClusterId: 'cluster-uuid-1', openClusterId: 'cluster-uuid-1' }));
  });

  it('says in the dialog that a variation missing from the queue cannot be practised', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue(QUEUE);
    const dialog = await practiseVariation('pos-gone');
    expect(await within(dialog).findByText(NOTHING)).toBeInTheDocument();
    expect(onSelectPractice).not.toHaveBeenCalled();
  });

  it('does not carry the error into the next dialog opened', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue(QUEUE);
    const dialog = await practiseVariation('pos-gone');
    await within(dialog).findByText(NOTHING);
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /See variations/i }));
    expect(within(await screen.findByRole('dialog')).queryByText(NOTHING)).not.toBeInTheDocument();
  });

  it('drops the answer when the dialog it was asked from has been closed', async () => {
    let answer: (queue: typeof QUEUE) => void = () => {};
    vi.mocked(api.fetchPuzzles).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await practiseVariation('pos-1');
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await act(async () => answer(QUEUE));
    expect(onSelectPractice).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty queue', () => Promise.resolve([]), NOTHING],
    ['a failed read', () => Promise.reject(new Error('Network error on practice')), 'Network error on practice'],
    ['a replaced cluster', () => Promise.reject(new Error('CLUSTER_SUPERSEDED')), 'These clusters were rebuilt.'],
  ])('does not leave the Library on %s', async (_, queue, message) => {
    vi.mocked(api.fetchPuzzles).mockImplementation(queue);
    fireEvent.click(await open());
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(onSelectPractice).not.toHaveBeenCalled();
  });

  it('lets a guest practise by username', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue(QUEUE);
    fireEvent.click(await open({ accountId: undefined, sessionStatus: 'unauthenticated' }));
    await waitFor(() => expect(onSelectPractice).toHaveBeenCalled());
    expect(api.fetchPuzzles).toHaveBeenCalledWith('magnus', { clusterId: 'cluster-uuid-1' });
  });

  it.each([
    ['an empty page that claims more', page([], { totalElements: 10, hasNext: true }), /empty page received with hasNext=true/],
    ['fewer positions than the total', page([position('pos-1')], { totalElements: 50 }), /retrieved 1 of 50 positions/],
  ])('lists no variations from %s', async (_, response, message) => {
    vi.mocked(api.getClusterPositions).mockResolvedValue(response);
    await openVariations();
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});
