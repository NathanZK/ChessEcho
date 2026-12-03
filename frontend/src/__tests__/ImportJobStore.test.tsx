import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ImportGamesView } from '../components/ImportGamesView';
import * as api from '../services/api';

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    startImportJob: vi.fn(),
    pollJobStatus: vi.fn(),
    triggerAnalysis: vi.fn(),
    fetchSimilarityPreparation: vi.fn(() => Promise.resolve({ state: 'READY', preparedPositions: 0, totalPositions: 0 })),
  };
});

const monthPickerRenders: string[] = [];

vi.mock('../components/MonthPicker', () => ({
  MonthPicker: (props: { label: string; value: string; onChange: (value: string) => void }) => {
    monthPickerRenders.push(props.label);
    return <div data-testid="mock-month-picker" />;
  },
}));

/**
 * Structural view of the not-yet-existing store module (plan §5.1). Declaring the
 * shape locally keeps the contract explicit without importing a module that the
 * production phase has not created yet.
 */
type BrowserStoreLike<T> = {
  getSnapshot: () => T;
  getServerSnapshot: () => T;
  subscribe: (listener: () => void) => () => void;
  set: (value: T) => void;
  invalidate: () => void;
};

type BrowserStoresModule = {
  activeJobStore: BrowserStoreLike<api.JobStatusResponse | null>;
};

const loadBrowserStores = (): Promise<BrowserStoresModule> =>
  vi.importActual<BrowserStoresModule>('../utils/browserStores');

/**
 * Issue 98 — persisted import-job restore guards (plan §7.4, T24–T27).
 *
 * `ImportGamesView` renders exactly two `MonthPicker` instances, so the mocked
 * render tally divided by two is the number of committed renders.
 */
describe('Issue 98 — import job restore and polling', () => {
  const completedJob: api.JobStatusResponse = {
    jobId: 'job-restored-1',
    status: 'COMPLETED',
    gamesImported: 120,
    gamesSkipped: 5,
  };

  const committedRenders = () => monthPickerRenders.length / 2;

  beforeEach(() => {
    localStorage.clear();
    monthPickerRenders.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T24 — a persisted job is restored in the first committed render and dropped once the user is gone', () => {
    localStorage.setItem('chessecho_username', 'hikaru');
    localStorage.setItem('chessecho_active_job', JSON.stringify(completedJob));

    const view = render(<ImportGamesView connectedUsername="hikaru" />);

    expect(screen.getByText(/Import Progress/i)).toBeInTheDocument();
    expect(screen.getByText('Import finished')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();
    expect(committedRenders()).toBe(1);

    view.unmount();
    localStorage.removeItem('chessecho_username');
    monthPickerRenders.length = 0;

    render(<ImportGamesView />);

    expect(screen.getByText(/No import yet\./i)).toBeInTheDocument();
    expect(localStorage.getItem('chessecho_active_job')).toBeNull();
  });

  it('T25 — malformed job JSON yields no active job and the stored value is left in place', async () => {
    const malformed = '{ "jobId": "job-broken"';
    localStorage.setItem('chessecho_username', 'hikaru');
    localStorage.setItem('chessecho_active_job', malformed);

    render(<ImportGamesView connectedUsername="hikaru" />);

    expect(screen.getByText(/No import yet\./i)).toBeInTheDocument();
    expect(localStorage.getItem('chessecho_active_job')).toBe(malformed);

    const { activeJobStore } = await loadBrowserStores();

    expect(activeJobStore.getSnapshot()).toBeNull();
    expect(localStorage.getItem('chessecho_active_job')).toBe(malformed);
  });

  it('T26 — the connectedUsername prop overwrites the input, and local edits survive until it changes again', () => {
    const { rerender } = render(<ImportGamesView connectedUsername="hikaru" />);

    const usernameInput = screen.getByPlaceholderText(/e\.g\. Hikaru/i) as HTMLInputElement;
    expect(usernameInput.value).toBe('hikaru');

    fireEvent.change(usernameInput, { target: { value: 'locally-edited' } });
    expect(usernameInput.value).toBe('locally-edited');

    rerender(<ImportGamesView connectedUsername="hikaru" />);
    expect(usernameInput.value).toBe('locally-edited');

    rerender(<ImportGamesView connectedUsername="magnuscarlsen" />);
    expect(usernameInput.value).toBe('magnuscarlsen');
  });

  it('T27 — polling keeps its 2 s cadence, reports status, and a 404 clears the job', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const processingJob: api.JobStatusResponse = {
      jobId: 'job-polled-1',
      status: 'PROCESSING',
      gamesImported: 0,
      gamesSkipped: 0,
    };
    localStorage.setItem('chessecho_username', 'player1');
    localStorage.setItem('chessecho_active_job', JSON.stringify(processingJob));

    const onJobStatusUpdate = vi.fn();

    vi.mocked(api.pollJobStatus).mockResolvedValueOnce({
      ...processingJob,
      gamesImported: 42,
    });

    render(<ImportGamesView connectedUsername="player1" onJobStatusUpdate={onJobStatusUpdate} />);

    expect(screen.getByText(/Import Progress/i)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
    expect(api.pollJobStatus).toHaveBeenCalledWith('job-polled-1');
    expect(onJobStatusUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'job-polled-1', gamesImported: 42 })
    );

    vi.mocked(api.pollJobStatus).mockRejectedValue(new Error('Failed to poll job status: 404'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(screen.getByText(/Previous import job is no longer available/i)).toBeInTheDocument();
    expect(screen.getByText(/No import yet\./i)).toBeInTheDocument();
    expect(localStorage.getItem('chessecho_active_job')).toBeNull();
    expect(onJobStatusUpdate).toHaveBeenCalledWith(null);

    const pollCount = vi.mocked(api.pollJobStatus).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(vi.mocked(api.pollJobStatus).mock.calls.length).toBe(pollCount);

    vi.useRealTimers();
  });

  it('keeps polling through analysis and stops when analysis becomes terminal', async () => {
    vi.useFakeTimers();
    const processingJob: api.JobStatusResponse = {
      jobId: 'job-analysis-1',
      status: 'PROCESSING',
      gamesImported: 10,
      gamesSkipped: 0,
    };
    localStorage.setItem('chessecho_username', 'player1');
    localStorage.setItem('chessecho_active_job', JSON.stringify(processingJob));

    vi.mocked(api.pollJobStatus)
      .mockResolvedValueOnce({
        ...processingJob,
        status: 'COMPLETED',
        gamesImported: 20,
        analysisStatus: 'ANALYZING',
      })
      .mockResolvedValueOnce({
        ...processingJob,
        status: 'COMPLETED',
        gamesImported: 20,
        analysisStatus: 'ANALYZING',
      })
      .mockResolvedValueOnce({
        ...processingJob,
        status: 'COMPLETED',
        gamesImported: 20,
        analysisStatus: 'COMPLETED',
      });

    render(<ImportGamesView connectedUsername="player1" />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(api.pollJobStatus).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(api.pollJobStatus).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(api.pollJobStatus).toHaveBeenCalledTimes(3);
  });

  it('resumes polling a persisted completed import while analysis is running', async () => {
    vi.useFakeTimers();
    const analyzingJob = {
      jobId: 'job-analysis-resume',
      status: 'COMPLETED' as const,
      gamesImported: 120,
      gamesSkipped: 5,
      analysisStatus: 'ANALYZING' as const,
    };
    localStorage.setItem('chessecho_username', 'hikaru');
    localStorage.setItem('chessecho_active_job', JSON.stringify(analyzingJob));
    vi.mocked(api.pollJobStatus).mockResolvedValue({
      ...analyzingJob,
      analysisStatus: 'COMPLETED',
    });

    render(<ImportGamesView connectedUsername="hikaru" />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
    expect(api.pollJobStatus).toHaveBeenCalledWith('job-analysis-resume');
  });

  it('notifies import completion exactly once while analysis polling continues', async () => {
    vi.useFakeTimers();
    const processingJob: api.JobStatusResponse = {
      jobId: 'job-exactly-once',
      status: 'PROCESSING',
      gamesImported: 0,
      gamesSkipped: 0,
    };
    localStorage.setItem('chessecho_username', 'newplayer');
    localStorage.setItem('chessecho_active_job', JSON.stringify(processingJob));
    const onImportStarted = vi.fn();

    vi.mocked(api.pollJobStatus)
      .mockResolvedValueOnce({
        ...processingJob,
        status: 'COMPLETED',
        gamesImported: 42,
        analysisStatus: 'ANALYZING',
      })
      .mockResolvedValueOnce({
        ...processingJob,
        status: 'COMPLETED',
        gamesImported: 42,
        analysisStatus: 'ANALYZING',
      })
      .mockResolvedValueOnce({
        ...processingJob,
        status: 'COMPLETED',
        gamesImported: 42,
        analysisStatus: 'COMPLETED',
      });

    render(
      <ImportGamesView
        connectedUsername="newplayer"
        onImportStarted={onImportStarted}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(onImportStarted).toHaveBeenCalledTimes(1);
    expect(onImportStarted).toHaveBeenCalledWith('newplayer');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(onImportStarted).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(onImportStarted).toHaveBeenCalledTimes(1);
  });

  it('notifies import completion once for a legacy response without analysisStatus', async () => {
    vi.useFakeTimers();
    const processingJob: api.JobStatusResponse = {
      jobId: 'job-legacy-completion',
      status: 'PROCESSING',
      gamesImported: 10,
      gamesSkipped: 0,
    };
    localStorage.setItem('chessecho_username', 'legacyplayer');
    localStorage.setItem('chessecho_active_job', JSON.stringify(processingJob));
    const onImportStarted = vi.fn();
    vi.mocked(api.pollJobStatus).mockResolvedValueOnce({
      ...processingJob,
      status: 'COMPLETED',
      gamesImported: 42,
    });

    render(
      <ImportGamesView
        connectedUsername="legacyplayer"
        onImportStarted={onImportStarted}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(onImportStarted).toHaveBeenCalledTimes(1);
    expect(onImportStarted).toHaveBeenCalledWith('legacyplayer');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(onImportStarted).toHaveBeenCalledTimes(1);
    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
  });

  it('does not repeat completion notification after reload during analysis', async () => {
    vi.useFakeTimers();
    const analyzingJob = {
      jobId: 'job-reloaded-analysis',
      status: 'COMPLETED' as const,
      gamesImported: 42,
      gamesSkipped: 0,
      analysisStatus: 'ANALYZING' as const,
    };
    localStorage.setItem('chessecho_username', 'reloadedplayer');
    localStorage.setItem('chessecho_active_job', JSON.stringify(analyzingJob));
    const onImportStarted = vi.fn();
    vi.mocked(api.pollJobStatus).mockResolvedValueOnce({
      ...analyzingJob,
      analysisStatus: 'COMPLETED',
    });

    render(
      <ImportGamesView
        connectedUsername="reloadedplayer"
        onImportStarted={onImportStarted}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
    expect(onImportStarted).not.toHaveBeenCalled();
  });

  it('shows import outcomes without rendering the raw processed count', () => {
    const job = {
      jobId: 'job-unknown-total',
      status: 'PROCESSING' as const,
      gamesImported: 1200,
      gamesSkipped: 200,
      gamesProcessed: 1470,
      analysisStatus: 'NOT_STARTED' as const,
    };
    localStorage.setItem('chessecho_username', 'hikaru');
    localStorage.setItem('chessecho_active_job', JSON.stringify(job));

    render(<ImportGamesView connectedUsername="hikaru" />);

    const importedLabel = screen.getByText(/^Imported$/i);
    const skippedLabel = screen.getByText(/^Already imported$/i);
    expect(importedLabel.nextElementSibling).toHaveTextContent('1,200');
    expect(skippedLabel.nextElementSibling).toHaveTextContent('200');
    expect(screen.queryByText('1,470')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Processed$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Games scanned$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Imported 1,?200 games$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Filtered$/i)).not.toBeInTheDocument();
  });

  it('keeps "Fetch weaknesses" available while clearly distinguishing incomplete analysis', async () => {
    const analyzingJob = {
      jobId: 'job-analysis-ui',
      status: 'COMPLETED' as const,
      gamesImported: 120,
      gamesSkipped: 5,
      analysisStatus: 'ANALYZING' as const,
    };
    localStorage.setItem('chessecho_username', 'hikaru');
    localStorage.setItem('chessecho_active_job', JSON.stringify(analyzingJob));
    const { activeJobStore } = await loadBrowserStores();
    const onNavigateTab = vi.fn();

    render(<ImportGamesView connectedUsername="hikaru" onNavigateTab={onNavigateTab} />);

    expect(screen.getByText(/Import finished/i)).toBeInTheDocument();
    expect(screen.getByText(/Candidate positions are being analyzed/i)).toBeInTheDocument();
    expect(screen.queryByText(/Analysis complete/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fetch weaknesses' }));
    expect(onNavigateTab).toHaveBeenLastCalledWith('weaknesses');

    act(() => {
      activeJobStore.set({ ...analyzingJob, analysisStatus: 'COMPLETED' });
    });
    expect(screen.getByText(/Analysis complete/i)).toBeInTheDocument();
    expect(screen.queryByText(/Candidate positions are being analyzed/i)).not.toBeInTheDocument();

    act(() => {
      activeJobStore.set({
        ...analyzingJob,
        analysisStatus: 'FAILED',
      });
    });
    expect(screen.getByText(/Analysis failed/i)).toBeInTheDocument();
    expect(screen.getByText(/Import finished/i)).toBeInTheDocument();
    expect(screen.queryByText(/Analysis complete/i)).not.toBeInTheDocument();
  });
});

describe('Issue 803 — on-demand engine analysis trigger', () => {
  const importedJob: api.JobStatusResponse = {
    jobId: 'job-trigger-1',
    status: 'COMPLETED',
    gamesImported: 30,
    gamesSkipped: 2,
    analysisStatus: 'NOT_STARTED',
  };

  const renderWithJob = (job: api.JobStatusResponse) => {
    localStorage.setItem('chessecho_username', 'hikaru');
    localStorage.setItem('chessecho_active_job', JSON.stringify(job));
    return render(<ImportGamesView connectedUsername="hikaru" />);
  };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['NOT_STARTED', /Analyze imported positions/i],
    [undefined, /Analyze imported positions/i],
    ['FAILED', /Retry analysis/i],
  ] as const)('offers the trigger button when analysisStatus is %s', (analysisStatus, name) => {
    renderWithJob({ ...importedJob, analysisStatus });

    expect(screen.getByRole('button', { name })).toBeEnabled();
  });

  it.each(['ANALYZING', 'COMPLETED'] as const)('hides the trigger button when analysisStatus is %s', (analysisStatus) => {
    renderWithJob({ ...importedJob, analysisStatus });

    expect(screen.queryByRole('button', { name: /Analyze imported positions/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry analysis/i })).not.toBeInTheDocument();
  });

  it('does not claim analysis runs continuously in the background before it is started', () => {
    renderWithJob(importedJob);

    expect(screen.queryByText(/continuously analyzing/i)).not.toBeInTheDocument();
    expect(screen.getByText(/analysis\s+runs when you start it/i)).toBeInTheDocument();
  });

  it('sends a single trigger request on double click and disables the button while in flight', async () => {
    let resolveTrigger: (value: api.JobStatusResponse) => void = () => undefined;
    vi.mocked(api.triggerAnalysis).mockReturnValue(
      new Promise((resolve) => {
        resolveTrigger = resolve;
      })
    );
    renderWithJob(importedJob);

    const button = screen.getByRole('button', { name: /Analyze imported positions/i });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(api.triggerAnalysis).toHaveBeenCalledTimes(1);
    expect(api.triggerAnalysis).toHaveBeenCalledWith('job-trigger-1');
    expect(button).toBeDisabled();

    await act(async () => {
      resolveTrigger({ ...importedJob, analysisStatus: 'ANALYZING' });
    });
  });

  it('marks the job ANALYZING after a 202 and resumes polling job status', async () => {
    vi.useFakeTimers();
    vi.mocked(api.triggerAnalysis).mockResolvedValue({ ...importedJob, analysisStatus: 'ANALYZING' });
    vi.mocked(api.pollJobStatus).mockResolvedValue({ ...importedJob, analysisStatus: 'ANALYZING' });
    renderWithJob(importedJob);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(api.pollJobStatus).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze imported positions/i }));
    });

    expect(screen.getByText(/analysis active in background/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Analyze imported positions/i })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('chessecho_active_job') ?? '{}').analysisStatus).toBe('ANALYZING');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
    expect(api.pollJobStatus).toHaveBeenCalledWith('job-trigger-1');
  });

  it('shows an error and re-enables the button when the trigger is rejected', async () => {
    vi.mocked(api.triggerAnalysis).mockRejectedValue(new Error('ANALYSIS_NOT_TRIGGERABLE'));
    renderWithJob({ ...importedJob, analysisStatus: 'FAILED' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Retry analysis/i }));
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/analysis can't be started/i);
    expect(screen.getByRole('button', { name: /Retry analysis/i })).toBeEnabled();
  });
});

describe('Issue 864 — import polling stays bounded and current', () => {
  const processingJob: api.JobStatusResponse = {
    jobId: 'job-864',
    status: 'PROCESSING',
    gamesImported: 0,
    gamesSkipped: 0,
  };

  const deferred = () => {
    let resolve: (value: api.JobStatusResponse) => void = () => {};
    const promise = new Promise<api.JobStatusResponse>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  beforeEach(async () => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(api.pollJobStatus).mockReset();
    localStorage.setItem('chessecho_username', 'player1');
    (await loadBrowserStores()).activeJobStore.set(processingJob);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('never has two status requests in flight while a slow response is pending', async () => {
    vi.mocked(api.pollJobStatus).mockImplementation(() => new Promise(() => {}));

    render(<ImportGamesView connectedUsername="player1" />);
    await advance(10000);

    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
  });

  it('ignores a response that lands after unmount', async () => {
    const slow = deferred();
    vi.mocked(api.pollJobStatus).mockReturnValueOnce(slow.promise);
    const onJobStatusUpdate = vi.fn();

    const view = render(
      <ImportGamesView connectedUsername="player1" onJobStatusUpdate={onJobStatusUpdate} />
    );
    await advance(2000);
    view.unmount();

    await act(async () => {
      slow.resolve({ ...processingJob, status: 'COMPLETED', gamesImported: 9 });
    });

    expect(onJobStatusUpdate).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('chessecho_active_job') ?? '{}').status).toBe('PROCESSING');
  });

  it('ignores a response that lands after the account is disconnected', async () => {
    const slow = deferred();
    vi.mocked(api.pollJobStatus).mockReturnValueOnce(slow.promise);

    const signedIn = { sessionStatus: 'authenticated' as const };
    const view = render(<ImportGamesView {...signedIn} accountStatus="connected" connectedAccountId="acc-A" />);
    await advance(2000);
    view.rerender(<ImportGamesView {...signedIn} accountStatus="unconnected" />);
    expect(screen.getByText(/No import yet\./i)).toBeInTheDocument();

    await act(async () => {
      slow.resolve({ ...processingJob, gamesImported: 7 });
    });
    await advance(6000);

    expect(screen.getByText(/No import yet\./i)).toBeInTheDocument();
    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
  });

  it('does not keep polling the previous account job after switching account A to B', async () => {
    const slow = deferred();
    vi.mocked(api.pollJobStatus).mockReturnValueOnce(slow.promise);
    const { activeJobStore } = await loadBrowserStores();

    const view = render(<ImportGamesView connectedUsername="player1" connectedAccountId="acc-A" />);
    await advance(2000);
    // page.tsx clears the active job when the active account id changes.
    act(() => {
      activeJobStore.set(null);
    });
    view.rerender(<ImportGamesView connectedUsername="player2" connectedAccountId="acc-B" />);

    await act(async () => {
      slow.resolve({ ...processingJob, gamesImported: 3 });
    });
    await advance(6000);

    expect(screen.getByText(/No import yet\./i)).toBeInTheDocument();
    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
  });

  it('backs off but never stops while checks fail, and says so more plainly after a minute', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.pollJobStatus).mockRejectedValue(new Error('Failed to poll job status: 503'));

    render(<ImportGamesView connectedUsername="player1" />);
    await advance(14000);

    // 2 s, 4 s later, then 8 s later.
    expect(api.pollJobStatus).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument();

    await advance(60000);
    expect(screen.getByText("Can't reach ChessProbe right now")).toBeInTheDocument();
    const calls = vi.mocked(api.pollJobStatus).mock.calls.length;

    vi.mocked(api.pollJobStatus).mockResolvedValue({ ...processingJob, gamesImported: 7 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(api.pollJobStatus).toHaveBeenCalledTimes(calls + 1);
    expect(screen.queryByText("Can't reach ChessProbe right now")).not.toBeInTheDocument();
    expect(screen.queryByText('Reconnecting…')).not.toBeInTheDocument();
  });

  it('disables Start while a start request is in flight', async () => {
    const { activeJobStore } = await loadBrowserStores();
    act(() => activeJobStore.set(null));
    vi.mocked(api.startImportJob).mockReturnValue(new Promise(() => {}));
    render(<ImportGamesView connectedUsername="player1" />);
    const start = screen.getByRole('button', { name: 'Start Import' });

    fireEvent.click(start);
    fireEvent.click(start);

    expect(api.startImportJob).toHaveBeenCalledTimes(1);
    expect(start).toBeDisabled();
  });

  it('reads the preparation again while it has not started yet', async () => {
    vi.mocked(api.fetchSimilarityPreparation)
      .mockResolvedValueOnce({ state: 'NOT_STARTED', preparedPositions: 0, totalPositions: 300 })
      .mockResolvedValue({ state: 'RUNNING', preparedPositions: 120, totalPositions: 300 });
    const { activeJobStore } = await loadBrowserStores();
    activeJobStore.set({ ...processingJob, status: 'COMPLETED' });

    render(<ImportGamesView connectedUsername="player1" />);
    await advance(3000);

    expect(screen.getByText(/120 of 300 positions/)).toBeInTheDocument();
  });

  it('keeps what the start said about an adopted import across status checks', async () => {
    const adopted = { ...processingJob, adopted: true, fromDate: '2020-01', toDate: '2020-03' };
    const { activeJobStore } = await loadBrowserStores();
    activeJobStore.set(adopted);
    vi.mocked(api.pollJobStatus).mockResolvedValue(processingJob);

    render(<ImportGamesView connectedUsername="player1" />);
    await advance(2000);

    expect(screen.getByText(/already running \(from Jan 2020 to Mar 2020\)/)).toBeInTheDocument();
  });

  it('does not restart polling when the username input changes', async () => {
    vi.mocked(api.pollJobStatus).mockResolvedValue(processingJob);

    render(<ImportGamesView connectedUsername="player1" />);
    await advance(1500);
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Hikaru/i), { target: { value: 'player1x' } });
    await advance(500);

    expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
  });
});
