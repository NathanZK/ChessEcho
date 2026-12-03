import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import Home from '../app/page';
import { ImportGamesView } from '../components/ImportGamesView';
import * as api from '../services/api';
import { lastMonths } from '../utils/importWording';
import { activeAccountStore, activeUsernameStore, activeTabStore } from '../utils/browserStores';

const SHORT_MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchCurrentSession: vi.fn(),
    startImportJob: vi.fn(),
    pollJobStatus: vi.fn(),
    fetchPuzzles: vi.fn(),
    fetchWeaknesses: vi.fn(),
    fetchAccounts: vi.fn(),
    fetchGames: vi.fn(),
    analyzeGame: vi.fn(),
  };
});

vi.mock('../components/WeaknessesList', () => ({
  WeaknessesList: ({
    accountId,
    username,
    sessionStatus,
    isAnalysisActive,
    refreshKey,
  }: {
    accountId?: string;
    username?: string;
    sessionStatus?: string;
    isAnalysisActive?: boolean;
    refreshKey?: number;
  }) => (
    <div>
      <h2>Recurring Opening Weaknesses Library</h2>
      <span data-testid="weakness-account-id">{accountId ?? 'none'}</span>
      <span data-testid="weakness-username">{username ?? 'none'}</span>
      <span data-testid="weakness-session-status">{sessionStatus ?? 'none'}</span>
      <span data-testid="weakness-refresh-key">{refreshKey ?? 0}</span>
      {isAnalysisActive && (
        <div>
          Analysis active: evaluating positions for <strong>{username}</strong>.
        </div>
      )}
    </div>
  ),
}));

describe('Account Context and Import Games MVP Behavior', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '#puzzles');
    vi.resetAllMocks();
    activeAccountStore.invalidate();
    activeUsernameStore.invalidate();
    activeTabStore.invalidate();
    vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'unauthenticated' });
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
    vi.mocked(api.fetchGames).mockResolvedValue({
      content: [],
      totalElements: 0,
      totalPages: 0,
      number: 0,
      size: 50,
    });
    vi.mocked(api.analyzeGame).mockResolvedValue({
      gameId: 'game-123',
      whiteUsername: 'HeroPlayer',
      blackUsername: 'RivalPlayer',
      timeControl: 'blitz',
      playedAt: '2026-11-09T18:00:00Z',
      result: 'win',
      analysisStatus: 'COMPLETE',
      plies: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('1. Active Username Persistence', () => {
    it('sets the entered username as active in localStorage upon starting an import', async () => {
      vi.mocked(api.startImportJob).mockResolvedValue({
        jobId: 'job-123',
        status: 'QUEUED',
      });

      render(<Home />);

      // Switch to Import tab using the nav tab button
      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      const startBtn = screen.getByRole('button', { name: /start import/i });
      await waitFor(() => expect(startBtn).toBeEnabled());
      const usernameInput = screen.getByPlaceholderText(/e\.g\. Hikaru/i);
      fireEvent.change(usernameInput, { target: { value: 'gothamchess' } });

      fireEvent.click(startBtn);

      await waitFor(() => {
        expect(api.startImportJob).toHaveBeenCalledWith(
          'gothamchess',
          'CHESS_COM',
          ['BLITZ', 'RAPID'],
          'BOTH',
          lastMonths(3).fromDate,
          lastMonths(3).toDate
        );
      });

      expect(localStorage.getItem('chessecho_username')).toBe('gothamchess');
    });

    it('restores active username from localStorage on mount and passes it to Puzzles API', async () => {
      localStorage.setItem('chessecho_username', 'magnuscarlsen');

      render(<Home />);

      await waitFor(() => {
        expect(api.fetchPuzzles).toHaveBeenCalledWith(
          'magnuscarlsen',
          'CHESS_COM',
          'BOTH',
          expect.any(Number),
          expect.any(Number),
          10,
          0
        );
      });
    });
  });

  describe('2. Connected State & Form Access', () => {
    it('shows a persisted guest username as guest, not as an owned connected account', async () => {
      localStorage.setItem('chessecho_username', 'hikaru');

      render(<Home />);

      expect(await screen.findByRole('link', { name: 'Sign In' })).toBeInTheDocument();
      expect(screen.queryByText(/Chess\.com Connected/i)).not.toBeInTheDocument();
      expect(screen.getAllByText(/hikaru/i).length).toBeGreaterThan(0);

      // Switch to Import tab
      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      // The import form should NOT be disabled or replaced with a static card
      const usernameInput = screen.getByPlaceholderText(/e\.g\. Hikaru/i) as HTMLInputElement;
      expect(usernameInput).toBeInTheDocument();
      expect(usernameInput.value).toBe('hikaru');

      const startBtn = screen.getByRole('button', { name: /start import/i });
      expect(startBtn).not.toBeDisabled();
    });
  });

  describe('3. Re-import / Changing Username', () => {
    it('allows starting another import for a new username without disconnecting first', async () => {
      localStorage.setItem('chessecho_username', 'player1');

      vi.mocked(api.startImportJob).mockResolvedValue({
        jobId: 'job-456',
        status: 'QUEUED',
      });

      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      const startBtn = screen.getByRole('button', { name: /start import/i });
      await waitFor(() => expect(startBtn).toBeEnabled());
      const usernameInput = screen.getByPlaceholderText(/e\.g\. Hikaru/i);
      fireEvent.change(usernameInput, { target: { value: 'player2' } });

      fireEvent.click(startBtn);

      await waitFor(() => {
        expect(api.startImportJob).toHaveBeenCalledWith(
          'player2',
          'CHESS_COM',
          ['BLITZ', 'RAPID'],
          'BOTH',
          lastMonths(3).fromDate,
          lastMonths(3).toDate
        );
      });

      // Active username updates immediately to player2
      expect(localStorage.getItem('chessecho_username')).toBe('player2');
    });

    it('renders visual MonthPicker controls, displays formatted labels, and passes YYYY-MM strings to startImportJob', async () => {
      vi.mocked(api.startImportJob).mockResolvedValue({
        jobId: 'job-month-1',
        status: 'QUEUED',
      });

      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      await waitFor(() =>
        expect(screen.getByRole('button', { name: /start import/i })).toBeEnabled()
      );
      // Verify heading and labels
      expect(screen.getByText('Period')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'All time' }));
      expect(screen.getByText('From month')).toBeInTheDocument();
      expect(screen.getByText('To month')).toBeInTheDocument();

      const usernameInput = screen.getByPlaceholderText(/e\.g\. Hikaru/i);
      fireEvent.change(usernameInput, { target: { value: 'dateplayer' } });

      // Click "From month" picker trigger to open popover
      const fromBtn = screen.getByRole('button', { name: 'From month' });
      expect(fromBtn).toHaveTextContent('Select month...');
      fireEvent.click(fromBtn);

      // Popover should open showing current year (e.g. 2026) and 12 month buttons
      expect(screen.getByText('Aug')).toBeInTheDocument();

      // Click "Aug" in the month grid
      fireEvent.click(screen.getByText('Aug'));

      // Check formatted human-readable label "August 2026"
      expect(fromBtn).toHaveTextContent(/August \d{4}/);

      // Open "To month" picker and select "Sep"
      const toBtn = screen.getByRole('button', { name: 'To month' });
      fireEvent.click(toBtn);
      fireEvent.click(screen.getByText('Sep'));

      expect(toBtn).toHaveTextContent(/September \d{4}/);

      const startBtn = screen.getByRole('button', { name: /start import/i });
      await waitFor(() => expect(startBtn).toBeEnabled());
      fireEvent.click(startBtn);

      const currentYear = new Date().getFullYear();
      await waitFor(() => {
        expect(api.startImportJob).toHaveBeenCalledWith(
          'dateplayer',
          'CHESS_COM',
          ['BLITZ', 'RAPID'],
          'BOTH',
          `${currentYear}-08`,
          `${currentYear}-09`
        );
      });

      // Clear "From month" via clear button
      const clearBtns = screen.getAllByLabelText('Clear month selection');
      fireEvent.click(clearBtns[0]);

      expect(fromBtn).toHaveTextContent('Select month...');
    });

    it('selecting a month produces the exact YYYY-MM payload sent to the import API', async () => {
      vi.mocked(api.startImportJob).mockResolvedValue({
        jobId: 'job-payload-1',
        status: 'QUEUED',
      });

      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      await waitFor(() =>
        expect(screen.getByRole('button', { name: /start import/i })).toBeEnabled()
      );
      const usernameInput = screen.getByPlaceholderText(/e\.g\. Hikaru/i);
      fireEvent.change(usernameInput, { target: { value: 'payloadtest' } });

      // Select From month = August 2026
      const fromBtn = screen.getByRole('button', { name: 'From month' });
      fireEvent.click(fromBtn);
      fireEvent.click(screen.getByText('Aug'));
      expect(fromBtn).toHaveTextContent(/August 2026/);

      // Select To month = December 2026
      const toBtn = screen.getByRole('button', { name: 'To month' });
      fireEvent.click(toBtn);
      fireEvent.click(screen.getByText('Dec'));
      expect(toBtn).toHaveTextContent(/December 2026/);

      // Start import and verify exact API payload
      const startBtn = screen.getByRole('button', { name: /start import/i });
      fireEvent.click(startBtn);

      await waitFor(() => {
        const callArgs = vi.mocked(api.startImportJob).mock.calls[0];
        expect(callArgs).toBeDefined();
        expect(callArgs![0]).toBe('payloadtest'); // username
        expect(callArgs![1]).toBe('CHESS_COM'); // platform
        expect(callArgs![4]).toBe('2026-08'); // fromDate
        expect(callArgs![5]).toBe('2026-12'); // toDate
      });
    });

    it('empty month selection sends undefined dates, not empty strings or labels', async () => {
      vi.mocked(api.startImportJob).mockResolvedValue({
        jobId: 'job-empty-1',
        status: 'QUEUED',
      });

      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      await waitFor(() =>
        expect(screen.getByRole('button', { name: /start import/i })).toBeEnabled()
      );
      const usernameInput = screen.getByPlaceholderText(/e\.g\. Hikaru/i);
      fireEvent.change(usernameInput, { target: { value: 'emptytest' } });

      // Do NOT select any months — leave them as "Select month..."
      fireEvent.click(screen.getByRole('button', { name: 'All time' }));

      const startBtn = screen.getByRole('button', { name: /start import/i });
      fireEvent.click(startBtn);

      await waitFor(() => {
        const callArgs = vi.mocked(api.startImportJob).mock.calls[0];
        expect(callArgs).toBeDefined();
        // fromDate and toDate should be undefined (not empty strings, not labels)
        expect(callArgs![4]).toBeUndefined();
        expect(callArgs![5]).toBeUndefined();
      });
    });

    it('renders the month picker popover as a fixed overlay with high z-index, preventing ancestor overflow clipping', async () => {
      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      const fromBtn = screen.getByRole('button', { name: 'From month' });
      fireEvent.click(fromBtn);

      // Popover should be in the document
      const popover = screen.getByRole('dialog', { name: /From month picker/i });
      expect(popover).toBeInTheDocument();

      // Wait for React to apply the style prop
      await waitFor(() => {
        // Popover should use fixed positioning (not absolute) to bypass ancestor overflow
        expect(popover.style.position).toBe('fixed');
        // Popover should have a high z-index to appear above cards and surrounding content
        expect(popover.style.zIndex).toBe('9999');
      });
    });

    it('positions the popover above the trigger when there is insufficient space below', async () => {
      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      const fromBtn = screen.getByRole('button', { name: 'From month' });

      // Mock getBoundingClientRect to simulate trigger near bottom of viewport
      const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () {
        const original = originalGetBoundingClientRect.call(this);
        if (this === fromBtn) {
          return {
            ...original,
            bottom: window.innerHeight - 10, // Only 10px below trigger
            top: window.innerHeight - 50,
          };
        }
        return original;
      };

      fireEvent.click(fromBtn);

      const popover = screen.getByRole('dialog', { name: /From month picker/i });

      // Wait for requestAnimationFrame to fire and position to be calculated
      await waitFor(() => {
        const popoverTop = parseFloat(popover.style.top);
        // Popover should be positioned above the trigger (top < trigger top)
        expect(popoverTop).toBeLessThan(window.innerHeight - 50);
      });

      // Restore original
      Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    });

    it('allows selecting months independently for From and To fields', async () => {
      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      const fromBtn = screen.getByRole('button', { name: 'From month' });
      const toBtn = screen.getByRole('button', { name: 'To month' });

      // Select From month
      fireEvent.click(fromBtn);
      fireEvent.click(screen.getByText('Jan'));
      expect(fromBtn).toHaveTextContent(/January \d{4}/);

      // Select To month
      fireEvent.click(toBtn);
      fireEvent.click(screen.getByText('Dec'));
      expect(toBtn).toHaveTextContent(/December \d{4}/);

      // Verify both are set independently
      expect(fromBtn).toHaveTextContent(/January/);
      expect(toBtn).toHaveTextContent(/December/);
    });

    it('prevents arbitrary date text input by only allowing selection from the picker', async () => {
      render(<Home />);

      const importTabBtn = screen.getByRole('button', { name: /^import games$/i });
      fireEvent.click(importTabBtn);

      const fromBtn = screen.getByRole('button', { name: 'From month' });

      // The button should not be an input field - it should only display formatted text
      expect(fromBtn.tagName).toBe('BUTTON');

      // Open picker and verify only valid month buttons are present
      fireEvent.click(fromBtn);
      const monthButtons = screen.getAllByRole('button').filter((btn) =>
        SHORT_MONTH_NAMES.includes(btn.textContent || '')
      );
      expect(monthButtons.length).toBe(12);

      // No text input should be present for arbitrary date entry
      const textInputs = screen.queryAllByRole('textbox');
      const dateInputs = textInputs.filter((input) =>
        (input as HTMLInputElement).type === 'text' &&
        (input as HTMLInputElement).getAttribute('aria-label')?.toLowerCase().includes('month')
      );
      expect(dateInputs.length).toBe(0);
    });
  });

  describe('4. Import in Progress & Polling', () => {
    it('persists active job in localStorage and stops polling when COMPLETED', async () => {
      vi.useFakeTimers();

      vi.mocked(api.pollJobStatus)
        .mockResolvedValueOnce({
          jobId: 'job-999',
          status: 'PROCESSING',
          gamesImported: 50,
          gamesSkipped: 2,
        })
        .mockResolvedValueOnce({
          jobId: 'job-999',
          status: 'COMPLETED',
          gamesImported: 120,
          gamesSkipped: 5,
        });

      const activeJob = {
        jobId: 'job-999',
        status: 'QUEUED' as const,
        gamesImported: 0,
        gamesSkipped: 0,
      };
      localStorage.setItem('chessecho_username', 'testuser');
      localStorage.setItem('chessecho_active_job', JSON.stringify(activeJob));

      render(
        <ImportGamesView
          connectedUsername="testuser"
          onImportStarted={vi.fn()}
          onNavigateTab={vi.fn()}
          onDisconnect={vi.fn()}
        />
      );

      expect(screen.getByText(/Import Progress/i)).toBeInTheDocument();

      // Advance timers asynchronously
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      expect(api.pollJobStatus).toHaveBeenCalledWith('job-999');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      expect(screen.getByText(/Import finished/i)).toBeInTheDocument();

      const callCount = vi.mocked(api.pollJobStatus).mock.calls.length;

      // Advance more time and verify polling stopped
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });

      expect(vi.mocked(api.pollJobStatus).mock.calls.length).toBe(callCount);

      vi.useRealTimers();
    });

    it('automatically invokes onImportStarted with the imported username when job reaches COMPLETED', async () => {
      vi.useFakeTimers();

      vi.mocked(api.pollJobStatus).mockResolvedValueOnce({
        jobId: 'job-auto-1',
        status: 'COMPLETED',
        gamesImported: 42,
        gamesSkipped: 0,
      });

      const activeJob = {
        jobId: 'job-auto-1',
        status: 'PROCESSING' as const,
        gamesImported: 10,
        gamesSkipped: 0,
      };
      localStorage.setItem('chessecho_username', 'newplayer');
      localStorage.setItem('chessecho_active_job', JSON.stringify(activeJob));

      const onImportStartedMock = vi.fn();

      render(
        <ImportGamesView
          connectedUsername="newplayer"
          onImportStarted={onImportStartedMock}
          onNavigateTab={vi.fn()}
          onDisconnect={vi.fn()}
        />
      );

      // Advance time to trigger polling completion
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      expect(onImportStartedMock).toHaveBeenCalledWith('newplayer');

      vi.useRealTimers();
    });

    it('continues polling completed import through analysis and stops at analysis terminality through Home', async () => {
      vi.useFakeTimers();
      const processingJob = {
        jobId: 'job-home-analysis',
        status: 'PROCESSING' as const,
        gamesImported: 10,
        gamesSkipped: 0,
      };
      localStorage.setItem('chessecho_username', 'analysisplayer');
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
          analysisStatus: 'COMPLETED',
        });

      render(<Home />);
      fireEvent.click(screen.getByRole('button', { name: /^import games$/i }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(api.pollJobStatus).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Import finished/i)).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(api.pollJobStatus).toHaveBeenCalledTimes(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(api.pollJobStatus).toHaveBeenCalledTimes(2);
    });

    it('shows analysis activity from analysisStatus rather than import status', async () => {
      vi.useFakeTimers();
      const processingJob = {
        jobId: 'job-analysis-banner',
        status: 'PROCESSING' as const,
        gamesImported: 10,
        gamesSkipped: 0,
      };
      localStorage.setItem('chessecho_username', 'bannerplayer');
      localStorage.setItem('chessecho_active_job', JSON.stringify(processingJob));
      vi.mocked(api.pollJobStatus)
        .mockResolvedValueOnce({
          ...processingJob,
          analysisStatus: 'NOT_STARTED',
        })
        .mockResolvedValueOnce({
          ...processingJob,
          status: 'COMPLETED',
          gamesImported: 20,
          analysisStatus: 'ANALYZING',
        });

      render(<Home />);
      fireEvent.click(screen.getByRole('button', { name: /^import games$/i }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      fireEvent.click(screen.getByRole('button', { name: /^(Recurring Weaknesses|Position Weaknesses|Weaknesses Library|Weakness Library|Weakness)$/i }));
      expect(screen.queryByText(/Analysis active/i)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^import games$/i }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      fireEvent.click(screen.getByRole('button', { name: /^(Recurring Weaknesses|Position Weaknesses|Weaknesses Library|Weakness Library|Weakness)$/i }));
      expect(screen.getByText(/Analysis active/i)).toBeInTheDocument();
      expect(screen.getByText(/Analysis active/i)).toHaveTextContent('bannerplayer');
    });

    it('refreshes weaknesses once per import and analysis terminal transition without repeats', async () => {
      vi.useFakeTimers();
      const processingJob = {
        jobId: 'job-refresh-transitions',
        status: 'PROCESSING' as const,
        gamesImported: 10,
        gamesSkipped: 0,
      };
      localStorage.setItem('chessecho_username', 'refreshplayer');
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

      render(<Home />);
      fireEvent.click(screen.getByRole('button', { name: /^import games$/i }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      fireEvent.click(screen.getByRole('button', { name: /^(Recurring Weaknesses|Position Weaknesses|Weaknesses Library|Weakness Library|Weakness)$/i }));
      expect(screen.getByTestId('weakness-refresh-key')).toHaveTextContent('2');
    });

    it('clears stale activeJob from localStorage, stops polling, and displays a message when pollJobStatus returns 404', async () => {
      vi.useFakeTimers();

      vi.mocked(api.pollJobStatus).mockRejectedValue(new Error('Failed to poll job status: 404'));

      const staleJob = {
        jobId: 'stale-job-999',
        status: 'PROCESSING' as const,
        gamesImported: 0,
        gamesSkipped: 0,
      };
      localStorage.setItem('chessecho_username', 'player1');
      localStorage.setItem('chessecho_active_job', JSON.stringify(staleJob));

      const onJobStatusUpdateMock = vi.fn();

      render(
        <ImportGamesView
          connectedUsername="player1"
          onJobStatusUpdate={onJobStatusUpdateMock}
        />
      );

      // Advance timers to trigger polling
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      // Assert active job was cleared from localStorage and state
      expect(localStorage.getItem('chessecho_active_job')).toBeNull();
      expect(onJobStatusUpdateMock).toHaveBeenCalledWith(null);
      expect(screen.getByText(/Previous import job is no longer available/i)).toBeInTheDocument();

      // Advance timers further to ensure polling stopped
      const pollCount = vi.mocked(api.pollJobStatus).mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(vi.mocked(api.pollJobStatus).mock.calls.length).toBe(pollCount);

      vi.useRealTimers();
    });
  });


  describe('5. Puzzles and Weaknesses Username Usage & Fallback Behavior', () => {
    it('shows empty state when no active username exists and does not fetch with hardcoded defaults', async () => {
      render(<Home />);

      // Default tab is puzzles
      expect(screen.getByText(/No Practice Puzzles Available/i)).toBeInTheDocument();
      expect(screen.getByText(/Import your games using the Import Games tab/i)).toBeInTheDocument();

      // api.fetchPuzzles should not have been called with empty username
      expect(api.fetchPuzzles).not.toHaveBeenCalled();
    });

    it('passes the active username to Weaknesses view when navigated', async () => {
      localStorage.setItem('chessecho_username', 'hikaru');

      render(<Home />);

      const weaknessesTabBtn = screen.getByRole('button', { name: /^(Recurring Weaknesses|Position Weaknesses|Weaknesses Library|Weakness Library|Weakness)$/i });
      fireEvent.click(weaknessesTabBtn);

      expect(screen.getByText(/Recurring Opening Weaknesses Library/i)).toBeInTheDocument();
    });
  });

  describe('6. Account Context Propagation and Enforced Authentication Guards (#805)', () => {
    it('passes accountId and sessionStatus to Weaknesses view when authenticated with connected account', async () => {
      const mockAccount = { id: 'acc-uuid-1', platform: 'CHESS_COM' as const, username: 'proplayer' };
      vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'user-1' });
      vi.mocked(api.fetchAccounts).mockResolvedValue([mockAccount]);
      act(() => {
        activeAccountStore.set(mockAccount);
      });

      render(<Home />);

      await waitFor(() => {
        expect(screen.getByText('proplayer')).toBeInTheDocument();
      });

      const weaknessesTabBtn = screen.getByRole('button', {
        name: /^(Recurring Weaknesses|Position Weaknesses|Weaknesses Library|Weakness Library|Weakness)$/i,
      });
      fireEvent.click(weaknessesTabBtn);

      expect(await screen.findByTestId('weakness-account-id')).toHaveTextContent('acc-uuid-1');
      expect(screen.getByTestId('weakness-session-status')).toHaveTextContent('authenticated');
    });

    it('passes accountId from activeAccountStore to fetchGames when Game Analysis tab is opened in authenticated session', async () => {
      const mockAccount = { id: 'acc-uuid-2', platform: 'CHESS_COM' as const, username: 'proplayer2' };
      vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'authenticated', userId: 'user-2' });
      vi.mocked(api.fetchAccounts).mockResolvedValue([mockAccount]);
      act(() => {
        activeAccountStore.set(mockAccount);
        activeTabStore.set('game-analysis');
      });

      render(<Home />);

      await waitFor(() => {
        expect(api.fetchGames).toHaveBeenCalledWith(
          expect.objectContaining({ accountId: 'acc-uuid-2' })
        );
      });
    });

    it('prevents guest sessions from issuing game-list requests and guards unauthenticated game analysis', async () => {
      vi.mocked(api.fetchCurrentSession).mockResolvedValue({ status: 'unauthenticated' });
      act(() => {
        activeAccountStore.set(undefined);
        activeTabStore.set('game-analysis');
      });

      render(<Home />);

      await new Promise((r) => setTimeout(r, 50));
      expect(api.fetchGames).not.toHaveBeenCalled();
      expect(screen.getByText(/No games found/i)).toBeInTheDocument();
    });
  });
});
