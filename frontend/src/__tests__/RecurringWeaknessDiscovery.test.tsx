import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WeaknessesList } from '../components/WeaknessesList';
import * as api from '../services/api';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    fetchWeaknesses: vi.fn().mockResolvedValue([]),
    fetchRecurringWeaknesses: vi.fn().mockResolvedValue([]),
    triggerRecurringDiscovery: vi.fn(),
    getRecurringDiscoveryJobStatus: vi.fn(),
    cancelRecurringDiscoveryJob: vi.fn(),
  };
});

describe('Recurring Weakness Discovery & Polling (#735)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const defaultProps = {
    mode: 'library' as const,
    accountId: 'test-account-uuid',
    username: 'magnus',
    onSelectPractice: vi.fn(),
  };

  it('renders "Find Recurring Weaknesses" action button in the toolbar', async () => {
    render(<WeaknessesList {...defaultProps} />);

    const findBtn = screen.getByRole('button', { name: /Find Recurring Weaknesses/i });
    expect(findBtn).toBeInTheDocument();
  });

  it('displays connection prompt when attempting discovery without a connected account', async () => {
    render(<WeaknessesList {...defaultProps} accountId={undefined} username={undefined} />);

    const findBtn = screen.getByRole('button', { name: /Find Recurring Weaknesses/i });
    fireEvent.click(findBtn);

    expect(screen.getByRole('heading', { name: 'Connect Account' })).toBeInTheDocument();
  });

  it('lets an unauthenticated guest start discovery by username, poll with its token, and cancel it (#832)', async () => {
    const guestJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'guest-job-1',
      accountId: 'guest-account-uuid',
      status: 'PROCESSING',
      progressPercent: 10,
      stage: 'EVALUATION',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
      guestAccessToken: 'guest-secret',
    };
    const polledJob = { ...guestJob, progressPercent: 40, guestAccessToken: undefined };
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(guestJob);
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockResolvedValue(polledJob);
    vi.mocked(api.cancelRecurringDiscoveryJob).mockResolvedValueOnce({
      ...polledJob,
      status: 'CANCELLED',
      stage: 'CANCELLED',
    });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<WeaknessesList {...defaultProps} accountId={undefined} username="magnus" sessionStatus="unauthenticated" />);

      fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
      expect(screen.queryByRole('heading', { name: 'Connect Account' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));

      await waitFor(() => {
        expect(api.triggerRecurringDiscovery).toHaveBeenCalledWith(
          expect.objectContaining({ accountId: undefined, username: 'magnus' })
        );
      });
      const cancelBtn = await screen.findByRole('button', { name: /Cancel Discovery/i });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledWith('guest-job-1', 'guest-secret');

      fireEvent.click(cancelBtn);
      await waitFor(() => {
        expect(api.cancelRecurringDiscoveryJob).toHaveBeenCalledWith('guest-job-1', 'guest-secret');
      });
    } finally {
      vi.useRealTimers();
    }
  });

  const runPollingWith = async (pollError: Error, ticks: number) => {
    const job: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-rejected',
      accountId: 'test-account-uuid',
      status: 'PROCESSING',
      progressPercent: 10,
      stage: 'EVALUATION',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(job);
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockRejectedValue(pollError);

    render(<WeaknessesList {...defaultProps} sessionStatus="authenticated" />);
    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));
    await waitFor(() => expect(api.triggerRecurringDiscovery).toHaveBeenCalled());

    for (let i = 0; i < ticks; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
    }
  };

  it('stops polling at once with a readable message when access to the job is lost', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await runPollingWith(new api.DiscoveryApiError('You no longer have access to this discovery job.', 403, 'FORBIDDEN'), 4);

      expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledTimes(1);
      expect(await screen.findByText(/no longer have access to this discovery job/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries transient poll failures before giving up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await runPollingWith(new Error('Network down'), 14);

      expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledTimes(10);
      expect(await screen.findByText(/Network down/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('displays connection prompt when authenticated but accountId is missing', async () => {
    render(<WeaknessesList {...defaultProps} accountId={undefined} username="magnus" sessionStatus="authenticated" />);

    const findBtn = screen.getByRole('button', { name: /Find Recurring Weaknesses/i });
    fireEvent.click(findBtn);

    expect(screen.getByRole('heading', { name: 'Connect Account' })).toBeInTheDocument();
  });

  it('forwards accountId without username to discovery and cancels without a guest token when authenticated', async () => {
    const mockJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-isolation-123',
      accountId: 'test-account-uuid',
      status: 'PROCESSING',
      progressPercent: 35,
      stage: 'CLUSTERING',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };
    const cancelledJob: api.RecurringDiscoveryJobResponse = {
      ...mockJob,
      status: 'CANCELLED',
      stage: 'CANCELLED',
    };

    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(mockJob);
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockResolvedValue(mockJob);
    vi.mocked(api.cancelRecurringDiscoveryJob).mockResolvedValueOnce(cancelledJob);

    render(<WeaknessesList {...defaultProps} accountId="test-account-uuid" username="magnus" sessionStatus="authenticated" />);

    // 1. Explicit cluster selection initiates discovery with accountId and without username
    fireEvent.click(screen.getByRole('button', { name: /Structural Weakness Clusters/i }));
    await waitFor(() => {
      expect(api.triggerRecurringDiscovery).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: 'test-account-uuid',
          username: undefined,
          clusterType: 'STRUCTURAL',
        })
      );
    });

    // 2. Cancel discovery in progress
    const cancelBtn = await screen.findByRole('button', { name: /Cancel Discovery/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(api.cancelRecurringDiscoveryJob).toHaveBeenCalledWith('job-isolation-123', null);
    });
  });

  it('opens discovery modal, submits parameters, and renders progress banner', async () => {
    const mockJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-123',
      accountId: 'test-account-uuid',
      status: 'PROCESSING',
      progressPercent: 35,
      stage: 'CLUSTERING',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };

    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(mockJob);
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockResolvedValue(mockJob);

    render(<WeaknessesList {...defaultProps} />);

    const findBtn = screen.getByRole('button', { name: /Find Recurring Weaknesses/i });
    fireEvent.click(findBtn);

    // Modal is open
    expect(screen.getByRole('dialog', { name: /Discover Recurring Weaknesses/i })).toBeInTheDocument();

    // Toggle Blitz pill off and on
    const blitzPill = screen.getByRole('button', { name: /^Blitz$/i });
    fireEvent.click(blitzPill); // unchecked
    fireEvent.click(blitzPill); // checked again

    // Submit discovery
    const startBtn = screen.getByRole('button', { name: /Start Discovery/i });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(api.triggerRecurringDiscovery).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: 'test-account-uuid',
          timeControls: expect.arrayContaining(['RAPID', 'BLITZ', 'BULLET']),
          minEvalLoss: 0.8,
        })
      );
    });

    // Modal closes and progress banner appears
    await waitFor(() => {
      expect(screen.getByText(/Stage: CLUSTERING/i)).toBeInTheDocument();
      expect(screen.getByText(/35%/i)).toBeInTheDocument();
    });
  });

  it('cancels discovery job when Cancel button is clicked in the progress banner', async () => {
    const mockJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-123',
      accountId: 'test-account-uuid',
      status: 'PROCESSING',
      progressPercent: 50,
      stage: 'EVALUATION',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // A slow start keeps the modal, with its own "Cancel" button, mounted while the test waits (#875).
      vi.mocked(api.triggerRecurringDiscovery).mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve(mockJob), 50))
      );
      vi.mocked(api.getRecurringDiscoveryJobStatus).mockResolvedValue(mockJob);
      vi.mocked(api.cancelRecurringDiscoveryJob).mockResolvedValueOnce({
        ...mockJob,
        status: 'CANCELLED',
      });

      render(<WeaknessesList {...defaultProps} />);

      fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
      fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));

      const bannerCancel = screen.findByRole('button', { name: /Cancel Discovery/i });
      expect(screen.getByRole('button', { name: /^Cancel$/ })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      fireEvent.click(await bannerCancel);

      expect(api.cancelRecurringDiscoveryJob).toHaveBeenCalledWith('job-123', null);
      expect(api.getRecurringDiscoveryJobStatus).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cleans up polling timers when component unmounts', async () => {
    vi.useFakeTimers();

    const mockJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-123',
      accountId: 'test-account-uuid',
      status: 'PROCESSING',
      progressPercent: 10,
      stage: 'INGESTION',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };

    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(mockJob);
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockResolvedValue(mockJob);

    const { unmount } = render(<WeaknessesList {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));
    });

    unmount();

    // Advance timers - should not trigger any further status calls
    const initialCallCount = vi.mocked(api.getRecurringDiscoveryJobStatus).mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(vi.mocked(api.getRecurringDiscoveryJobStatus).mock.calls.length).toBe(initialCallCount);

    vi.useRealTimers();
  });

  it('renders error banner with retry button and dismiss when discovery job fails', async () => {
    const failedJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-fail-1',
      accountId: 'test-account-uuid',
      status: 'FAILED',
      progressPercent: 20,
      stage: 'FAILED',
      errorMessage: 'Clustering generation failed: STRUCTURAL: out of memory',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };

    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(failedJob);

    render(<WeaknessesList {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Discovery Failed')).toBeInTheDocument();
      expect(
        screen.getByText('Clustering generation failed: STRUCTURAL: out of memory')
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Retry Discovery/i })).toBeInTheDocument();
    });

    // Dismiss banner
    const dismissBtn = screen.getByRole('button', { name: /Dismiss banner/i });
    fireEvent.click(dismissBtn);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clicking retry button on failed discovery banner triggers discovery again', async () => {
    const failedJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-fail-1',
      accountId: 'test-account-uuid',
      status: 'FAILED',
      progressPercent: 20,
      stage: 'FAILED',
      errorMessage: 'Clustering generation failed',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };

    const retriedJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-retry-2',
      accountId: 'test-account-uuid',
      status: 'PROCESSING',
      progressPercent: 10,
      stage: 'INITIALIZING',
      createdAt: '2026-11-09T00:02:00Z',
      updatedAt: '2026-11-09T00:02:00Z',
    };

    vi.mocked(api.triggerRecurringDiscovery)
      .mockResolvedValueOnce(failedJob)
      .mockResolvedValueOnce(retriedJob);

    render(<WeaknessesList {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Retry Discovery/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Retry Discovery/i }));

    await waitFor(() => {
      expect(api.triggerRecurringDiscovery).toHaveBeenCalledTimes(2);
      expect(screen.getByText(/Discovering Recurring Weaknesses/i)).toBeInTheDocument();
    });
  });

  it('renders warning banner with partial results warning when completed with warningMessage', async () => {
    const partialJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-part-1',
      accountId: 'test-account-uuid',
      status: 'COMPLETED',
      progressPercent: 100,
      stage: 'COMPLETE',
      warningMessage: 'Partial discovery: structural clustering failed; dynamic clusters refreshed.',
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };

    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(partialJob);

    render(<WeaknessesList {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));

    await waitFor(() => {
      expect(screen.getByText('Partial Discovery Results')).toBeInTheDocument();
      expect(
        screen.getByText('Partial discovery: structural clustering failed; dynamic clusters refreshed.')
      ).toBeInTheDocument();
    });

    // Dismiss banner
    const dismissBtn = screen.getByRole('button', { name: /Dismiss banner/i });
    fireEvent.click(dismissBtn);

    expect(screen.queryByText('Partial Discovery Results')).not.toBeInTheDocument();
  });

  it('does not render warning banner when discovery completes without warningMessage', async () => {
    const successJob: api.RecurringDiscoveryJobResponse = {
      jobId: 'job-succ-1',
      accountId: 'test-account-uuid',
      status: 'COMPLETED',
      progressPercent: 100,
      stage: 'COMPLETE',
      warningMessage: null,
      createdAt: '2026-11-09T00:00:00Z',
      updatedAt: '2026-11-09T00:01:00Z',
    };

    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(successJob);

    render(<WeaknessesList {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));

    await waitFor(() => {
      expect(screen.queryByText('Partial Discovery Results')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('dismisses discovery modal when Escape key is pressed', () => {
    render(<WeaknessesList {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
    expect(screen.getByRole('dialog', { name: /Discover Recurring Weaknesses/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Discover Recurring Weaknesses/i })).not.toBeInTheDocument();
  });

  it('ignores a status poll that resolves after the job was cancelled (#879)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const job: api.RecurringDiscoveryJobResponse = {
        jobId: 'job-stale-poll',
        accountId: 'test-account-uuid',
        status: 'PROCESSING',
        progressPercent: 40,
        stage: 'EVALUATION',
        createdAt: '2026-11-09T00:00:00Z',
        updatedAt: '2026-11-09T00:01:00Z',
      };
      let resolveInFlightPoll!: (value: api.RecurringDiscoveryJobResponse) => void;
      vi.mocked(api.triggerRecurringDiscovery).mockResolvedValueOnce(job);
      vi.mocked(api.getRecurringDiscoveryJobStatus).mockImplementationOnce(
        () => new Promise((resolve) => { resolveInFlightPoll = resolve; })
      );
      vi.mocked(api.cancelRecurringDiscoveryJob).mockResolvedValueOnce({
        ...job,
        status: 'CANCELLED',
        stage: 'CANCELLED',
      });

      render(<WeaknessesList {...defaultProps} />);
      fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
      fireEvent.click(screen.getByRole('button', { name: /Start Discovery/i }));
      const cancelBtn = await screen.findByRole('button', { name: /Cancel Discovery/i });

      // The first poll is now in flight and stays unresolved.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledTimes(1);

      // The stale PROCESSING response lands after the cancel, before React has re-rendered: act holds the render
      // (and so the poll effect's cleanup) back until it returns.
      await act(async () => {
        fireEvent.click(cancelBtn);
        await Promise.resolve();
        resolveInFlightPoll({ ...job, progressPercent: 60 });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3200);
      });

      expect(screen.queryByText(/Discovering Recurring Weaknesses/i)).not.toBeInTheDocument();
      expect(api.getRecurringDiscoveryJobStatus).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dismisses account prompt modal when Escape key is pressed', () => {
    render(<WeaknessesList {...defaultProps} accountId={undefined} username={undefined} />);

    fireEvent.click(screen.getByRole('button', { name: /Find Recurring Weaknesses/i }));
    expect(screen.getByRole('dialog', { name: /Connect Account/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Connect Account/i })).not.toBeInTheDocument();
  });
});
