'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SectionHeader } from './SectionHeader';
import { PositionInput, usePositionInput } from './PositionInput';
import { SimilarResults } from './SimilarResults';
import { AccountNeeded } from './BoardCardGrid';
import { StructuralAlphaControl } from './StructuralAlphaControl';
import { isDemo } from '@/demo/demoMode';
import type { PositionExplorationStart } from './ExplorePositionModal';
import type { AccountSummary, SimilarPositionsResponse } from '@/services/api';
import { useSimilarityPreparation } from '@/hooks/useSimilarityPreparation';
import {
  useClearOnAccountSwitch,
  useRefreshStaleSearch,
  useSimilarLink,
  useSimilarSearch,
  type SimilarMode,
  type SimilarSettings,
  type SimilarTarget,
} from '@/hooks/useSimilarSearch';
import { DEFAULT_SIMILARITY_ALPHA, SIMILAR_COUNTS, similarCountStore } from '@/utils/browserStores';

export interface SimilarPositionsReturnSnapshot {
  fenInput: string;
  searched: SimilarTarget | null;
  response: SimilarPositionsResponse | null;
  /** The search had not answered, or had failed, so it is run again on return. */
  unfinished?: boolean;
  activeAccountId: string | null;
  mode: SimilarMode;
  alpha: number;
}

export interface SimilarPositionsViewProps {
  connectedAccount?: AccountSummary;
  guestUsername?: string;
  /** The session or its accounts are still being read, so which account to search is not known yet. */
  accountLoading?: boolean;
  /** False while the page is kept mounted behind a practice view. */
  active?: boolean;
  onExplorePosition: (position: PositionExplorationStart) => void;
  onNavigateImport?: () => void;
  /** No session: the no-account state offers Sign in (PO-DEC-18), unless the page already does. */
  signedOut?: boolean;
  signInOffered?: boolean;
  onSnapshotChange?: (snapshot: SimilarPositionsReturnSnapshot | null) => void;
  initialSnapshot?: SimilarPositionsReturnSnapshot | null;
  /** A position another page asked to search; the link's `fen` is used when this is absent. */
  linked?: SimilarTarget;
  /** The one way back to the page that sent the position here. */
  back?: { label: string; onClick: () => void };
}

const refuseStartingPosition = (fen: string) =>
  fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR ') ? "The starting position is in every game, so it isn't searched." : null;

/** A slider drag sends one search once it settles, not one per step. */
const SLIDER_SETTLE_MS = 250;

const MODES: { mode: SimilarMode; label: string }[] = [
  { mode: 'STRUCTURAL', label: 'Structural' },
  { mode: 'DYNAMIC', label: 'Dynamic' },
];

function SearchSettings({ mode, limit, canSearch, onMode, onLimit }: {
  mode: SimilarMode;
  limit: number;
  canSearch: boolean;
  onMode: (mode: SimilarMode) => void;
  onLimit: (limit: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center rounded-xl bg-surface-container border border-outline-variant p-0.5 text-caption" role="group" aria-label="Retrieval Mode">
        {MODES.map((option) => (
          <button
            key={option.mode}
            type="button"
            aria-pressed={mode === option.mode}
            onClick={() => onMode(option.mode)}
            className={`px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${
              mode === option.mode ? 'bg-surface-container-high text-primary font-semibold shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <select
        aria-label="Results limit"
        value={limit}
        onChange={(event) => onLimit(Number(event.target.value))}
        className="bg-surface-container border border-outline-variant rounded-xl text-caption px-3 py-2.5 text-on-surface focus:outline-none focus:border-primary cursor-pointer"
      >
        {SIMILAR_COUNTS.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
      <button
        type="submit"
        disabled={!canSearch}
        className="inline-flex items-center gap-2 rounded-xl bg-primary-container hover:bg-primary px-5 py-2.5 text-body font-semibold text-on-primary-container shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer"
      >
        <span className="material-symbols-outlined text-emphasis" aria-hidden="true">search</span>
        <span>Search</span>
      </button>
    </div>
  );
}

function NoAccount({ onNavigateImport }: { onNavigateImport?: () => void }) {
  return (
    <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-outline-variant bg-surface-container-low p-8 text-center">
      <p className="text-body text-on-surface-variant">Connect your Chess.com account on the Import page to search your games.</p>
      <button type="button" onClick={onNavigateImport} className="rounded-xl border border-outline-variant bg-surface-container-high px-4 py-2 text-caption font-bold text-on-surface cursor-pointer">
        Go to Import
      </button>
    </div>
  );
}

/** The page's state: the typed position, the settings, the search and what carries them across visits. */
function useSimilarPage({ connectedAccount, guestUsername, accountLoading = false, active = true, onSnapshotChange, initialSnapshot, linked }: SimilarPositionsViewProps) {
  const accountId = connectedAccount?.id;
  const username = accountId ? undefined : guestUsername;
  const owner = accountLoading ? undefined : (accountId ?? username);
  const input = usePositionInput(initialSnapshot?.fenInput ?? '');
  const limit = useSyncExternalStore(similarCountStore.subscribe, similarCountStore.getSnapshot, similarCountStore.getServerSnapshot);
  const [mode, setMode] = useState<SimilarMode>(initialSnapshot?.mode ?? 'STRUCTURAL');
  const [alpha, setAlpha] = useState(initialSnapshot?.alpha ?? DEFAULT_SIMILARITY_ALPHA);
  const search = useSimilarSearch({ accountId, username }, initialSnapshot ?? undefined);
  const preparation = useSimilarityPreparation(mode === 'DYNAMIC' ? { accountId, username } : {});
  const sliderRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(sliderRef.current), []);

  const run = (target: SimilarTarget, change: Partial<SimilarSettings> = {}) => {
    clearTimeout(sliderRef.current);
    void search.run(target, { mode, alpha, limit, ...change });
  };
  /** The source game stays left out only while the same position is searched. */
  const searchPosition = (fen: string) =>
    run({ fen, excludeGameId: search.searched?.fen === fen ? search.searched.excludeGameId : undefined });
  const rerun = (change?: Partial<SimilarSettings>) => {
    if (search.searched) run(search.searched, change);
  };

  useSimilarLink({
    active,
    owner,
    linked,
    searched: search.searched,
    restored: initialSnapshot?.searched ?? null,
    onArrive: ({ fen, excludeGameId }) => {
      input.setFen(fen);
      // The same checks as a typed position, so a link that cannot be searched says why.
      const position = input.submit(refuseStartingPosition, fen);
      if (position) run({ fen: position.fen, excludeGameId });
    },
  });
  useClearOnAccountSwitch(owner, initialSnapshot?.activeAccountId ?? undefined, () => {
    input.setPgn('');
    search.reset();
  });

  const { searched, response, loading, failed } = search;
  const canComplete =
    response?.preparationState === 'RUNNING' && !loading && (preparation?.state === 'READY' || preparation?.state === 'PARTLY_FAILED');
  useRefreshStaleSearch({
    owner,
    unfinished: initialSnapshot?.unfinished ?? false,
    partialFor: canComplete ? (searched?.fen ?? null) : null,
    rerun: () => rerun(),
  });
  const fenInput = input.fen;
  const unfinished = loading || failed;
  useEffect(() => {
    onSnapshotChange?.({ fenInput, searched, response, unfinished, mode, alpha, activeAccountId: owner ?? null });
  }, [onSnapshotChange, fenInput, searched, response, unfinished, mode, alpha, owner]);

  return {
    owner,
    selector: accountId ?? username ?? '',
    input,
    limit,
    mode,
    alpha,
    search,
    preparation: searched ? preparation : null,
    rerun,
    searchIfPossible: (fen: string) => {
      if (owner) searchPosition(fen);
    },
    submit: (text?: string) => {
      const position = input.submit(refuseStartingPosition, text);
      if (position && owner) searchPosition(position.fen);
    },
    changeMode: (next: SimilarMode) => {
      if (next === mode) return;
      setMode(next);
      rerun({ mode: next });
    },
    changeAlpha: (next: number) => {
      setAlpha(next);
      clearTimeout(sliderRef.current);
      if (mode === 'STRUCTURAL') sliderRef.current = setTimeout(() => rerun({ alpha: next }), SLIDER_SETTLE_MS);
    },
    changeLimit: (next: number) => {
      similarCountStore.set(next);
      rerun({ limit: next });
    },
  };
}

export const SimilarPositionsView: React.FC<SimilarPositionsViewProps> = (props) => {
  const { onExplorePosition, onNavigateImport, accountLoading, back } = props;
  const page = useSimilarPage(props);
  const { input, search, mode } = page;

  return (
    <div className="space-y-6 text-on-surface">
      {back && (
        <button type="button" onClick={back.onClick} className="rounded-lg border border-outline-variant bg-surface-container px-3 py-1.5 text-caption text-on-surface hover:bg-surface-container-high cursor-pointer">
          {back.label}
        </button>
      )}
      <SectionHeader
        title="Find similar positions"
        description="Structural looks for similar pawn structure and piece placement. Dynamic looks for positions that play out similarly, checked with the engine."
      />

      <form
        onSubmit={(event) => {
          event.preventDefault();
          page.submit();
        }}
        className="space-y-4 rounded-xl border border-outline-variant bg-surface-container-low p-6 shadow-xl"
      >
        <PositionInput input={input} onSideAdded={page.submit} onSample={page.searchIfPossible} />
        <SearchSettings mode={mode} limit={page.limit} canSearch={Boolean(input.fen.trim() && page.owner)} onMode={page.changeMode} onLimit={page.changeLimit} />
        {mode === 'STRUCTURAL' && !isDemo && <StructuralAlphaControl alpha={page.alpha} onAlphaChange={page.changeAlpha} />}
      </form>

      {!page.owner && !accountLoading && (props.signedOut
        ? <AccountNeeded signedOut tab="similar-positions" onGoToImport={onNavigateImport} signInOffered={props.signInOffered} />
        : <NoAccount onNavigateImport={onNavigateImport} />)}
      {page.owner && (
        <SimilarResults
          response={search.response}
          loading={search.loading}
          failed={search.failed}
          preparation={page.preparation}
          selector={page.selector}
          onRetry={() => page.rerun()}
          onSearchByStructure={() => page.changeMode('STRUCTURAL')}
          onPractice={({ fen, positionId }) => onExplorePosition({ fen, sanHistory: [], historyStartFen: fen, positionId })}
        />
      )}
    </div>
  );
};
