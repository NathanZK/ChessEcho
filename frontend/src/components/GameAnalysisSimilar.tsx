'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { CountSelect } from './SimilarPrefsLine';
import { placementToEnPassant, SimilarResultCard } from './SimilarResults';
import type { SimilarMode, SimilarPositions } from '@/hooks/useSimilarPositions';
import type { AnalyzedPly, SimilarPositionResult } from '@/services/api';
import type { SimilarPrefs } from '@/utils/browserStores';

export type ExpandedSections = { structural?: boolean; dynamic?: boolean };

const SECTIONS = [
  { mode: 'STRUCTURAL', section: 'structural', title: 'Search Structural Similarities', countLabel: 'Number of structural results' },
  { mode: 'DYNAMIC', section: 'dynamic', title: 'Search Dynamic Similarities', countLabel: 'Number of dynamic results' },
] as const;

/** Asks again each time the section is opened or what it asks for changes, showing what is held meanwhile. */
function useSectionSearch(similar: SimilarPositions, fen: string, mode: SimilarMode, open: boolean) {
  const { fetchOne, keyOf } = similar;
  const key = keyOf(fen, mode);
  const [state, setState] = useState<{ key: string; loading: boolean; failed: boolean }>({ key: '', loading: false, failed: false });
  const run = useCallback(() => {
    setState({ key, loading: true, failed: false });
    fetchOne(fen, mode).then(
      () => setState((current) => (current.key === key ? { key, loading: false, failed: false } : current)),
      (error: unknown) => {
        console.error('Similar-position search failed:', error);
        setState((current) => (current.key === key ? { key, loading: false, failed: true } : current));
      }
    );
  }, [fetchOne, fen, mode, key]);
  useEffect(() => {
    if (open) queueMicrotask(run);
  }, [open, run]);
  const current = state.key === key;
  return { loading: current && state.loading, failed: current && state.failed, retry: run };
}

function Section({ ply, similar, config, open, count, selector, onToggle, onCount, onPractice }: {
  ply: AnalyzedPly;
  similar: SimilarPositions;
  config: (typeof SECTIONS)[number];
  open: boolean;
  count: number;
  selector: string;
  onToggle: () => void;
  onCount: (count: number) => void;
  onPractice: (match: SimilarPositionResult) => void;
}) {
  const fen = ply.preMoveFen;
  const search = useSectionSearch(similar, fen, config.mode, open);
  const results = similar.resultsFor(fen, config.mode);
  const kind = config.section;
  return (
    <section className="rounded-lg border border-outline-variant">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-container p-2 text-caption">
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-center gap-2 font-semibold text-on-surface cursor-pointer">
          {open ? <ChevronDown className="w-4 h-4 text-primary" /> : <ChevronRight className="w-4 h-4" />}
          <span>{config.title}</span>
        </button>
        <CountSelect label={config.countLabel} value={count} onChange={onCount} />
      </div>
      {open && (
        <div className="space-y-3 border-t border-outline-variant p-2">
          {search.loading && <p role="status" className="text-caption text-on-surface-variant">Searching {kind} similar positions…</p>}
          {search.failed && (
            <p role="alert" className="text-caption text-error">
              We couldn&apos;t search your games.
              <button type="button" onClick={search.retry} className="ml-2 font-semibold underline cursor-pointer">Retry</button>
            </p>
          )}
          {results?.length === 0 && !search.loading && (
            <p className="text-caption text-on-surface-variant">No {kind} similar positions found in your other games.</p>
          )}
          {results?.map((match) => (
            <SimilarResultCard
              key={match.positionId}
              result={match}
              samePosition={placementToEnPassant(match.canonicalFen) === placementToEnPassant(fen)}
              selector={selector}
              onPractice={onPractice}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** The "Similar" tab: the selected move's Structural and Dynamic matches, each with its own count. */
export function GameAnalysisSimilar({ ply, similar, prefs, expanded, selector, onExpandedChange, onPrefsChange, onPractice }: {
  ply: AnalyzedPly | null;
  similar: SimilarPositions;
  prefs: SimilarPrefs;
  expanded: ExpandedSections;
  selector: string;
  onExpandedChange: (sections: ExpandedSections) => void;
  onPrefsChange: (prefs: SimilarPrefs) => void;
  onPractice: (match: SimilarPositionResult) => void;
}) {
  if (!ply) return <p className="text-caption text-on-surface-variant">Pick a move to see similar positions.</p>;
  return (
    <div className="space-y-3">
      <p className="text-caption text-on-surface-variant">
        Positions like the one before <strong>{ply.movePlayed}</strong>, from your other games.
      </p>
      {SECTIONS.map((config) => (
        <Section
          key={config.mode}
          ply={ply}
          similar={similar}
          config={config}
          open={Boolean(expanded[config.section])}
          count={prefs[config.section]}
          selector={selector}
          onToggle={() => onExpandedChange({ ...expanded, [config.section]: !expanded[config.section] })}
          onCount={(count) => onPrefsChange({ ...prefs, [config.section]: count })}
          onPractice={onPractice}
        />
      ))}
    </div>
  );
}
