'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Flag, RefreshCw, X } from 'lucide-react';
import { AccountNeeded } from './BoardCardGrid';
import { AnalyzeGamesControl, replacesContent } from './AnalyzeGamesControl';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import { ClusterVariationsModal } from './ClusterVariationsModal';
import { StatusBanner } from './StatusBanner';
import { WeaknessClusterCard } from './WeaknessClusterCard';
import { useClusterLibrary } from '@/hooks/useClusterLibrary';
import type { AccountAnalysisControl } from '@/hooks/useAccountAnalysis';
import { useSimilarityPreparation } from '@/hooks/useSimilarityPreparation';
import { fetchPuzzles, type RecurringWeaknessResponse } from '@/services/api';
import type { Puzzle } from '@/types/puzzle';
import { errorMessageOf } from '@/utils/errorMessage';
import { authPageHref } from '@/utils/postAuthRedirect';

/** What the library needs back after practice or Similar Positions took the user away from it. */
export interface LibraryPracticeContext {
  practisedClusterId?: string;
  openClusterId?: string;
}

export interface WeaknessLibraryViewProps {
  accountId?: string;
  username?: string;
  analysis?: AccountAnalysisControl;
  sessionStatus?: 'loading' | 'authenticated' | 'unauthenticated' | 'error';
  accountStatus?: 'loading' | 'connected' | 'unconnected' | 'error';
  onSelectPractice: (puzzle: Puzzle, fullList?: Puzzle[], context?: LibraryPracticeContext) => void;
  onFindSimilar?: (fen: string) => void;
  onNavigateImport?: () => void;
  onRetryAccountLoad?: () => void;
  onWeaknessCountChange?: (count: number) => void;
  refreshKey?: number;
  /** The weakness practised just before this visit, to say if a rebuild replaced it. */
  practisedClusterId?: string;
  onPractisedChecked?: () => void;
  /** The weakness whose variations were open when the user left. */
  openClusterId?: string;
  onOpenClusterChange?: (clusterId: string | null) => void;
}

const REBUILT = 'These clusters were rebuilt.';
const REBUILT_WHILE_PRACTISING = 'These clusters were rebuilt while you were practising.';
const LOADING = 'Loading Weakness Clusters...';
const NOTHING_TO_PRACTISE = 'No verified engine solutions available to practice for this cluster.';

/** The open variations dialog is a history entry (same address), so browser Back closes it. */
function useDialogEntry(restored?: string) {
  const [openId, setOpenId] = useState<string | null>(() => window.history.state?.variations ?? restored ?? null);

  const initialIdRef = useRef(openId);
  useEffect(() => {
    // A dialog reopened by "Back to Weakness Library" gets its own entry again, so browser Back closes it.
    const initial = initialIdRef.current;
    if (initial && window.history.state?.variations !== initial) window.history.pushState({ variations: initial, pushed: true }, '');
    const onPopState = () => setOpenId(window.history.state?.variations ?? null);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const open = (id: string) => {
    window.history.pushState({ variations: id, pushed: true }, '');
    setOpenId(id);
  };
  const close = () => {
    if (window.history.state?.pushed) window.history.back();
    else if (window.history.state?.variations) window.history.replaceState(null, '');
    setOpenId(null);
  };
  return { openId, open, close };
}

function Library({
  accountId,
  username,
  isGuest,
  onSelectPractice,
  onFindSimilar,
  onWeaknessCountChange,
  refreshKey,
  practisedClusterId,
  onPractisedChecked,
  openClusterId,
  onOpenClusterChange,
  analysis,
  onNavigateImport,
}: WeaknessLibraryViewProps & { isGuest: boolean }) {
  const dialog = useDialogEntry(openClusterId);
  const [note, setNote] = useState<string | null>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const [practisingId, setPractisingId] = useState<string | null>(null);
  const practisedRef = useRef(practisedClusterId);

  const handleLoaded = (clusters: RecurringWeaknessResponse[]) => {
    onWeaknessCountChange?.(clusters.length);
    const has = (id: string) => clusters.some((cluster) => cluster.clusterId === id);
    const practised = practisedRef.current;
    practisedRef.current = undefined;
    if (practised) onPractisedChecked?.();
    if (practised && !has(practised)) setNote(REBUILT_WHILE_PRACTISING);
    if (dialog.openId && !has(dialog.openId)) {
      dialog.close();
      setNote((current) => current ?? REBUILT);
    }
  };

  const state = useClusterLibrary({ accountId, username, refreshKey, onLoaded: handleLoaded });
  const { library, job } = state;

  const preparation = useSimilarityPreparation(accountId ? { accountId } : { username });
  const isPreparing = preparation?.state === 'RUNNING';
  const buildDisabled = state.isBuilding || state.isStarting || isPreparing;

  // Positions analysed since the clusters were read count as new games, so the list is read again when a run ends.
  const analysisState = analysis?.status?.state;
  const seenAnalysisState = useRef(analysisState);
  const { load } = state;
  useEffect(() => {
    const previous = seenAnalysisState.current;
    seenAnalysisState.current = analysisState;
    if (previous === 'RUNNING' && analysisState !== 'RUNNING') void load();
  }, [analysisState, load]);

  // Nothing analysed: a build would find nothing, so the control takes the place of the offer to build.
  const notAnalysed = replacesContent(analysis, 'library');

  const { openId } = dialog;
  useEffect(() => {
    onOpenClusterChange?.(openId);
  }, [openId, onOpenClusterChange]);

  const openCluster = library?.clusters.find((cluster) => cluster.clusterId === openId);

  const handleSuperseded = useCallback(() => {
    setNote(REBUILT);
    void state.load();
  }, [state]);

  // An answer for a Library or a dialog the user has since left must not take them to practice.
  const mountedRef = useRef(false);
  const openIdRef = useRef(openId);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    openIdRef.current = openId;
  }, [openId]);

  /** Opens Practice Puzzles on this weakness alone, at `positionId` or at its first puzzle. */
  const practise = async (clusterId: string, positionId?: string) => {
    if (practisingId) return;
    const from = openIdRef.current;
    const isStale = () => !mountedRef.current || openIdRef.current !== from;
    setPracticeError(null);
    setPractisingId(clusterId);
    try {
      const queue = await fetchPuzzles((accountId ?? username) as string, { clusterId });
      if (isStale()) return;
      const puzzle = queue[positionId ? queue.findIndex((item) => item.puzzleId === positionId) : 0];
      if (!puzzle) setPracticeError(NOTHING_TO_PRACTISE);
      else onSelectPractice(puzzle, queue, { practisedClusterId: clusterId, openClusterId: from ?? undefined });
    } catch (err: unknown) {
      if (isStale()) return;
      const message = errorMessageOf(err) ?? 'Failed to launch practice for this cluster.';
      if (message !== 'CLUSTER_SUPERSEDED') setPracticeError(message);
      else {
        if (from) dialog.close();
        handleSuperseded();
      }
    } finally {
      setPractisingId(null);
    }
  };

  const built = library?.freshness.built ?? false;
  const newGames = library?.freshness.newAnalyzedGames ?? 0;
  const isEmpty = library?.clusters.length === 0;
  const buildButton = (
    <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={buildDisabled} onClick={() => void state.start(false)}>
      Build clusters
    </button>
  );

  return (
    <>
      <AnalyzeGamesControl analysis={analysis} page="library" onNavigateImport={onNavigateImport} />
      {state.isBuilding && job && (
        <div className="p-4 bg-surface-container-high border border-primary/40 rounded-xl space-y-2 shadow-md">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-primary animate-spin" />
              <span className="text-caption font-bold text-on-surface">Discovering Recurring Weaknesses...</span>
              <span className="text-caption text-outline">(Stage: {job.stage})</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-caption font-bold text-primary">{job.progressPercent}%</span>
              <button
                type="button"
                onClick={() => void state.cancel()}
                disabled={state.isCancelling}
                className="px-2.5 py-1 text-caption text-error hover:bg-error-container/20 border border-error-container rounded-lg transition cursor-pointer"
              >
                {state.isCancelling ? 'Cancelling...' : 'Cancel Discovery'}
              </button>
            </div>
          </div>
          <div className="w-full bg-surface-container-lowest h-1.5 rounded-full overflow-hidden">
            <div className="bg-primary h-full transition-all duration-300" style={{ width: `${Math.max(5, Math.min(100, job.progressPercent))}%` }} />
          </div>
        </div>
      )}

      {job?.status === 'FAILED' && (
        <StatusBanner
          variant="error"
          title="Discovery Failed"
          message={job.errorMessage || 'Discovery job failed.'}
          action={isPreparing ? undefined : { label: 'Retry Discovery', onClick: () => void state.start(built) }}
          onDismiss={state.dismissJob}
        />
      )}
      {job?.status === 'COMPLETED' && job.warningMessage && (
        <StatusBanner variant="warning" title="Partial Discovery Results" message={job.warningMessage} onDismiss={state.dismissJob} />
      )}
      {state.jobError && <StatusBanner variant="error" message={state.jobError} onDismiss={state.dismissJobError} />}
      {state.loadError && (
        <StatusBanner
          variant="error"
          message={`Failed to load recurring weaknesses: ${state.loadError}`}
          action={{ label: 'Retry', onClick: state.retryLoad }}
        />
      )}
      {note && <StatusBanner variant="warning" message={note} onDismiss={() => setNote(null)} />}
      {practiceError && !openCluster && (
        <div role="alert" className="p-4 rounded-xl border border-error/30 bg-error/10 text-error text-caption flex items-center justify-between shadow-sm">
          <span>{practiceError}</span>
          <button type="button" onClick={() => setPracticeError(null)} className="text-error hover:text-error/80 cursor-pointer p-1" aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {isPreparing && preparation && (
        <p role="status" className="text-caption text-on-surface-variant">
          {`Getting your games ready for similar-position search: ${preparation.preparedPositions} of ${preparation.totalPositions} positions.`}
        </p>
      )}

      {state.isLoading ? (
        <StatusBanner variant="loading" message={LOADING} />
      ) : library && (
        <>
          {built && !notAnalysed && newGames > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-caption text-on-surface">
              <span>{`${newGames} new ${newGames === 1 ? 'game' : 'games'} since these clusters were built.`}</span>
              <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={buildDisabled} onClick={() => void state.start(true)}>
                Rebuild clusters
              </button>
            </div>
          )}
          {isEmpty && notAnalysed ? null : isEmpty ? (
            <div className="py-16 text-center space-y-4 bg-surface-container-low p-8 rounded-xl border border-outline-variant shadow-sm">
              <p className="text-body text-on-surface-variant">
                {built ? 'No recurring patterns found in your games yet.' : "Clusters haven't been built yet."}
              </p>
              {!built && buildButton}
            </div>
          ) : (
            <>
              {!built && !notAnalysed && <div>{buildButton}</div>}
              <div data-testid="weakness-cluster-container" className="grid grid-cols-1 items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
                {library.clusters.map((cluster) => (
                  <WeaknessClusterCard
                    key={cluster.clusterId}
                    cluster={cluster}
                    isStartingPractice={practisingId === cluster.clusterId}
                    onSeeVariations={() => {
                      setPracticeError(null);
                      dialog.open(cluster.clusterId);
                    }}
                    onPractice={() => void practise(cluster.clusterId)}
                  />
                ))}
              </div>
            </>
          )}
        </>
      )}

      {openCluster && (
        <ClusterVariationsModal
          key={openCluster.clusterId}
          cluster={openCluster}
          accountId={accountId}
          signInHref={isGuest ? authPageHref('/login', '/#weaknesses') : undefined}
          onClose={dialog.close}
          onPractice={(positionId) => void practise(openCluster.clusterId, positionId)}
          practiceError={practiceError}
          onFindSimilar={onFindSimilar}
          onSuperseded={() => {
            dialog.close();
            handleSuperseded();
          }}
        />
      )}
    </>
  );
}

/** Which library to show, or why there is none: nothing is read or built without an account or a guest's username. */
function LibraryForAccount(props: WeaknessLibraryViewProps) {
  const { accountId, username, sessionStatus, accountStatus, onNavigateImport, onRetryAccountLoad } = props;
  if (sessionStatus === 'loading') return <StatusBanner variant="loading" message={LOADING} />;
  if (accountStatus === 'error') {
    return (
      <StatusBanner
        variant="error"
        message="We couldn't load your account."
        action={onRetryAccountLoad && { label: 'Retry', onClick: onRetryAccountLoad }}
      />
    );
  }
  const isGuest = !accountId && sessionStatus === 'unauthenticated';
  if (isGuest) {
    return username ? (
      <Library key={username} {...props} accountId={undefined} isGuest />
    ) : (
      <AccountNeeded signedOut tab="weaknesses" onGoToImport={onNavigateImport} />
    );
  }
  if (sessionStatus === 'error') return null;
  if (accountId) return <Library key={accountId} {...props} username={undefined} isGuest={false} />;
  if (accountStatus === 'loading' || accountStatus === 'connected') return <StatusBanner variant="loading" message={LOADING} />;
  return <AccountNeeded signedOut={false} tab="weaknesses" onGoToImport={onNavigateImport} />;
}

export function WeaknessLibraryView(props: WeaknessLibraryViewProps) {
  return (
    <div className="space-y-4">
      <section className="border-b border-outline-variant pb-5 space-y-1.5">
        <h1 className="text-section md:text-page font-bold text-on-surface tracking-tight flex items-center gap-2">
          <Flag className="w-6 h-6 text-primary" />
          <span>Recurring Weakness Library</span>
        </h1>
        <p className="text-caption text-on-surface-variant max-w-2xl leading-relaxed">
          Recurring mistake patterns across your games, the most costly first.
        </p>
      </section>
      <LibraryForAccount {...props} />
    </div>
  );
}
