import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressView } from '../components/ProgressView';
import * as api from '../services/api';
import type { ClusterProgressRow, PracticedPosition } from '../services/api';

vi.mock('../services/api', () => ({
  fetchClusterProgressRows: vi.fn(),
  fetchClusterProgress: vi.fn(),
  fetchPracticedPositions: vi.fn(),
  fetchPositionProgress: vi.fn(),
  fetchPuzzles: vi.fn(),
}));

const row: ClusterProgressRow = {
  clusterId: 'c-1', clusterType: 'DYNAMIC', rank: 2, headlineBand: 'BLUNDER', rateBefore: 66.6667, rateNow: 20,
  trend: 'IMPROVING', gamesBefore: 10, gamesAfter: 8, evaluatedOccurrences: 3, unevaluatedOccurrences: 9,
};
const position: PracticedPosition = {
  positionId: 'p-1', playerColor: 'BLACK', fen: '8/8/8/8/8/8/8/8 b - - 0 1', headlineBand: 'BLUNDER',
  rateBefore: 33.3333, rateNow: null, trend: 'INSUFFICIENT_DATA', gamesBefore: 1, gamesAfter: 0,
};
const session = {
  sessionStatus: 'authenticated' as const,
  accountStatus: 'connected' as const,
  connectedAccount: { id: 'account-1' },
  retryAccountLoad: vi.fn(),
};
const props = { session, onNavigateTab: vi.fn(), onPractise: vi.fn() };

describe('ProgressView', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.fetchClusterProgressRows).mockResolvedValue([row]);
    vi.mocked(api.fetchPracticedPositions).mockResolvedValue([position]);
  });

  it.each([
    ['unauthenticated', 'unconnected', 'Sign in to see your progress.'],
    ['authenticated', 'unconnected', 'Connect your Chess.com account on the Import page to see your progress.'],
  ] as const)('sends no progress request when %s / %s', (sessionStatus, accountStatus, line) => {
    render(<ProgressView {...props} session={{ ...session, sessionStatus, accountStatus, connectedAccount: undefined }} />);

    expect(screen.getByText(line)).toBeInTheDocument();
    expect(api.fetchClusterProgressRows).not.toHaveBeenCalled();
    expect(api.fetchPracticedPositions).not.toHaveBeenCalled();
  });

  it('links a guest to sign-in and registration that return to Progress', () => {
    const guest = { ...session, sessionStatus: 'unauthenticated' as const, connectedAccount: undefined };
    render(<ProgressView {...props} session={guest} />);

    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login?next=%2F%23progress');
    expect(screen.getByRole('link', { name: 'Register' })).toHaveAttribute('href', '/register?next=%2F%23progress');
  });

  it('writes whole percents for a weakness, one decimal for a position, and the not-analysed line', async () => {
    render(<ProgressView {...props} />);

    const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
    expect(weakness).toHaveTextContent('Blunder rate 67% → 20%');
    expect(weakness).toHaveTextContent('18 games');
    expect(weakness).toHaveTextContent('9 of 12 not analysed yet');
    const exact = within(screen.getByRole('region', { name: 'Exact positions' }));
    expect(exact.getByText('Blunder rate 33.3% → —')).toBeInTheDocument();
    expect(exact.getByText('Too early to tell')).toBeInTheDocument();
    expect(exact.queryByText(/not analysed/)).not.toBeInTheDocument();
  });

  it('shows only the not-analysed line when nothing is analysed', async () => {
    vi.mocked(api.fetchClusterProgressRows).mockResolvedValue([{
      ...row, headlineBand: null, rateBefore: null, rateNow: null, trend: 'INSUFFICIENT_DATA',
      gamesBefore: 0, gamesAfter: 0, evaluatedOccurrences: 0, unevaluatedOccurrences: 12,
    }]);
    render(<ProgressView {...props} />);

    const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
    expect(within(weakness).getAllByRole('button')[0].textContent).toBe('Dynamic weakness 212 of 12 not analysed yet');
  });

  it('opens an exact position at the lower bound of its headline band', async () => {
    vi.mocked(api.fetchPositionProgress).mockReturnValue(new Promise(() => {}));
    render(<ProgressView {...props} />);

    fireEvent.click(within(await screen.findByRole('region', { name: 'Exact positions' })).getAllByRole('button')[0]);

    expect(api.fetchPositionProgress).toHaveBeenCalledWith('p-1', 'BLACK', 'account-1', 1.5);
    expect(screen.getByRole('button', { name: 'Back to Progress' })).toBeInTheDocument();
  });

  it('graphs a weakness from its intervals, skipping an unanalysed latest one, with the server trend', async () => {
    const point = { inaccuracyRate: 0, mistakeRate: 0, blunderRate: 50, playedWellRate: 50, evaluatedOccurrences: 4, games: 4 };
    vi.mocked(api.fetchClusterProgress).mockResolvedValue({
      clusterId: 'c-1',
      baseline: { ...point, startedAt: '2026-01-01T00:00:00Z' },
      points: [
        { ...point, blunderRate: 25, playedWellRate: 75, startedAt: '2026-02-01T00:00:00Z' },
        {
          startedAt: '2026-03-01T00:00:00Z', inaccuracyRate: null, mistakeRate: null, blunderRate: null,
          playedWellRate: null, evaluatedOccurrences: 0, games: 0,
        },
      ],
      currentIntervalState: 'OPEN_AWAITING_EVIDENCE',
      undatedExcluded: 0,
    });
    render(<ProgressView {...props} />);

    fireEvent.click(within((await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement).getAllByRole('button')[0]);

    expect(await screen.findByText('Blunder rate 67% → 20%. Improving.')).toBeInTheDocument();
    expect(screen.getByTestId('progress-chart')).toBeInTheDocument();
    expect(screen.getAllByTestId('progress-point-blunder-rate')).toHaveLength(2);
    expect(within(screen.getByRole('region', { name: 'Latest measured interval' })).getByText('25%')).toBeInTheDocument();
  });

  it("names an exact position's graph after the row's band, not always Mistake", async () => {
    vi.mocked(api.fetchPositionProgress).mockResolvedValue({
      positionId: 'p-1',
      playerColor: 'BLACK',
      baseline: { occurredAt: '2026-01-01T00:00:00Z', mistakeRate: 20, winRate: 50, sourceEncounterCount: 5 },
      points: [{ checkpointId: 'k-1', occurredAt: '2026-02-01T00:00:00Z', mistakeRate: 10, winRate: 50, attempts: 1, open: true }],
      currentIntervalState: 'MEASURED_OPEN',
      excludedUndatedEncounters: 1,
      mistakeRateChange: -50,
      winRateChange: 0,
      assessment: 'Better.',
    });
    render(<ProgressView {...props} />);

    fireEvent.click(within(await screen.findByRole('region', { name: 'Exact positions' })).getAllByRole('button')[0]);

    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByText('Better.');
    expect(dialog.getByText('Blunder-rate change')).toBeInTheDocument();
    expect(dialog.queryByText(/mistake[ -]rate(?! is)/i, { ignore: 'title, desc, .sr-only' })).not.toBeInTheDocument();
    expect(dialog.getByText('1 undated encounter excluded because game date is unavailable.')).toBeInTheDocument();
  });

  it('says why a weakness with only undated games has no rate', async () => {
    vi.mocked(api.fetchClusterProgressRows).mockResolvedValue([{
      ...row, headlineBand: null, rateBefore: null, rateNow: null, evaluatedOccurrences: 0,
      unevaluatedOccurrences: 0,
    }]);
    render(<ProgressView {...props} />);

    const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
    expect(weakness).toHaveTextContent('No dated games to measure yet');
  });

  const point = { inaccuracyRate: 0, mistakeRate: 0, blunderRate: 100 / 3, playedWellRate: 200 / 3, evaluatedOccurrences: 3, games: 3 };
  const unanalysed = {
    inaccuracyRate: null, mistakeRate: null, blunderRate: null, playedWellRate: null, evaluatedOccurrences: 0, games: 0,
  };

  async function openWeakness() {
    render(<ProgressView {...props} />);
    fireEvent.click(within((await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement).getAllByRole('button')[0]);
  }

  it('says an unanalysed baseline is not analysed, and numbers the measured intervals from 1 in whole percents', async () => {
    vi.mocked(api.fetchClusterProgress).mockResolvedValue({
      clusterId: 'c-1',
      baseline: { ...unanalysed, startedAt: '2026-01-01T00:00:00Z' },
      points: [{ ...unanalysed, startedAt: '2026-02-01T00:00:00Z' }, { ...point, startedAt: '2026-03-01T00:00:00Z' }],
      currentIntervalState: 'MEASURED_OPEN',
      undatedExcluded: 0,
    });
    await openWeakness();

    expect(await screen.findByText('The games before practising are not analysed yet.')).toBeInTheDocument();
    expect(screen.getByTestId('progress-interval-label-interval-1')).toHaveTextContent(/^Interval 1 ·/);
    const tooltips = screen.getByTestId('progress-point-blunder-rate').textContent;
    expect(tooltips).toContain('blunder rate 33%');
  });

  it("reads the list again on leaving a weakness graph that failed, as a rebuild may have replaced it", async () => {
    vi.mocked(api.fetchClusterProgress).mockRejectedValue(new Error('404'));
    await openWeakness();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Progress' }));

    await screen.findByText('Dynamic weakness 2');
    expect(api.fetchClusterProgressRows).toHaveBeenCalledTimes(2);
  });

  it('says why an exact position with only undated games has no rate', async () => {
    vi.mocked(api.fetchPracticedPositions).mockResolvedValue([{ ...position, rateBefore: null, gamesBefore: 0 }]);
    render(<ProgressView {...props} />);

    const exact = within(await screen.findByRole('region', { name: 'Exact positions' }));
    expect(exact.getByText('No dated games to measure yet')).toBeInTheDocument();
  });

  it('goes straight back to the list from a graph that is still loading', async () => {
    vi.mocked(api.fetchClusterProgress).mockReturnValue(new Promise(() => {}));
    await openWeakness();

    fireEvent.click(await screen.findByRole('button', { name: 'Back to Progress' }));

    expect(screen.getByText('Dynamic weakness 2')).toBeInTheDocument();
    await Promise.resolve();
    expect(api.fetchClusterProgressRows).toHaveBeenCalledTimes(1);
  });

  it('keeps the rows on screen when the re-read after a failed graph fails too', async () => {
    vi.mocked(api.fetchClusterProgress).mockRejectedValue(new Error('offline'));
    await openWeakness();
    await screen.findByRole('button', { name: 'Retry' });
    vi.mocked(api.fetchClusterProgressRows).mockRejectedValue(new Error('offline'));

    fireEvent.click(screen.getByRole('button', { name: 'Back to Progress' }));

    await waitFor(() => expect(api.fetchClusterProgressRows).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.getByText('Dynamic weakness 2')).toBeInTheDocument();
  });

  describe('Practise on each row (PO-DEC-30, #956)', () => {
    const queued = (puzzleId: string) => ({
      puzzleId, positionId: puzzleId, fen: position.fen, playerColor: 'BLACK' as const, targetMove: 'Kd4', openingTitle: puzzleId,
      acceptableMoves: [], movesPlayed: [], priority: 1, timesReached: 5, mistakeCount: 2, mistakeRate: 40,
    });

    it('opens the weakness alone, as the Library does', async () => {
      const onPractise = vi.fn();
      vi.mocked(api.fetchPuzzles).mockResolvedValue([queued('a'), queued('b')]);
      render(<ProgressView {...props} onPractise={onPractise} />);

      const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
      fireEvent.click(within(weakness).getByRole('button', { name: 'Practise' }));

      await waitFor(() => expect(onPractise).toHaveBeenCalledWith(queued('a'), [queued('a'), queued('b')], true));
      expect(api.fetchPuzzles).toHaveBeenCalledWith('account-1', { clusterId: 'c-1' });
    });

    it('says so when the weakness has nothing to practise', async () => {
      const onPractise = vi.fn();
      vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
      render(<ProgressView {...props} onPractise={onPractise} />);

      const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
      fireEvent.click(within(weakness).getByRole('button', { name: 'Practise' }));

      expect(await screen.findByText('No verified engine solutions available to practice for this cluster.')).toBeInTheDocument();
      expect(onPractise).not.toHaveBeenCalled();
    });

    it('says when the weakness was rebuilt, and reads the rows again', async () => {
      vi.mocked(api.fetchPuzzles).mockRejectedValue(new Error('CLUSTER_SUPERSEDED'));
      render(<ProgressView {...props} />);

      const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
      fireEvent.click(within(weakness).getByRole('button', { name: 'Practise' }));

      expect(await screen.findByText('These clusters were rebuilt.')).toBeInTheDocument();
      await waitFor(() => expect(api.fetchClusterProgressRows).toHaveBeenCalledTimes(2));
    });

    it('says so when practice cannot be opened, and opens it once for a double click', async () => {
      const onPractise = vi.fn();
      let fail!: (error: Error) => void;
      vi.mocked(api.fetchPuzzles).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
      render(<ProgressView {...props} onPractise={onPractise} />);

      const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
      fireEvent.click(within(weakness).getByRole('button', { name: 'Practise' }));
      fireEvent.click(within(weakness).getByRole('button', { name: 'Practise' }));
      await act(async () => fail(new Error('HTTP 500')));

      expect(await screen.findByText("We couldn't open practice for this weakness. Please try again.")).toBeInTheDocument();
      expect(api.fetchPuzzles).toHaveBeenCalledTimes(1);
    });

    it('does not open practice once you have left Progress (#956)', async () => {
      const onPractise = vi.fn();
      let answer!: (queue: Awaited<ReturnType<typeof api.fetchPuzzles>>) => void;
      vi.mocked(api.fetchPuzzles).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      const { unmount } = render(<ProgressView {...props} onPractise={onPractise} />);

      const weakness = (await screen.findByText('Dynamic weakness 2')).closest('li') as HTMLElement;
      fireEvent.click(within(weakness).getByRole('button', { name: 'Practise' }));
      unmount();
      await act(async () => answer([queued('a')]));

      expect(onPractise).not.toHaveBeenCalled();
    });

    it('opens an exact position on its own, judged by the evaluation service', async () => {
      const onPractise = vi.fn();
      render(<ProgressView {...props} onPractise={onPractise} />);

      const exact = within(await screen.findByRole('region', { name: 'Exact positions' }));
      fireEvent.click(exact.getByRole('button', { name: 'Practise' }));

      const opened = expect.objectContaining({ positionId: 'p-1', fen: position.fen, playerColor: 'BLACK', targetMove: '', practised: true });
      expect(onPractise).toHaveBeenCalledWith(opened, [opened], false);
      expect(api.fetchPuzzles).not.toHaveBeenCalled();
    });
  });
});
