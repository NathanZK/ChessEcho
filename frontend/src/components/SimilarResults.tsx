'use client';

import React from 'react';
import { PREPARATION_PARTLY_FAILED } from '@/hooks/useSimilarityPreparation';
import { BoardCard, CARD_BUTTON, CARD_PRIMARY_BUTTON } from './BoardCard';
import { BoardCardGrid } from './BoardCardGrid';
import { DEMO_MESSAGE, isDemo } from '@/demo/demoMode';
import { OccurrenceList } from './OccurrenceList';
import {
  fetchPositionOccurrences,
  type SimilarPositionResult,
  type SimilarPositionsResponse,
  type SimilarityPreparation,
} from '@/services/api';
import { formatPlayedDate } from '@/utils/formatters';

// In the demo a search fails only when it was not recorded (#890), and a retry cannot change that.
const FAILURE_MESSAGE = isDemo ? DEMO_MESSAGE : "We couldn't search your games. Try again.";
const retryable = (retry: () => void) => (isDemo ? undefined : retry);

export const placementToEnPassant = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');
const times = (count: number) => `${count} ${count === 1 ? 'time' : 'times'}`;

/** One match, worded the same wherever similar positions are shown (no raw score). */
export function SimilarResultCard({ result, samePosition, selector, onPractice }: {
  result: SimilarPositionResult;
  samePosition: boolean;
  selector: string;
  onPractice: (result: SimilarPositionResult) => void;
}) {
  const first = result.occurrences[0];
  const color = first?.playerColor === 'BLACK' ? 'BLACK' : 'WHITE';
  // The result lists only the times that qualified for this search; the count is of every time it was reached.
  const count = result.timesReached ?? result.occurrences.length;
  return (
    <BoardCard
      fen={result.fen}
      orientation={color}
      badge={samePosition ? `Same position, ${times(count)}` : 'Similar position'}
      actions={
        <>
          <button type="button" className={CARD_PRIMARY_BUTTON} onClick={() => onPractice(result)}>Practice</button>
          {first?.chessComUrl && (
            <a className={CARD_BUTTON} href={first.chessComUrl} target="_blank" rel="noopener noreferrer">View game</a>
          )}
        </>
      }
    >
      {first && (
        <p>
          You played <span data-mono className="font-bold text-on-surface">{first.playedMove}</span>
          {' · '}{formatPlayedDate(first.playedAt)}
          {first.opponentUsername && <> · vs {first.opponentUsername}</>}
        </p>
      )}
      {count > 1 && <OccurrenceList count={count} load={() => fetchPositionOccurrences(result.positionId, selector, color)} />}
    </BoardCard>
  );
}

const NOTICE = 'flex flex-wrap items-center gap-3 rounded-xl border border-outline-variant bg-surface-container-low p-4 text-body text-on-surface';

function Notice({ message, children }: { message: string; children?: React.ReactNode }) {
  return (
    <div role="status" className={NOTICE}>
      <span>{message}</span>
      {children}
    </div>
  );
}

export interface SimilarResultsProps {
  response: SimilarPositionsResponse | null;
  loading: boolean;
  failed: boolean;
  /** Preparation of the games, read only for a Dynamic search. */
  preparation: SimilarityPreparation | null;
  selector: string;
  onRetry: () => void;
  onSearchByStructure: () => void;
  onPractice: (result: SimilarPositionResult) => void;
}

function PreparationNotice({ preparation }: { preparation: SimilarityPreparation | null }) {
  if (preparation?.state === 'RUNNING') {
    return <Notice message={`Dynamic search is still getting your games ready: ${preparation.preparedPositions} of ${preparation.totalPositions} positions.`} />;
  }
  return preparation?.state === 'PARTLY_FAILED' ? <Notice message={PREPARATION_PARTLY_FAILED} /> : null;
}

/** The two ways the engine can fall short, told apart by whether any matches came back (F127). */
function EngineNotice({ hasResults, onRetry, onSearchByStructure }: { hasResults: boolean; onRetry: () => void; onSearchByStructure: () => void }) {
  return (
    <Notice message={hasResults ? "These are ordered without the engine's check right now." : "We couldn't analyse this position right now."}>
      <button type="button" className={CARD_BUTTON} onClick={onRetry}>Try again</button>
      {!hasResults && <button type="button" className={CARD_BUTTON} onClick={onSearchByStructure}>Search by structure instead</button>}
    </Notice>
  );
}

/**
 * Whether the answer on screen is partial (read while the games were still being prepared, and not yet searched again),
 * and the progress to say so with.
 */
function preparationOf(response: SimilarPositionsResponse | null, read: SimilarityPreparation | null) {
  const partial = response?.preparationState === 'RUNNING';
  const progress: SimilarityPreparation | null =
    partial && read?.state !== 'RUNNING'
      ? { state: 'RUNNING', preparedPositions: response?.preparedPositions ?? 0, totalPositions: response?.totalPositions ?? 0 }
      : read;
  return { progress, preparing: partial || read?.state === 'RUNNING' };
}

/** Everything a search can end in: results, nothing found, a failed search, or why Dynamic could not do its part. */
export function SimilarResults({ response, loading, failed, preparation, selector, onRetry, onSearchByStructure, onPractice }: SimilarResultsProps) {
  const results = response?.results ?? [];
  // The engine answered when its line simply gave nothing to search with: that is "nothing found", not a failure (F127).
  const degraded = Boolean(response?.fallbackReason) && response?.fallbackReason !== 'NO_DYNAMIC_TOKENS';
  const searched = response ? placementToEnPassant(response.queryFen) : '';
  const isSame = (result: SimilarPositionResult) => placementToEnPassant(result.canonicalFen) === searched;
  const ordered = [...results].sort((a, b) => Number(isSame(b)) - Number(isSame(a)));
  const { progress, preparing } = preparationOf(response, preparation);
  // "Nothing found" is not said while the engine or the preparation explains the empty answer.
  const nothingToExplain = !degraded && !preparing;

  return (
    <div className="space-y-4">
      {loading && (
        <p role="status" className="flex items-center gap-2 text-caption text-on-surface-variant">
          <span data-testid="search-spinner" aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          Searching…
        </p>
      )}
      <PreparationNotice preparation={progress} />
      {degraded && <EngineNotice hasResults={results.length > 0} onRetry={onRetry} onSearchByStructure={onSearchByStructure} />}
      {(failed || (response && (results.length > 0 || nothingToExplain))) && (
        <div aria-busy={loading} className={loading ? 'opacity-50 transition-opacity' : 'transition-opacity'}>
          <BoardCardGrid
            loadingMessage="Searching…"
            isLoading={false}
            failed={failed}
            failureMessage={FAILURE_MESSAGE}
            onRetry={retryable(onRetry)}
            isEmpty={results.length === 0}
            emptyMessage="No similar positions found for this position."
            hasMore={false}
            isLoadingMore={false}
            loadMoreFailed={false}
            onLoadMore={onRetry}
          >
            {ordered.map((result) => (
              <SimilarResultCard key={`${response?.queryFen} ${result.positionId}`} result={result} samePosition={isSame(result)} selector={selector} onPractice={onPractice} />
            ))}
          </BoardCardGrid>
        </div>
      )}
    </div>
  );
}
