'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PositionProgressView, ProgressReportView } from './PositionProgressView';
import {
  clusterReport,
  headlineText,
  NO_DATED_GAMES_TEXT,
  noDatedGamesText,
  notAnalysedText,
  TREND_WORDS,
  weaknessTitle,
} from './progressReports';
import { SectionHeader } from './SectionHeader';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import { StatusBanner } from './StatusBanner';
import { singlePosition } from './PracticePuzzlesView';
import { NOTHING_TO_PRACTISE, REBUILT } from './WeaknessLibraryView';
import type { Puzzle } from '@/types/puzzle';
import { errorMessageOf } from '@/utils/errorMessage';
import {
  fetchClusterProgress,
  fetchClusterProgressRows,
  fetchPracticedPositions,
  fetchPuzzles,
  type ClusterProgressRow,
  type PracticedPosition,
  type PracticeProgressSummary,
  type SessionState,
} from '../services/api';
import { authPageHrefForTab } from '@/utils/postAuthRedirect';
import { EVALUATION_LOSS_LOWER_BOUNDS_PAWNS } from '@/utils/severityNames';

interface ProgressViewProps {
  session: {
    sessionStatus: SessionState['status'];
    accountStatus: 'loading' | 'connected' | 'unconnected' | 'error';
    /** The connected account; no progress is requested without it. */
    connectedAccount?: { id: string };
    retryAccountLoad: () => void;
  };
  onNavigateTab: (tab: 'import' | 'weaknesses') => void;
  /** Opens the shared practice view on [puzzle]; [scoped] when [queue] is one weakness's positions. */
  onPractise: (puzzle: Puzzle, queue: Puzzle[], scoped: boolean) => void;
}

type Selection = { cluster: ClusterProgressRow } | { position: PracticedPosition };

type Rows =
  | { status: 'loaded'; clusters: ClusterProgressRow[]; positions: PracticedPosition[] }
  | { status: 'error' };

const LOADING = <StatusBanner variant="loading" message="Loading your progress…" />;

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <StatusBanner variant="error" message="We couldn't load your progress." action={{ label: 'Retry', onClick: onRetry }} />
  );
}

function SignInPrompt() {
  const link = 'px-4 py-2 rounded-xl text-body font-medium transition';
  return (
    <div className="py-16 text-center space-y-4">
      <p className="text-body text-on-surface-variant">Sign in to see your progress.</p>
      <div className="flex justify-center gap-3">
        <a href={authPageHrefForTab('/login', 'progress')} className={`${link} bg-primary text-on-primary-container`}>
          Sign in
        </a>
        <a href={authPageHrefForTab('/register', 'progress')} className={`${link} border border-outline-variant text-on-surface`}>
          Register
        </a>
      </div>
    </div>
  );
}

function Row({ onOpen, onPractise, children }: { onOpen: () => void; onPractise: () => void; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3">
      <button
        type="button"
        onClick={onOpen}
        className="flex-1 flex flex-wrap items-center gap-x-6 gap-y-1 text-left text-body p-4 rounded-xl border border-outline-variant bg-surface-container-low hover:bg-surface-container transition cursor-pointer"
      >
        {children}
      </button>
      <button
        type="button"
        onClick={onPractise}
        className={CARD_PRIMARY_BUTTON}
      >
        Practise
      </button>
    </li>
  );
}

/** Headline rate, trend and games, as both sections write them. */
function Measures({ headline, row }: { headline: string | null; row: PracticeProgressSummary }) {
  const games = row.gamesBefore + row.gamesAfter;
  return (
    <>
      {headline && <span className="font-semibold text-on-surface">{headline}</span>}
      <span className="text-on-surface-variant">{TREND_WORDS[row.trend]}</span>
      <span className="text-outline">{games} {games === 1 ? 'game' : 'games'}</span>
    </>
  );
}

function ProgressRows({
  clusters,
  positions,
  onSelect,
  onPractise,
  onNavigateWeaknesses,
}: {
  clusters: ClusterProgressRow[];
  positions: PracticedPosition[];
  onSelect: (selection: Selection) => void;
  onPractise: (selection: Selection) => void;
  onNavigateWeaknesses: () => void;
}) {
  return (
    <>
      {clusters.length === 0 ? (
        <StatusBanner
          variant="empty"
          message="You haven't practised a weakness yet. Practise one in the Weakness Library to see your progress here."
          action={{ label: 'Go to Weakness Library', onClick: onNavigateWeaknesses }}
        />
      ) : (
        <ul className="space-y-3">
          {clusters.map((row) => (
            <Row key={row.clusterId} onOpen={() => onSelect({ cluster: row })} onPractise={() => onPractise({ cluster: row })}>
              <span className="w-48 font-bold text-on-surface">{weaknessTitle(row)}</span>
              {row.headlineBand && <Measures headline={headlineText(row.headlineBand, row, 0)} row={row} />}
              {row.unevaluatedOccurrences > 0 && <span className="text-amber-400">{notAnalysedText(row)}</span>}
              {noDatedGamesText(row) && <span className="text-outline">{noDatedGamesText(row)}</span>}
            </Row>
          ))}
        </ul>
      )}
      {positions.length > 0 && (
        <section aria-labelledby="exact-positions-heading" className="space-y-3">
          <h3 id="exact-positions-heading" className="text-section font-bold text-on-surface">Exact positions</h3>
          <ul className="space-y-3">
            {positions.map((row) => (
              <Row
                key={`${row.positionId}:${row.playerColor}`}
                onOpen={() => onSelect({ position: row })}
                onPractise={() => onPractise({ position: row })}
              >
                <span className="w-full">
                  <span className="font-bold text-on-surface">As {row.playerColor === 'WHITE' ? 'White' : 'Black'}</span>
                  <span data-mono className="ml-3 text-caption text-outline">{row.fen}</span>
                </span>
                {/* A practised position has no rate on either side only when none of its games is dated. */}
                <Measures headline={headlineText(row.headlineBand, row, 1) ?? NO_DATED_GAMES_TEXT} row={row} />
              </Row>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function ProgressDetail({
  selection,
  accountId,
  onClose,
}: {
  selection: Selection;
  accountId: string;
  /** [reloadList] when a weakness graph failed: a rebuild may have replaced that weakness, which Retry cannot cure. */
  onClose: (reloadList: boolean) => void;
}) {
  const graphFailed = useRef(false);
  const cluster = 'cluster' in selection ? selection.cluster : null;
  const loadCluster = useCallback(async () => {
    if (!cluster) throw new Error('No weakness selected');
    try {
      const report = clusterReport(await fetchClusterProgress(cluster.clusterId, accountId), cluster);
      graphFailed.current = false;
      return report;
    } catch (error) {
      graphFailed.current = true;
      throw error;
    }
  }, [cluster, accountId]);
  const shared = {
    sessionStatus: 'authenticated' as const,
    backLabel: 'Back to Progress',
    onBack: () => onClose(graphFailed.current),
  };

  if ('position' in selection) {
    const { positionId, playerColor, headlineBand } = selection.position;
    return (
      <PositionProgressView
        {...shared}
        positionId={positionId}
        playerColor={playerColor}
        minEvalLoss={EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[headlineBand]}
        accountId={accountId}
      />
    );
  }
  return (
    <ProgressReportView
      {...shared}
      load={loadCluster}
      hasAccount
      title={weaknessTitle(selection.cluster)}
      subtitle="Your history across the positions in this weakness."
      subject="this progress graph"
    />
  );
}

/** The signed-in account's practised weaknesses and exact positions, in the server's order. */
function AccountProgress({ accountId, onNavigateWeaknesses, onPractise }: {
  accountId: string;
  onNavigateWeaknesses: () => void;
  onPractise: ProgressViewProps['onPractise'];
}) {
  const [rows, setRows] = useState<Rows | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const practising = useRef(false);
  // Leaving Progress unmounts it: an answer that arrives later must not open practice over the page you went to.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    // Deferred so that an effect torn down at once (React strict mode) sends no request.
    queueMicrotask(() => {
      if (!current) return;
      Promise.all([fetchClusterProgressRows(accountId), fetchPracticedPositions(accountId)])
        .then(([clusters, positions]) => {
          if (current) setRows({ status: 'loaded', clusters, positions });
        })
        .catch(() => {
          // Rows already on screen stay when reading them again fails.
          if (current) setRows((shown) => (shown?.status === 'loaded' ? shown : { status: 'error' }));
        });
    });
    return () => {
      current = false;
    };
  }, [accountId, retryToken]);

  const readAgain = () => setRetryToken((token) => token + 1);

  /** A weakness opens its own queue, as from the Library; an exact position opens on its own. */
  const practise = async (chosen: Selection) => {
    setPracticeError(null);
    if ('position' in chosen) {
      const { positionId, fen, playerColor } = chosen.position;
      const puzzle = singlePosition(`progress-${positionId}`, fen, { positionId, playerColor, openingTitle: 'Practised position', practised: true });
      onPractise(puzzle, [puzzle], false);
      return;
    }
    if (practising.current) return;
    practising.current = true;
    try {
      const queue = await fetchPuzzles(accountId, { clusterId: chosen.cluster.clusterId });
      if (!mounted.current) return;
      if (queue[0]) onPractise(queue[0], queue, true);
      else setPracticeError(NOTHING_TO_PRACTISE);
    } catch (error) {
      if (!mounted.current) return;
      const superseded = errorMessageOf(error) === 'CLUSTER_SUPERSEDED';
      // A rebuild replaced the weakness since the rows were read: say so and read them again.
      setPracticeError(superseded ? REBUILT : "We couldn't open practice for this weakness. Please try again.");
      if (superseded) readAgain();
    } finally {
      practising.current = false;
    }
  };

  if (!rows) return LOADING;
  if (rows.status === 'error') {
    return (
      <LoadFailed
        onRetry={() => {
          setRows(null);
          readAgain();
        }}
      />
    );
  }
  return (
    <>
      {practiceError && <StatusBanner variant="error" message={practiceError} />}
      <ProgressRows
        clusters={rows.clusters}
        positions={rows.positions}
        onSelect={setSelection}
        onPractise={(chosen) => void practise(chosen)}
        onNavigateWeaknesses={onNavigateWeaknesses}
      />
      {selection && (
        <ProgressDetail
          selection={selection}
          accountId={accountId}
          onClose={(reloadList) => {
            setSelection(null);
            if (reloadList) readAgain();
          }}
        />
      )}
    </>
  );
}

function ProgressContent({ session, onNavigateTab, onPractise }: ProgressViewProps) {
  const { sessionStatus, accountStatus } = session;
  if (sessionStatus === 'unauthenticated') return <SignInPrompt />;
  if (sessionStatus === 'error') return <LoadFailed onRetry={() => window.location.reload()} />;
  if (sessionStatus === 'loading' || accountStatus === 'loading') return LOADING;
  if (accountStatus === 'error') return <LoadFailed onRetry={session.retryAccountLoad} />;
  const accountId = session.connectedAccount?.id;
  if (!accountId) {
    return (
      <StatusBanner
        variant="empty"
        message="Connect your Chess.com account on the Import page to see your progress."
        action={{ label: 'Go to Import', onClick: () => onNavigateTab('import') }}
      />
    );
  }
  // Keyed so another account never shows the previous one's rows or open graph.
  return (
    <AccountProgress
      key={accountId}
      accountId={accountId}
      onNavigateWeaknesses={() => onNavigateTab('weaknesses')}
      onPractise={onPractise}
    />
  );
}

export function ProgressView(props: ProgressViewProps) {
  return (
    <section className="space-y-6" aria-labelledby="progress-title">
      <SectionHeader id="progress-title" title="Progress" />
      <ProgressContent {...props} />
    </section>
  );
}
