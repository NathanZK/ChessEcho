'use client';

import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { BoardCard, CARD_BUTTON, CARD_PRIMARY_BUTTON } from './BoardCard';
import { formatLastPlayed } from './ExactPositionCard';
import { OccurrenceList } from './OccurrenceList';
import { StatusBanner } from './StatusBanner';
import type { ClusterMemberPosition, PositionOccurrence, RecurringWeaknessResponse } from '@/services/api';
import { errorMessageOf } from '@/utils/errorMessage';
import { clusterTypeName } from '@/utils/puzzleQueue';
import { fetchAllClusterPositions } from '@/utils/weaknessPuzzle';

/** Newest first, undated last. */
const newestFirst = (rows: PositionOccurrence[]) => {
  const time = (row: PositionOccurrence) => (row.playedAt ? Date.parse(row.playedAt) : -Infinity);
  return [...rows].sort((a, b) => (time(a) === time(b) ? 0 : time(b) > time(a) ? 1 : -1));
};

function Variation({ position, onPractice, onFindSimilar }: {
  position: ClusterMemberPosition;
  onPractice: () => void;
  onFindSimilar?: () => void;
}) {
  const rows = newestFirst(position.occurrences ?? []);
  const count = position.occurrenceCount ?? rows.length;
  const lastPlayed = formatLastPlayed(position.lastPlayedAt ?? rows[0]?.playedAt);
  // Only a complete list can be counted (J01).
  const playedWell = count > 0 && rows.length === count ? rows.filter((row) => row.severity === 'NO_CONCERN').length : null;
  return (
    <BoardCard
      variationId={position.positionId}
      fen={position.fen}
      orientation={position.playerColor}
      band={position.headlineBand}
      badge={`${count} ${count === 1 ? 'time' : 'times'}`}
      actions={
        <>
          <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={!position.targetMove} onClick={onPractice}>
            Practice position
          </button>
          {onFindSimilar && (
            <button type="button" className={CARD_BUTTON} onClick={onFindSimilar}>Find similar positions</button>
          )}
        </>
      }
    >
      {lastPlayed && <p>{lastPlayed}</p>}
      {playedWell !== null && <p>{`Played well ${playedWell} of ${count}`}</p>}
      <OccurrenceList count={count} load={() => Promise.resolve(rows)} />
    </BoardCard>
  );
}

export interface ClusterVariationsModalProps {
  cluster: RecurringWeaknessResponse;
  accountId?: string;
  /** Set for a guest, who may not read a cluster's positions: the dialog asks them to sign in instead. */
  signInHref?: string;
  onClose: () => void;
  onPractice: (positionId: string) => void;
  /** Why the last "Practice position" did not open practice. */
  practiceError?: string | null;
  onFindSimilar?: (fen: string) => void;
  /** A rebuild replaced this cluster. */
  onSuperseded: () => void;
}

/** Focus starts in the dialog, Tab stays in it, Escape closes it, and focus goes back where it was. */
function useDialogFocus(dialogRef: React.RefObject<HTMLDivElement | null>, closeRef: React.RefObject<() => void>) {
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href]') ?? [])];
    focusable()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return closeRef.current();
      if (event.key !== 'Tab') return;
      const items = focusable();
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge || !dialogRef.current?.contains(document.activeElement)) {
        (event.shiftKey ? items[items.length - 1] : items[0])?.focus();
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, [dialogRef, closeRef]);
}

export function ClusterVariationsModal({ cluster, accountId, signInHref, onClose, onPractice, practiceError, onFindSimilar, onSuperseded }: ClusterVariationsModalProps) {
  const [positions, setPositions] = useState<ClusterMemberPosition[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const supersededRef = useRef(onSuperseded);
  const closeRef = useRef(onClose);
  useEffect(() => {
    supersededRef.current = onSuperseded;
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (signInHref) return;
    // An answer for a dialog that has since closed must not touch the one open now.
    let isStale = false;
    const load = async () => {
      try {
        const loaded = await fetchAllClusterPositions(cluster.clusterId, { accountId });
        if (!isStale) setPositions(loaded);
      } catch (err: unknown) {
        if (isStale) return;
        const message = errorMessageOf(err) ?? 'Unknown error';
        if (message === 'CLUSTER_SUPERSEDED') supersededRef.current();
        else setError(message);
      }
    };
    // Deferred, so an effect React discards at once (dev double mount) sends no request.
    queueMicrotask(() => {
      if (!isStale) void load();
    });
    return () => {
      isStale = true;
    };
  }, [cluster.clusterId, accountId, signInHref, attempt]);

  useDialogFocus(dialogRef, closeRef);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-5 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="variations-title" className="my-auto w-full max-w-4xl space-y-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <h2 id="variations-title" className="text-section font-bold text-on-surface">
            {`${clusterTypeName(cluster.clusterType)} weakness: ${cluster.memberPositionCount} variations`}
          </h2>
          <button type="button" aria-label="Close dialog" onClick={onClose} className="cursor-pointer rounded-lg p-1.5 text-outline hover:text-on-surface">
            <X className="h-5 w-5" />
          </button>
        </div>
        {practiceError && <StatusBanner variant="error" message={practiceError} />}
        {signInHref ? (
          <div className="space-y-3 py-10 text-center">
            <p className="text-body text-on-surface-variant">Sign in to see variations.</p>
            <a href={signInHref} className={`inline-block ${CARD_BUTTON}`}>Sign in</a>
          </div>
        ) : error ? (
          <StatusBanner
            variant="error"
            message={`Failed to load variations: ${error}`}
            action={{
              label: 'Retry',
              onClick: () => {
                setError(null);
                setAttempt((n) => n + 1);
              },
            }}
          />
        ) : !positions ? (
          <StatusBanner variant="loading" message="Loading variations..." />
        ) : (
          <div className="grid grid-cols-3 items-start gap-4">
            <div className="col-start-2 row-start-1">
              <BoardCard
                fen={cluster.representativeFen}
                orientation={cluster.representativeFen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE'}
                band={cluster.criticality}
                badge={clusterTypeName(cluster.clusterType)}
                boardLabel="Representative position"
              />
            </div>
            {positions.map((position) => (
              <Variation
                key={position.positionId}
                position={position}
                onPractice={() => onPractice(position.positionId)}
                onFindSimilar={onFindSimilar && (() => onFindSimilar(position.fen))}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
