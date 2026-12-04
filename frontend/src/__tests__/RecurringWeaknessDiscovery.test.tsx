import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WeaknessesList } from '../components/WeaknessesList';
import * as api from '../services/api';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    fetchRecurringWeaknesses: vi.fn(),
    fetchClusterFreshness: vi.fn(),
    fetchActiveDiscoveryJob: vi.fn(),
    fetchSimilarityPreparation: vi.fn(),
    triggerRecurringDiscovery: vi.fn(),
    getRecurringDiscoveryJobStatus: vi.fn(),
    cancelRecurringDiscoveryJob: vi.fn(),
    getClusterPositions: vi.fn(),
  };
});

const job = (patch: Partial<api.RecurringDiscoveryJobResponse> = {}): api.RecurringDiscoveryJobResponse => ({
  jobId: 'job-1',
  accountId: 'account-1',
  status: 'PROCESSING',
  progressPercent: 10,
  stage: 'EVALUATION',
  createdAt: '2026-11-09T00:00:00Z',
  updatedAt: '2026-11-09T00:01:00Z',
  ...patch,
});

const cluster: api.RecurringWeaknessResponse = {
  clusterId: 'cluster-1',
  clusterType: 'STRUCTURAL',
  representativeFen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  memberPositionCount: 1,
  totalOccurrences: 5,
  distinctGamesCount: 4,
  mistakeCount: 3,
  rates: null,
  evaluatedOccurrences: 0,
  unevaluatedOccurrences: 5,
  evalLossDistribution: {},
  evalLossPercentages: null,
  meanMistakeLoss: null,
  criticality: null,
  timeControlDecisionStats: [],
  playablePositionCount: 1,
  results: { wins: 0, draws: 0, losses: 0, scoreRate: null },
  formatBreakdown: {},
};

const account = { mode: 'library' as const, accountId: 'account-1', sessionStatus: 'authenticated' as const, onSelectPractice: vi.fn() };
const guest = { mode: 'library' as const, username: 'magnus', sessionStatus: 'unauthenticated' as const, onSelectPractice: vi.fn() };

const buildButton = () => screen.findByRole('button', { name: 'Build clusters' });
const tick = async (ms = 1600) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe('Weakness Library build lifecycle (#917)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.sessionStorage.clear();
    window.history.replaceState(null, '');
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue({ built: false, completedAt: null, newAnalyzedGames: null });
    vi.mocked(api.fetchActiveDiscoveryJob).mockResolvedValue(null);
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue({ state: 'READY', preparedPositions: 0, totalPositions: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads on opening and starts nothing', async () => {
    render(<WeaknessesList {...account} />);
    await buildButton();
    expect(api.fetchRecurringWeaknesses).toHaveBeenCalledWith('account-1', undefined);
    expect(api.triggerRecurringDiscovery).not.toHaveBeenCalled();
  });

  it('keeps a guest job token, polls and cancels with it, and drops it when the job ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job({ guestAccessToken: 'secret' }));
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockResolvedValue(job({ progressPercent: 40 }));
    vi.mocked(api.cancelRecurringDiscoveryJob).mockResolvedValue(job({ status: 'CANCELLED' }));
    render(<WeaknessesList {...guest} />);

    fireEvent.click(await buildButton());
    await screen.findByRole('button', { name: 'Cancel Discovery' });
    expect(api.triggerRecurringDiscovery).toHaveBeenCalledWith({ username: 'magnus' });
    expect(window.sessionStorage.getItem('chessecho_discovery_job')).toContain('secret');

    await tick();
    expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledWith('job-1', 'secret');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Discovery' }));
    await waitFor(() => expect(api.cancelRecurringDiscoveryJob).toHaveBeenCalledWith('job-1', 'secret'));
    await waitFor(() => expect(window.sessionStorage.getItem('chessecho_discovery_job')).toBeNull());
  });

  it('follows a running guest job after a reload, with the stored token', async () => {
    window.sessionStorage.setItem('chessecho_discovery_job', JSON.stringify({ username: 'magnus', token: 'secret' }));
    vi.mocked(api.fetchActiveDiscoveryJob).mockResolvedValue(job());
    render(<WeaknessesList {...guest} />);

    expect(await screen.findByText('Discovering Recurring Weaknesses...')).toBeInTheDocument();
    expect(api.fetchActiveDiscoveryJob).toHaveBeenCalledWith(undefined, 'magnus', 'secret');
    expect(await buildButton()).toBeDisabled();
  });

  it('reports a start conflict and picks up the running build', async () => {
    vi.mocked(api.triggerRecurringDiscovery).mockRejectedValue(
      new api.DiscoveryApiError('A discovery job is already running for this account.', 409)
    );
    vi.mocked(api.fetchActiveDiscoveryJob).mockResolvedValueOnce(null).mockResolvedValue(job());
    render(<WeaknessesList {...account} />);

    fireEvent.click(await buildButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('already running for this account');
    expect(await screen.findByText('Discovering Recurring Weaknesses...')).toBeInTheDocument();
  });

  it.each([
    ['at once when access to the job is lost', new api.DiscoveryApiError('You no longer have access.', 403), 1],
    ['after ten transient failures', new Error('Network down'), 10],
  ])('stops polling %s', async (_name, error, polls) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job());
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockRejectedValue(error);
    render(<WeaknessesList {...account} />);
    fireEvent.click(await buildButton());
    await screen.findByRole('button', { name: 'Cancel Discovery' });

    for (let i = 0; i < 14; i += 1) await tick();

    expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledTimes(polls);
    expect(screen.getByRole('alert')).toHaveTextContent(error.message);
    expect(await buildButton()).toBeEnabled();
  });

  it('ignores a status poll that resolves after the job was cancelled (#879)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let resolvePoll!: (value: api.RecurringDiscoveryJobResponse) => void;
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job());
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockImplementation(() => new Promise((resolve) => (resolvePoll = resolve)));
    vi.mocked(api.cancelRecurringDiscoveryJob).mockResolvedValue(job({ status: 'CANCELLED' }));
    render(<WeaknessesList {...account} />);
    fireEvent.click(await buildButton());
    const cancel = await screen.findByRole('button', { name: 'Cancel Discovery' });
    await tick();

    await act(async () => {
      fireEvent.click(cancel);
      await Promise.resolve();
      resolvePoll(job({ progressPercent: 60 }));
    });
    await tick(3200);

    expect(screen.queryByText('Discovering Recurring Weaknesses...')).not.toBeInTheDocument();
    expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledTimes(1);
  });

  it('stops polling when the page goes away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.fetchActiveDiscoveryJob).mockResolvedValue(job());
    const { unmount } = render(<WeaknessesList {...account} />);
    await screen.findByText('Discovering Recurring Weaknesses...');
    unmount();
    await tick(5000);
    expect(api.getRecurringDiscoveryJobStatus).not.toHaveBeenCalled();
  });

  it('retries a failed rebuild as a rebuild', async () => {
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue({ built: true, completedAt: null, newAnalyzedGames: 1 });
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job({ status: 'FAILED', errorMessage: 'out of memory' }));
    render(<WeaknessesList {...account} />);

    expect(await screen.findByText('1 new game since these clusters were built.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild clusters' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry Discovery' }));

    await waitFor(() => expect(api.triggerRecurringDiscovery).toHaveBeenCalledTimes(2));
    expect(api.triggerRecurringDiscovery).toHaveBeenLastCalledWith({ accountId: 'account-1', rebuild: true });
  });

  it('shows a partial-results warning that can be dismissed', async () => {
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job({ status: 'COMPLETED', warningMessage: 'Dynamic only.' }));
    render(<WeaknessesList {...account} />);
    fireEvent.click(await buildButton());

    expect(await screen.findByText('Dynamic only.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss banner' }));
    expect(screen.queryByText('Dynamic only.')).not.toBeInTheDocument();
  });

  it('lists clusters of a half-built account and still offers Build clusters', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster]);
    render(<WeaknessesList {...account} />);
    expect(await screen.findByTestId('weakness-cluster-card')).toBeInTheDocument();
    expect(await buildButton()).toBeEnabled();
    expect(screen.getByText('5 of 5 not analysed yet')).toBeInTheDocument();
    expect(screen.queryByTestId('loss-share-bar')).not.toBeInTheDocument();
  });

  it('closes the dialog and reloads when a rebuild replaced the weakness', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster]);
    vi.mocked(api.getClusterPositions).mockRejectedValue(new Error('CLUSTER_SUPERSEDED'));
    render(<WeaknessesList {...account} />);
    fireEvent.click(await screen.findByRole('button', { name: 'See variations' }));

    expect(await screen.findByText('These clusters were rebuilt.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.fetchRecurringWeaknesses).toHaveBeenCalledTimes(2);
  });

  it('asks a guest to sign in for variations, without reading them', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster]);
    render(<WeaknessesList {...guest} />);
    fireEvent.click(await screen.findByRole('button', { name: 'See variations' }));

    expect(screen.getByRole('dialog')).toHaveTextContent('Sign in to see variations.');
    expect(api.getClusterPositions).not.toHaveBeenCalled();
  });

  it('reads nothing for a signed-in user with no connected account', () => {
    render(<WeaknessesList mode="library" sessionStatus="authenticated" accountStatus="unconnected" onSelectPractice={vi.fn()} />);
    expect(screen.getByText('Connect your Chess.com account on the Import page to see your positions.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to Import' })).toBeInTheDocument();
    expect(api.fetchRecurringWeaknesses).not.toHaveBeenCalled();
  });
});
