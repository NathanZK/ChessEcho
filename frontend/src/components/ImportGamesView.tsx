'use client';

import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  AccountAssociationError,
  AccountSummary,
  SessionState,
  startImportJob,
  startAccountImportJob,
  pollJobStatus,
  triggerAnalysis,
  ImportStartError,
  JobStatusResponse,
} from '../services/api';
import { useSimilarityPreparation } from '../hooks/useSimilarityPreparation';
import { activeJobStore, ImportRecord } from '../utils/browserStores';
import {
  chessComSentence,
  DEFAULT_PERIOD_MONTHS,
  failureSentence,
  lastMonths,
  PERIOD_SHORTCUTS,
  periodWords,
} from '../utils/importWording';
import { MonthPicker } from './MonthPicker';
import { SectionHeader } from './SectionHeader';
import { StatusBanner } from './StatusBanner';

export type AccountConnectionStatus = 'loading' | 'connected' | 'unconnected' | 'error';

const POLL_MS = 2000;
const MAX_POLL_MS = 10000;
const UNREACHABLE_AFTER_MS = 60000;

const STATUS_WORDS: Record<JobStatusResponse['status'], string> = {
  QUEUED: 'Waiting to start',
  PROCESSING: 'Importing games',
  COMPLETED: 'Import finished',
  FAILED: 'Import failed',
};

interface ImportGamesViewProps {
  connectedUsername?: string;
  connectedAccountId?: string;
  connectedAccount?: AccountSummary;
  sessionStatus?: SessionState['status'];
  accountStatus?: AccountConnectionStatus;
  accountError?: string;
  disconnectError?: string;
  justDisconnected?: boolean;
  isDisconnecting?: boolean;
  onConnectAccount?: (username: string) => Promise<void>;
  onRetryAccountLoad?: () => void;
  onImportStarted?: (username: string) => void;
  onNavigateTab?: (tab: 'weaknesses') => void;
  onDisconnect?: () => void;
  onJobStatusUpdate?: (job: JobStatusResponse | null) => void;
  initialTimeControls?: string[];
}

export const ImportGamesView: React.FC<ImportGamesViewProps> = ({
  connectedUsername,
  connectedAccountId,
  connectedAccount,
  sessionStatus = 'unauthenticated',
  accountStatus = 'unconnected',
  accountError,
  disconnectError,
  justDisconnected = false,
  isDisconnecting = false,
  onConnectAccount,
  onRetryAccountLoad,
  onImportStarted,
  onNavigateTab,
  onDisconnect,
  onJobStatusUpdate,
  initialTimeControls,
}) => {
  const [username, setUsername] = useState<string>(connectedUsername || '');
  const [timeControls, setTimeControls] = useState<string[]>(
    initialTimeControls && initialTimeControls.length > 0 ? initialTimeControls : ['BLITZ', 'RAPID']
  );
  const [playerColor, setPlayerColor] = useState<'WHITE' | 'BLACK' | 'BOTH'>('BOTH');
  const [fromDate, setFromDate] = useState<string>(() => lastMonths(DEFAULT_PERIOD_MONTHS).fromDate);
  const [toDate, setToDate] = useState<string>(() => lastMonths(DEFAULT_PERIOD_MONTHS).toDate);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);

  const storedJob = useSyncExternalStore(
    activeJobStore.subscribe,
    activeJobStore.getSnapshot,
    activeJobStore.getServerSnapshot
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [connection, setConnection] = useState<'ok' | 'reconnecting' | 'unreachable'>('ok');
  const [retryCount, setRetryCount] = useState(0);
  const [associationError, setAssociationError] = useState<string | null>(null);
  const [isAssociating, setIsAssociating] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  // A second click before the first answer would "adopt" the user's own new import.
  const isStartingRef = useRef(false);
  const [isTriggeringAnalysis, setIsTriggeringAnalysis] = useState(false);
  const isAuthenticated = sessionStatus === 'authenticated';
  const hasConnectedAccount = isAuthenticated && accountStatus === 'connected' && !!connectedAccount;
  // Signed in, a record shows only to its own account: it stays stored, unseen, while disconnected.
  const isForeignJob =
    isAuthenticated && (!connectedAccountId || (!!storedJob?.accountId && storedJob.accountId !== connectedAccountId));
  const activeJob = isForeignJob ? null : storedJob;
  const isRunning = activeJob?.status === 'QUEUED' || activeJob?.status === 'PROCESSING';
  const foundNothing = activeJob?.status === 'COMPLETED' && activeJob.gamesFound === 0;
  const jobName = connectedAccount?.username || activeJob?.username || username.trim();
  const isImported = activeJob?.status === 'COMPLETED' && !foundNothing;
  const preparation = useSimilarityPreparation(
    !isImported ? {} : connectedAccountId ? { accountId: connectedAccountId } : { username: jobName }
  );
  const canStartImport =
    sessionStatus === 'unauthenticated' ||
    (isAuthenticated &&
      accountStatus === 'connected' &&
      !!connectedAccountId &&
      !!connectedAccount &&
      !isAssociating);

  // Elapsed timer tracking
  const jobStartTimeRef = useRef<number | null>(null);
  useEffect(() => {
    let timer: NodeJS.Timeout | null = null;
    if (activeJob?.status === 'QUEUED' || activeJob?.status === 'PROCESSING') {
      if (!jobStartTimeRef.current) {
        jobStartTimeRef.current = Date.now();
      }
      timer = setInterval(() => {
        if (jobStartTimeRef.current) {
          setElapsedSeconds(Math.floor((Date.now() - jobStartTimeRef.current) / 1000));
        }
      }, 1000);
    } else {
      jobStartTimeRef.current = null;
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [activeJob?.status]);

  // Sync username input if connectedUsername changes
  const [trackedConnectedUsername, setTrackedConnectedUsername] = useState(connectedUsername);
  if (trackedConnectedUsername !== connectedUsername) {
    setTrackedConnectedUsername(connectedUsername);
    if (connectedUsername) {
      setUsername(connectedUsername);
    }
  }

  // Sync timeControls if initialTimeControls prop changes
  const [trackedInitialTimeControls, setTrackedInitialTimeControls] = useState(initialTimeControls);
  if (trackedInitialTimeControls !== initialTimeControls) {
    setTrackedInitialTimeControls(initialTimeControls);
    if (initialTimeControls && initialTimeControls.length > 0) {
      setTimeControls(initialTimeControls);
    }
  }

  const updateActiveJob = (job: ImportRecord | null) => {
    activeJobStore.set(job);
    if (onJobStatusUpdate) {
      onJobStatusUpdate(job);
    }
  };

  const notifyImportCompleted = () => {
    const effectiveUser = connectedUsername || username.trim();
    if (onImportStarted && effectiveUser) {
      onImportStarted(effectiveUser);
    }
  };

  const updateActiveJobRef = useRef(updateActiveJob);
  const notifyImportCompletedRef = useRef(notifyImportCompleted);
  useEffect(() => {
    updateActiveJobRef.current = updateActiveJob;
    notifyImportCompletedRef.current = notifyImportCompleted;
  });

  const prevPolledJobRef = useRef<{ jobId: string; status: string } | null>(
    activeJob ? { jobId: activeJob.jobId, status: activeJob.status } : null
  );

  // Resume polling on mount or tab change if activeJob is still processing
  const polledJobId = activeJob?.jobId;
  const shouldPoll =
    activeJob?.status === 'QUEUED' ||
    activeJob?.status === 'PROCESSING' ||
    (activeJob?.status === 'COMPLETED' && activeJob?.analysisStatus === 'ANALYZING');
  useEffect(() => {
    if (!polledJobId || !shouldPoll) {
      return;
    }
    // One request at a time: the next poll is scheduled only after the previous one settles.
    let cancelled = false;
    let delay = POLL_MS;
    let lastAnswerAt = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const scheduleNext = () => {
      timer = setTimeout(poll, delay);
    };
    const poll = async () => {
      try {
        const statusUpdate = await pollJobStatus(polledJobId);
        if (cancelled) return;
        delay = POLL_MS;
        lastAnswerAt = Date.now();
        const stored = activeJobStore.getSnapshot();
        // The status carries no flags and may omit what the start said, so keep those from the record.
        updateActiveJobRef.current(
          stored?.jobId === statusUpdate.jobId ? { ...stored, ...statusUpdate } : statusUpdate
        );
        const previousJob = prevPolledJobRef.current;
        const justCompletedImport =
          statusUpdate.status === 'COMPLETED' &&
          (!previousJob ||
            previousJob.jobId !== statusUpdate.jobId ||
            previousJob.status !== 'COMPLETED');
        prevPolledJobRef.current = {
          jobId: statusUpdate.jobId,
          status: statusUpdate.status,
        };
        if (justCompletedImport) {
          notifyImportCompletedRef.current();
        }
        setConnection('ok');
        if (
          statusUpdate.status !== 'FAILED' &&
          (statusUpdate.status !== 'COMPLETED' || statusUpdate.analysisStatus === 'ANALYZING')
        ) {
          scheduleNext();
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : '';
        console.error('Error polling import job status:', err);
        if (msg.includes('404') || msg.includes('401') || msg.includes('403')) {
          updateActiveJobRef.current(null);
          setErrorMessage(
            msg.includes('401') || msg.includes('403')
              ? 'Your account session no longer authorizes this import. You can start a new import.'
              : 'Previous import job is no longer available. You can start a new import.'
          );
          setConnection('ok');
        } else {
          // Never gives up: it backs off, and says so more plainly after about a minute without an answer.
          setConnection(Date.now() - lastAnswerAt >= UNREACHABLE_AFTER_MS ? 'unreachable' : 'reconnecting');
          delay = Math.min(delay * 2, MAX_POLL_MS);
          scheduleNext();
        }
      }
    };
    if (retryCount > 0) void poll();
    else scheduleNext();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // connectedAccountId: a response requested for the previous account is ignored.
  }, [polledJobId, shouldPoll, connectedAccountId, retryCount]);

  const handleTimeControlToggle = (tc: string) => {
    if (timeControls.includes(tc)) {
      if (timeControls.length > 1) {
        setTimeControls(timeControls.filter((item) => item !== tc));
      }
    } else {
      setTimeControls([...timeControls, tc]);
    }
  };

  const isValidMonthFormat = (val: string): boolean => {
    if (!val || !val.trim()) return true;
    return /^20\d{2}-(0[1-9]|1[0-2])$/.test(val.trim());
  };

  const handleConnectAccount = async () => {
    const trimmedUsername = username.trim();
    if (!trimmedUsername || !onConnectAccount) return;
    setAssociationError(null);
    setIsAssociating(true);
    try {
      await onConnectAccount(trimmedUsername);
    } catch (err: unknown) {
      const plain =
        err instanceof AccountAssociationError ? chessComSentence(err.status, err.code, trimmedUsername) : null;
      setAssociationError(plain ?? (err instanceof Error ? err.message : 'Failed to connect Chess.com account'));
    } finally {
      setIsAssociating(false);
    }
  };

  const handleTriggerAnalysis = async () => {
    if (!activeJob) return;
    setIsTriggeringAnalysis(true);
    setErrorMessage(null);
    try {
      const response = await triggerAnalysis(activeJob.jobId);
      updateActiveJob({ ...activeJob, ...response });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to start engine analysis';
      setErrorMessage(
        msg === 'ANALYSIS_NOT_TRIGGERABLE'
          ? "Engine analysis can't be started for this import right now."
          : msg
      );
    } finally {
      setIsTriggeringAnalysis(false);
    }
  };

  const canTriggerAnalysis =
    activeJob?.status === 'COMPLETED' &&
    (activeJob.analysisStatus === undefined ||
      activeJob.analysisStatus === 'NOT_STARTED' ||
      activeJob.analysisStatus === 'FAILED');

  const handleStartImport = async () => {
    const trimmedUser = (isAuthenticated ? connectedAccount?.username ?? '' : username).trim();
    if (sessionStatus === 'loading') {
      setErrorMessage('Checking your session. Please wait before importing.');
      return;
    }
    if (sessionStatus === 'error') {
      setErrorMessage('Your session could not be verified. Refresh the page or sign in again.');
      return;
    }
    if (
      isAuthenticated &&
      (accountStatus !== 'connected' || !connectedAccountId || !connectedAccount)
    ) {
      setErrorMessage('Connect your Chess.com account before importing.');
      return;
    }
    if (!trimmedUser) {
      setErrorMessage('Please enter a Chess.com username');
      return;
    }
    if (timeControls.length === 0) {
      setErrorMessage('Please select at least one time control');
      return;
    }
    if (!isValidMonthFormat(fromDate)) {
      setErrorMessage('Please select a valid "From month" (e.g. 2026-08)');
      return;
    }
    if (!isValidMonthFormat(toDate)) {
      setErrorMessage('Please select a valid "To month" (e.g. 2026-09)');
      return;
    }
    if (isStartingRef.current) return;
    isStartingRef.current = true;
    setIsStarting(true);
    setErrorMessage(null);
    try {
      const response = connectedAccountId
        ? await startAccountImportJob({
            accountId: connectedAccountId,
            platform: 'CHESS_COM',
            username: connectedAccount?.username || trimmedUser,
            timeControls,
            playerColor,
            fromDate: fromDate || undefined,
            toDate: toDate || undefined,
          })
        : await startImportJob(
            trimmedUser,
            'CHESS_COM',
            timeControls,
            playerColor,
            fromDate || undefined,
            toDate || undefined
          );

      if (onImportStarted) {
        onImportStarted(isAuthenticated ? connectedAccount!.username : trimmedUser);
      }

      const initialStatus: ImportRecord = {
        adopted: response.adopted,
        jobId: response.jobId,
        status: response.status,
        gamesImported: 0,
        gamesSkipped: 0,
        accountId: response.accountId,
        platform: response.platform,
        username: response.username || trimmedUser,
        fromDate: response.fromDate,
        toDate: response.toDate,
        timeControls: response.timeControls,
        playerColor: response.playerColor,
        configurationState: response.configurationState,
      };

      setConnection('ok');
      updateActiveJob(initialStatus);
    } catch (err: unknown) {
      const plain = err instanceof ImportStartError ? chessComSentence(err.status, err.code, trimmedUser) : null;
      setErrorMessage(plain ?? (err instanceof Error ? err.message : 'Failed to start import job'));
    } finally {
      isStartingRef.current = false;
      setIsStarting(false);
    }
  };

  const periodShortcuts = [
    ...PERIOD_SHORTCUTS.map((months) => ({
      label: `Last ${months} ${months === 1 ? 'month' : 'months'}`,
      ...lastMonths(months),
    })),
    { label: 'All time', fromDate: '', toDate: '' },
  ];

  return (
    // Fills the window width; my-auto centres it vertically without pushing overflow above the top of <main>.
    <div className="w-full my-auto space-y-6 text-on-surface">
      <SectionHeader title="Import" description="Bring in your games from Chess.com." />

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-6">

        {/* Form Settings Card (7 cols on desktop) */}
        <div className="xl:col-span-7 bg-surface-container-low p-6 rounded-2xl border border-outline-variant shadow-xl space-y-5">
          <h3 className="text-body font-bold text-on-surface border-b border-outline-variant pb-3 flex items-center gap-2">
            <span className="material-symbols-outlined text-primary text-emphasis" aria-hidden="true">tune</span>
            <span>Import settings</span>
          </h3>
          {disconnectError && (
            <p role="alert" className="rounded-lg border border-error-container bg-error-container/20 p-2.5 text-caption text-error">
              Unable to disconnect account. {disconnectError}
            </p>
          )}

          {/* Account Container */}
          <div className="bg-surface-container-lowest border border-outline-variant rounded-xl p-4 space-y-3" aria-live="polite">
            {justDisconnected && accountStatus === 'unconnected' && (
              <p role="status" className="text-caption text-on-surface-variant">
                Disconnected. Your games stay saved. Connect again to see them.
              </p>
            )}
            {hasConnectedAccount ? (
              <div className="flex items-center justify-between gap-3">
                <p role="status" className="text-body text-primary flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-body text-primary" aria-hidden="true">check_circle</span>
                  <span>Connected: {connectedAccount.username}</span>
                </p>
                {onDisconnect && (
                  <button
                    type="button"
                    onClick={onDisconnect}
                    disabled={isDisconnecting}
                    className="text-caption font-semibold text-on-surface-variant hover:text-error underline disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                  >
                    {isDisconnecting ? 'Disconnecting…' : 'Disconnect'}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor="chess-com-username" className="text-caption font-semibold text-on-surface-variant flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-body" aria-hidden="true">person</span>
                  Chess.com Username
                </label>
                <input
                  id="chess-com-username"
                  aria-label="Chess.com Username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. Hikaru"
                  disabled={
                    sessionStatus === 'loading' ||
                    sessionStatus === 'error' ||
                    (isAuthenticated && accountStatus === 'loading')
                  }
                  className="w-full px-3.5 py-2.5 bg-surface-container-lowest border border-outline-variant focus:border-primary rounded-xl text-body font-medium text-on-surface outline-none transition font-sans"
                />
              </div>
            )}

            {isAuthenticated && accountStatus === 'loading' && (
              <p role="status" className="text-caption text-on-surface-variant">
                Loading your connected Chess.com account…
              </p>
            )}
            {isAuthenticated && accountStatus === 'error' && (
              <div role="alert" className="rounded-lg border border-error-container bg-error-container/20 p-2.5 space-y-2 text-caption text-error">
                <p>Unable to load your connected account. {accountError}</p>
                {onRetryAccountLoad && (
                  <button type="button" onClick={onRetryAccountLoad} className="font-semibold underline cursor-pointer">
                    Retry account loading
                  </button>
                )}
              </div>
            )}
            {isAuthenticated && accountStatus === 'unconnected' && (
              <div className="space-y-2">
                <p role="status" className="text-caption text-on-surface-variant">
                  No Chess.com account connected. Connect an account before importing.
                </p>
                <button
                  type="button"
                  onClick={handleConnectAccount}
                  disabled={!username.trim() || isAssociating}
                  className="inline-flex items-center gap-1.5 text-caption font-semibold text-primary hover:underline disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  <span className="material-symbols-outlined text-body" aria-hidden="true">link</span>
                  <span>{isAssociating ? 'Connecting account…' : 'Connect Chess.com account'}</span>
                </button>
              </div>
            )}
            {associationError && (
              <p role="alert" className="rounded-lg border border-error-container bg-error-container/20 p-2.5 text-caption text-error">
                {associationError}
              </p>
            )}
          </div>

          {/* Multi-Select Time Controls */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-caption font-semibold text-on-surface-variant">
                Time Controls (Select one or more)
              </label>
              <span className="text-caption text-primary font-medium">
                Selected: {timeControls.length} of 4
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {[
                { id: 'BULLET', label: '🚀 Bullet', sub: '< 3 mins', icon: 'bolt' },
                { id: 'BLITZ', label: '⚡ Blitz', sub: '3 – 5 mins', icon: 'timer' },
                { id: 'RAPID', label: '⏱️ Rapid', sub: '10 – 30 mins', icon: 'schedule' },
                { id: 'CLASSICAL', label: '♟️ Classical', sub: '> 30 mins', icon: 'hourglass_empty' },
              ].map((tc) => {
                const isSelected = timeControls.includes(tc.id);
                return (
                  <button
                    type="button"
                    key={tc.id}
                    onClick={() => handleTimeControlToggle(tc.id)}
                    className={`flex flex-col justify-between p-3 rounded-xl border text-left transition cursor-pointer ${
                      isSelected
                        ? 'bg-primary/10 border-primary text-primary font-bold shadow-sm'
                        : 'bg-surface-container-lowest border-outline-variant text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'
                    }`}
                  >
                    <div className="flex items-center justify-between w-full">
                      <span className="material-symbols-outlined text-emphasis" aria-hidden="true">{tc.icon}</span>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        readOnly
                        aria-label={`Toggle ${tc.id}`}
                        className="accent-primary pointer-events-none w-3.5 h-3.5"
                      />
                    </div>
                    <div className="mt-2">
                      <div className="text-caption font-semibold">{tc.label}</div>
                      <div className="text-caption opacity-75">{tc.sub}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Player Color beside Date Range once the panel is wide enough, to save height. */}
          <div className="grid gap-5 xl:grid-cols-2 xl:items-start">
            {/* Player Color Selection */}
            <div className="space-y-1.5">
              <label className="text-caption font-semibold text-on-surface-variant">
                Player Color
              </label>
              <div className="grid grid-cols-3 gap-2 bg-surface-container-lowest p-1 rounded-xl border border-outline-variant">
                {(['BOTH', 'WHITE', 'BLACK'] as const).map((color) => (
                  <button
                    type="button"
                    key={color}
                    aria-label={color}
                    onClick={() => setPlayerColor(color)}
                    className={`py-2 text-caption font-bold rounded-lg uppercase tracking-wider transition cursor-pointer flex items-center justify-center gap-1.5 ${
                      playerColor === color
                        ? 'bg-primary-container text-on-primary-container shadow-sm'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    {color === 'BOTH' && <span className="material-symbols-outlined text-body" aria-hidden="true">contrast</span>}
                    {color === 'WHITE' && <span className="w-2.5 h-2.5 rounded-full bg-white border border-gray-400" aria-hidden="true" />}
                    {color === 'BLACK' && <span className="w-2.5 h-2.5 rounded-full bg-gray-900 border border-gray-600" aria-hidden="true" />}
                    <span>{color}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Period: shortcuts beside the custom range */}
            <div className="pt-2 border-t border-outline-variant space-y-2 xl:pt-0 xl:border-t-0">
              <span id="import-period" className="text-caption font-semibold text-on-surface-variant">
                Period
              </span>
              <div role="group" aria-labelledby="import-period" className="flex flex-wrap gap-1.5">
                {periodShortcuts.map((shortcut) => {
                  const isSelected = shortcut.fromDate === fromDate && shortcut.toDate === toDate;
                  return (
                    <button
                      type="button"
                      key={shortcut.label}
                      aria-pressed={isSelected}
                      onClick={() => {
                        setFromDate(shortcut.fromDate);
                        setToDate(shortcut.toDate);
                      }}
                      className={`px-2.5 py-1 rounded-lg border text-caption font-semibold transition cursor-pointer ${
                        isSelected
                          ? 'bg-primary-container border-primary text-on-primary-container'
                          : 'border-outline-variant text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {shortcut.label}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <MonthPicker label="From month" value={fromDate} onChange={setFromDate} />
                <MonthPicker label="To month" value={toDate} onChange={setToDate} />
              </div>
            </div>
          </div>

          {errorMessage && <StatusBanner variant="error" message={errorMessage} className="whitespace-pre-line" />}

          {/* Submit Action Button */}
          <div className="space-y-2 pt-2">
            <button
              type="button"
              onClick={handleStartImport}
              disabled={!canStartImport || isRunning || isStarting}
              className="w-full py-3.5 bg-primary-container hover:bg-primary disabled:opacity-50 text-on-primary-container font-bold text-body rounded-xl transition shadow-sm flex items-center justify-center space-x-2 cursor-pointer disabled:cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-section" aria-hidden="true">rocket_launch</span>
              <span>
                {isRunning ? 'Import Job Active...' : 'Start Import'}
              </span>
            </button>
          </div>
        </div>

        {/* Live Job Status Monitor Card (5 cols on desktop) */}
        <div className="xl:col-span-5 bg-surface-container-low p-6 rounded-2xl border border-outline-variant shadow-xl flex flex-col justify-between space-y-4">
          <div>
            <h3 className="text-body font-bold text-on-surface border-b border-outline-variant pb-3 flex items-center justify-between">
              <span className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-emphasis" aria-hidden="true">monitoring</span>
                <span>Import status</span>
              </span>
              {activeJob && (
                <span className="text-caption text-on-surface-variant flex items-center gap-1">
                  <span className="material-symbols-outlined text-caption" aria-hidden="true">timer</span>
                  <span>{elapsedSeconds}s</span>
                </span>
              )}
            </h3>

            {!activeJob ? (
              <div className="py-12 text-center space-y-4">
                <div className="w-16 h-16 rounded-2xl bg-surface-container-lowest border border-outline-variant flex items-center justify-center mx-auto text-on-surface-variant shadow-inner">
                  <span className="material-symbols-outlined text-page" aria-hidden="true">cloud_download</span>
                </div>
                <div className="space-y-1">
                  <h4 className="text-body font-semibold text-on-surface">No import yet.</h4>
                  <p className="text-caption text-on-surface-variant max-w-xs mx-auto">
                    Press &quot;Start Import&quot; to bring in your games.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-5 pt-3">
                {isRunning && (activeJob.adopted || activeJob.resumed) && (
                  <p role="status" className="text-body text-on-surface">
                    {activeJob.adopted && !activeJob.resumed ? (
                      <>
                        An import for this account is already running (
                        {periodWords(activeJob.fromDate, activeJob.toDate).replace(/^in the /, '') || 'all time'}). Your
                        games will appear here when it finishes.
                      </>
                    ) : (
                      'An import for this account is already running.'
                    )}
                  </p>
                )}

                <div className="flex items-center justify-between text-caption font-bold">
                  <span className="text-on-surface flex items-center gap-2 truncate max-w-[200px]">
                    {isRunning && <span className="w-2.5 h-2.5 rounded-full bg-amber-accent animate-ping" />}
                    {activeJob.status === 'COMPLETED' && (
                      <span className="material-symbols-outlined text-primary text-emphasis" aria-hidden="true">task_alt</span>
                    )}
                    {activeJob.status === 'FAILED' && (
                      <span className="material-symbols-outlined text-error text-emphasis" aria-hidden="true">error</span>
                    )}
                    <span>Import Progress</span>
                  </span>
                  <span
                    role="status"
                    className={`px-2.5 py-1 rounded-md text-caption font-bold tracking-wide ${
                      activeJob.status === 'COMPLETED'
                        ? 'bg-primary/20 text-primary border border-primary/30'
                        : activeJob.status === 'FAILED'
                        ? 'bg-error-container/20 text-error border border-error-container/30'
                        : 'bg-amber-accent/20 text-amber-accent border border-amber-accent/30'
                    }`}
                  >
                    {STATUS_WORDS[activeJob.status]}
                  </span>
                </div>

                {/* Shimmer activity progress bar */}
                {isRunning && (
                  <div className="w-full bg-surface-container-lowest h-2 rounded-full overflow-hidden border border-outline-variant relative">
                    <div className="h-full bg-gradient-to-r from-primary/20 via-primary to-primary/20 animate-pulse w-full" />
                  </div>
                )}

                {/* Metrics Grid */}
                <div className="grid grid-cols-2 gap-3 pt-2 text-center">
                  <div className="bg-surface-container-lowest p-3.5 rounded-xl border border-outline-variant">
                    <span className="text-caption text-on-surface-variant uppercase tracking-wider">Imported</span>
                    <div data-mono className="text-emphasis font-bold text-primary mt-1">
                      {activeJob.gamesImported.toLocaleString()}
                    </div>
                  </div>

                  <div className="bg-surface-container-lowest p-3.5 rounded-xl border border-outline-variant">
                    <span className="text-caption text-on-surface-variant uppercase tracking-wider">Already imported</span>
                    <div data-mono className="text-emphasis font-bold text-on-surface mt-1">
                      {activeJob.gamesSkipped.toLocaleString()}
                    </div>
                  </div>
                </div>

                {/* Engine Analysis Indicator */}
                {activeJob.analysisStatus === 'ANALYZING' && (
                  <div className="p-3 bg-primary/10 border border-primary/30 rounded-xl flex items-center gap-2.5 text-caption text-primary">
                    <span className="material-symbols-outlined animate-spin text-emphasis" aria-hidden="true">sync</span>
                    <span>Analysis active in background...</span>
                  </div>
                )}

                {foundNothing && (
                  <p role="status" className="text-body text-on-surface">
                    No games found for {jobName}
                    {periodWords(activeJob.fromDate, activeJob.toDate) &&
                      ` ${periodWords(activeJob.fromDate, activeJob.toDate)}`}
                    . Choose a longer period to widen the search.
                  </p>
                )}

                {isImported && (
                  <div className="p-4 bg-surface-container border border-primary/40 rounded-xl space-y-3">
                    <p className="text-caption text-on-surface-variant">
                      {activeJob.analysisStatus === 'ANALYZING'
                        ? 'Candidate positions are being analyzed in the background.'
                        : activeJob.analysisStatus === 'COMPLETED'
                          ? 'Analysis complete.'
                          : activeJob.analysisStatus === 'FAILED'
                            ? 'Analysis failed.'
                            : 'Analysis runs when you start it.'}
                    </p>
                    {preparation?.state === 'RUNNING' && (
                      <p role="status" className="text-caption text-on-surface-variant">
                        Getting your games ready for similar-position search: {preparation.preparedPositions} of{' '}
                        {preparation.totalPositions} positions.
                      </p>
                    )}
                    {preparation?.state === 'PARTLY_FAILED' && (
                      <p role="status" className="text-caption text-on-surface-variant">
                        Some positions couldn&apos;t be prepared for similar-position search.
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          notifyImportCompleted();
                          onNavigateTab?.('weaknesses');
                        }}
                        className="px-3.5 py-2 bg-primary-container hover:bg-primary text-on-primary-container font-bold text-caption rounded-lg transition shadow-sm cursor-pointer"
                      >
                        Fetch weaknesses
                      </button>
                      {/* shortcut: analysis still starts here; FE-5 (#916) moves it and removes this button. */}
                      {canTriggerAnalysis && (
                        <button
                          type="button"
                          onClick={handleTriggerAnalysis}
                          disabled={isTriggeringAnalysis}
                          className="px-3.5 py-2 bg-surface-container-high hover:bg-surface-container-highest disabled:opacity-50 text-on-surface font-bold text-caption rounded-lg transition shadow-sm border border-outline-variant cursor-pointer disabled:cursor-not-allowed"
                        >
                          {activeJob.analysisStatus === 'FAILED' ? 'Retry analysis' : 'Analyze imported positions'}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {activeJob.status === 'FAILED' && (
                  <StatusBanner
                    variant="error"
                    message={failureSentence(activeJob.failureReason, jobName)}
                    action={{ label: 'Retry', onClick: handleStartImport }}
                  />
                )}

                {connection === 'reconnecting' && (
                  <p role="status" className="text-caption text-amber-accent">
                    Reconnecting…
                  </p>
                )}
                {connection === 'unreachable' && (
                  <StatusBanner
                    variant="warning"
                    message="Can't reach ChessProbe right now"
                    action={{
                      label: 'Try again',
                      onClick: () => {
                        setConnection('reconnecting');
                        setRetryCount((count) => count + 1);
                      },
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
