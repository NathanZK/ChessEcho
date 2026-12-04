'use client';

import React, { useCallback, useState } from 'react';
import { AccountNeeded, BoardCardGrid } from './BoardCardGrid';
import { LongDecisionBoardCard, SPEED_NAMES } from './LongDecisionBoardCard';
import { StatusBanner } from './StatusBanner';
import { usePagedList } from '@/hooks/usePagedList';
import { fetchLongDecisions, type LongDecisionOccurrence, type LongDecisionTimeControl } from '@/services/api';
import { DECISION_NAMES, DECISION_TIMING_THRESHOLDS_SECONDS } from '@/utils/severityNames';

type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error';
type AccountStatus = 'loading' | 'connected' | 'unconnected' | 'error';
type MinSeverity = keyof typeof DECISION_NAMES;
type Speed = LongDecisionTimeControl | 'ALL';

interface LongDecisionsViewProps {
  accountId?: string;
  sessionStatus: SessionStatus;
  accountStatus: AccountStatus;
  onRetryAccountLoad?: () => void;
  onNavigateImport?: () => void;
  onExplorePosition?: (occurrence: LongDecisionOccurrence) => boolean | void;
  onFindSimilar?: (fen: string, excludeGameId?: string) => void;
}

const PAGE_SIZE = 20;
const DEFAULT_SEVERITY: MinSeverity = 'SIGNIFICANT';
const SPEEDS = Object.keys(SPEED_NAMES) as LongDecisionTimeControl[];
const SEVERITY_OPTIONS: Array<{ value: MinSeverity; label: string }> = [
  { value: 'SIGNIFICANT', label: `${DECISION_NAMES.SIGNIFICANT} and above` },
  { value: 'MINOR', label: `${DECISION_NAMES.MINOR} and above` },
  { value: 'CRITICAL', label: `${DECISION_NAMES.CRITICAL} only` },
];
const decisionId = (decision: LongDecisionOccurrence) => decision.id;

function bandLine(speed: LongDecisionTimeControl): string {
  const seconds = DECISION_TIMING_THRESHOLDS_SECONDS[speed];
  return `${SPEED_NAMES[speed]}: ${DECISION_NAMES.SIGNIFICANT} from ${seconds.SIGNIFICANT} s, ${DECISION_NAMES.CRITICAL} from ${seconds.CRITICAL} s`;
}

function Filters({ speed, severity, onSpeed, onSeverity }: {
  speed: Speed;
  severity: MinSeverity;
  onSpeed: (speed: Speed) => void;
  onSeverity: (severity: MinSeverity) => void;
}) {
  return (
    <section role="region" aria-label="Filter decisions" className="space-y-3 rounded-xl border border-outline-variant/80 bg-surface-container-low p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Speed" className="flex rounded-lg border border-outline-variant bg-surface-container-lowest p-0.5 text-caption">
          {(['ALL', ...SPEEDS] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={speed === value}
              onClick={() => onSpeed(value)}
              className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                speed === value ? 'bg-surface-container text-primary' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {value === 'ALL' ? 'All' : SPEED_NAMES[value]}
            </button>
          ))}
        </div>
        <select
          aria-label="Severity"
          value={severity}
          onChange={(event) => onSeverity(event.target.value as MinSeverity)}
          className="bg-surface-container border border-outline-variant rounded-lg px-2.5 py-1 text-caption text-on-surface cursor-pointer"
        >
          {SEVERITY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </div>
      <div className="space-y-0.5 text-caption text-on-surface-variant">
        {(speed === 'ALL' ? SPEEDS : [speed]).map((value) => (
          <p key={value}>{bandLine(value)}</p>
        ))}
      </div>
    </section>
  );
}

function useDecisionPages(accountId: string | undefined, speed: Speed, severity: MinSeverity) {
  const fetchPage = useCallback(
    async (page: number) => {
      const result = await fetchLongDecisions(
        accountId ?? '',
        { minSeverity: severity, timeControl: speed === 'ALL' ? undefined : speed },
        page,
        PAGE_SIZE
      );
      return { rows: result.content, hasMore: result.hasNext };
    },
    [accountId, speed, severity]
  );
  return usePagedList(accountId ? fetchPage : null, decisionId);
}

export const LongDecisionsView: React.FC<LongDecisionsViewProps> = (props) => {
  const { sessionStatus, accountStatus } = props;
  const [speed, setSpeed] = useState<Speed>('ALL');
  const [severity, setSeverity] = useState<MinSeverity>(DEFAULT_SEVERITY);
  const connectedId = sessionStatus === 'authenticated' && accountStatus === 'connected' ? props.accountId : undefined;
  const pages = useDecisionPages(connectedId, speed, severity);

  const clearFilters = () => {
    setSpeed('ALL');
    setSeverity(DEFAULT_SEVERITY);
  };

  const renderBody = () => {
    if (sessionStatus === 'loading' || (sessionStatus === 'authenticated' && accountStatus === 'loading')) {
      return <StatusBanner variant="loading" message="Loading your positions…" />;
    }
    if (sessionStatus === 'error') {
      // The session check runs once on load, so only a reload asks again.
      return <StatusBanner variant="error" message="We couldn't load your positions." action={{ label: 'Retry', onClick: () => window.location.reload() }} />;
    }
    if (sessionStatus === 'authenticated' && accountStatus === 'error') {
      return <StatusBanner variant="error" message="We couldn't load your positions." action={{ label: 'Retry', onClick: props.onRetryAccountLoad }} />;
    }
    if (!connectedId) {
      return <AccountNeeded signedOut={sessionStatus === 'unauthenticated'} tab="long-decisions" onGoToImport={props.onNavigateImport} />;
    }
    return (
      <BoardCardGrid
        loadingMessage="Loading your positions…"
        isLoading={pages.isLoading}
        failed={pages.failed}
        onRetry={pages.reload}
        isEmpty={pages.rows.length === 0}
        emptyMessage="No long decisions found with these filters."
        onClearFilters={clearFilters}
        hasMore={pages.hasMore}
        isLoadingMore={pages.isLoadingMore}
        loadMoreFailed={pages.loadMoreFailed}
        onLoadMore={pages.loadMore}
      >
        {pages.rows.map((occurrence) => (
          <LongDecisionBoardCard
            key={occurrence.id}
            occurrence={occurrence}
            onExplorePosition={props.onExplorePosition}
            onFindSimilar={props.onFindSimilar}
          />
        ))}
      </BoardCardGrid>
    );
  };

  return (
    <section className="space-y-4" aria-labelledby="decision-timing-title">
      <section className="space-y-1 border-b border-outline-variant pb-4">
        <h2 id="decision-timing-title" className="text-section md:text-page font-bold tracking-tight text-on-surface">Decision Timing</h2>
        <p className="text-caption text-on-surface-variant">Decision time, not move quality.</p>
      </section>
      <Filters speed={speed} severity={severity} onSpeed={setSpeed} onSeverity={setSeverity} />
      {renderBody()}
    </section>
  );
};
