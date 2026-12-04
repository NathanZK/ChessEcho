'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Flag } from 'lucide-react';
import { AccountNeeded, BoardCardGrid } from './BoardCardGrid';
import { AnalyzeGamesControl, replacesContent } from './AnalyzeGamesControl';
import { StatusBanner } from './StatusBanner';
import { ExactPositionCard } from './ExactPositionCard';
import { ExactPositionGames } from './ExactPositionGames';
import { ExactPositionFilterBar, type ExactPositionFilters, type PhaseFilter, type SpeedFilter } from './ExactPositionFilterBar';
import { usePagedList } from '@/hooks/usePagedList';
import { fetchWeaknesses, type OccurrenceFilters, type WeaknessResponse } from '@/services/api';
import { DEFAULT_EVAL_LOSS_THRESHOLD } from '@/utils/gameAnalysisFilters';
import { adaptWeaknessToPuzzle, sideOf } from '@/utils/weaknessPuzzle';
import type { Puzzle, ColorFilter } from '@/types/puzzle';
import type { WeaknessColorFilter, WeaknessesListProps } from './WeaknessesList';

const PAGE_SIZE = 20;
const weaknessId = (weakness: WeaknessResponse) => `${weakness.positionId}-${sideOf(weakness)}`;
const normalizeColor = (color?: WeaknessColorFilter): ColorFilter => (!color || color === 'ALL' ? 'BOTH' : color);

/** The filters of this page. Colour, threshold and minimum mistakes are shared with the app; the rest are local. */
function useExactPositionFilters(props: WeaknessesListProps) {
  const [color, setColor] = useState<ColorFilter>(normalizeColor(props.activeColorFilter));
  const [phase, setPhase] = useState<PhaseFilter>('ALL');
  const [speed, setSpeed] = useState<SpeedFilter>('ALL');
  if (props.activeColorFilter && normalizeColor(props.activeColorFilter) !== color) {
    setColor(normalizeColor(props.activeColorFilter));
  }
  const value: ExactPositionFilters = {
    color,
    phase,
    speed,
    minEvalLoss: props.minEvalLoss ?? DEFAULT_EVAL_LOSS_THRESHOLD,
    minMistakeCount: props.minMistakeCount ?? 3,
  };
  const change = (next: Partial<ExactPositionFilters>) => {
    if (next.color !== undefined) {
      setColor(next.color);
      props.onColorFilterChange?.(next.color);
    }
    if (next.phase !== undefined) setPhase(next.phase);
    if (next.speed !== undefined) setSpeed(next.speed);
    if (next.minEvalLoss !== undefined) props.onMinEvalLossChange?.(next.minEvalLoss);
    if (next.minMistakeCount !== undefined) props.onMinMistakeCountChange?.(next.minMistakeCount);
  };
  const clear = () => change({ color: 'BOTH', phase: 'ALL', speed: 'ALL', minEvalLoss: DEFAULT_EVAL_LOSS_THRESHOLD, minMistakeCount: 3 });
  return { value, change, clear };
}

function useWeaknessPages(selector: string | undefined, filters: ExactPositionFilters, refreshKey?: number) {
  const { color, phase, speed, minEvalLoss, minMistakeCount } = filters;
  const fetchPage = useCallback(
    async (page: number) => {
      void refreshKey; // a new key means the server's figures changed, so ask again
      const occurrenceFilters: OccurrenceFilters = {
        phase: phase === 'ALL' ? undefined : phase,
        timeControl: speed === 'ALL' ? undefined : speed,
      };
      const rows = await fetchWeaknesses(selector ?? '', 'CHESS_COM', color, minEvalLoss, minMistakeCount, page, PAGE_SIZE, occurrenceFilters);
      // Each row keeps the query it came from, so a card never labels or lists figures under newer filters.
      return {
        rows: rows.map((weakness) => ({ weakness, minEvalLoss, occurrenceFilters })),
        hasMore: rows.length === PAGE_SIZE,
      };
    },
    [selector, color, phase, speed, minEvalLoss, minMistakeCount, refreshKey]
  );
  return usePagedList(selector ? fetchPage : null, rowId);
}

type Row = { weakness: WeaknessResponse; minEvalLoss: number; occurrenceFilters: OccurrenceFilters };
const rowId = (row: Row) => weaknessId(row.weakness);

function Header() {
  return (
    <section className="space-y-1 border-b border-outline-variant pb-4">
      <h1 className="flex items-center gap-2 text-section md:text-page font-bold tracking-tight text-on-surface">
        <Flag className="w-6 h-6 text-primary" />
        <span>Exact-Position Analysis</span>
      </h1>
      <p className="max-w-2xl text-caption leading-relaxed text-on-surface-variant">
        Positions where you repeatedly make sub-optimal moves across games.
      </p>
    </section>
  );
}

/** Positions appear as the analysis finds them: the loaded pages are re-read as its count grows, and when it ends. */
function useFoundPositions(analysis: WeaknessesListProps['analysis'], refresh: () => boolean, rows: unknown) {
  const progress = analysis?.status ? `${analysis.status.state} ${analysis.status.positionsAnalysed ?? ''}` : null;
  const seen = useRef(progress);
  const owed = useRef(false);
  useEffect(() => {
    const previous = seen.current;
    seen.current = progress;
    if (previous?.startsWith('RUNNING') && progress !== previous) owed.current = true;
    // A busy list refuses; the new rows it is busy fetching bring us back here.
    if (owed.current && refresh()) owed.current = false;
  }, [progress, refresh, rows]);
}

type Pages = ReturnType<typeof useWeaknessPages>;

function PositionGrid({ pages, selector, props, onClearFilters, onViewGames }: {
  pages: Pages;
  selector: string;
  props: WeaknessesListProps;
  onClearFilters: () => void;
  onViewGames: (row: Row) => void;
}) {
  const practise = (weakness: WeaknessResponse) => {
    const toPuzzle = (item: WeaknessResponse): Puzzle => adaptWeaknessToPuzzle(item, sideOf(item));
    props.onSelectPractice(toPuzzle(weakness), pages.rows.map((row) => toPuzzle(row.weakness)));
  };
  return (
    <BoardCardGrid
      testId="weakness-grid-container"
      loadingMessage="Loading positions…"
      isLoading={pages.isLoading}
      failed={pages.failed}
      onRetry={pages.reload}
      isEmpty={pages.rows.length === 0}
      emptyMessage="No recurring weaknesses found with these filters."
      onClearFilters={onClearFilters}
      hasMore={pages.hasMore}
      isLoadingMore={pages.isLoadingMore}
      loadMoreFailed={pages.loadMoreFailed}
      onLoadMore={pages.loadMore}
    >
      {pages.rows.map((row) => (
        <ExactPositionCard
          key={rowId(row)}
          weakness={row.weakness}
          accountSelector={selector}
          minEvalLoss={row.minEvalLoss}
          filters={row.occurrenceFilters}
          onPractice={() => practise(row.weakness)}
          onFindSimilar={props.onFindSimilar && (() => props.onFindSimilar?.(row.weakness.fen))}
          onViewGames={() => onViewGames(row)}
        />
      ))}
    </BoardCardGrid>
  );
}

export function ExactPositionView(props: WeaknessesListProps) {
  const { accountId, username, sessionStatus, accountStatus, onWeaknessCountChange } = props;
  const selector = accountId ?? username;
  const filters = useExactPositionFilters(props);
  const pages = useWeaknessPages(selector, filters.value, props.refreshKey);
  const [gamesRow, setGamesRow] = useState<Row | null>(null);
  const closeGames = useCallback(() => setGamesRow(null), []);

  useFoundPositions(props.analysis, pages.refresh, pages.rows);
  // Until the running analysis finds its first position, the progress line is all there is to say.
  const noneFoundYet = props.analysis?.status?.state === 'RUNNING' && pages.rows.length === 0 && !pages.failed;

  const count = pages.rows.length;
  useEffect(() => {
    onWeaknessCountChange?.(count);
  }, [count, onWeaknessCountChange]);

  const renderBody = () => {
    if (selector) {
      return (
        <>
          <AnalyzeGamesControl analysis={props.analysis} page="analysis" onNavigateImport={props.onNavigateImport} />
          {!replacesContent(props.analysis, 'analysis') && !noneFoundYet && (
            <PositionGrid pages={pages} selector={selector} props={props} onClearFilters={filters.clear} onViewGames={setGamesRow} />
          )}
        </>
      );
    }
    if (sessionStatus === 'loading' || accountStatus === 'loading') return <StatusBanner variant="loading" message="Loading positions…" />;
    if (sessionStatus === 'error') {
      // The session check runs once on load, so only a reload asks again.
      return <StatusBanner variant="error" message="We couldn't load your positions." action={{ label: 'Retry', onClick: () => window.location.reload() }} />;
    }
    if (accountStatus === 'error') {
      return <StatusBanner variant="error" message="We couldn't load your positions." action={{ label: 'Retry', onClick: props.onRetryAccountLoad }} />;
    }
    return <AccountNeeded signedOut={sessionStatus === 'unauthenticated'} tab="weakness-analysis" onGoToImport={props.onNavigateImport} />;
  };

  return (
    <div className="space-y-4">
      <Header />
      <ExactPositionFilterBar value={filters.value} onChange={filters.change} />
      {renderBody()}
      {gamesRow && selector && (
        <ExactPositionGames weakness={gamesRow.weakness} accountSelector={selector} filters={gamesRow.occurrenceFilters} onClose={closeGames} />
      )}
    </div>
  );
}
