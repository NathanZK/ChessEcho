'use client';

import React, { useState } from 'react';
import { BAND_BORDER } from './BoardCard';
import { evaluationLossLabel } from '@/utils/severityNames';
import { buildExactPlyChessComUrl } from '@/utils/urlUtils';
import { formatPlayedDate } from '@/utils/formatters';
import { gameLink } from '@/utils/gameAnalysisFilters';
import type { PositionOccurrence } from '@/services/api';

function OccurrenceRow({ row }: { row: PositionOccurrence }) {
  const url = buildExactPlyChessComUrl(row.platformGameId, row.plyNumber, row.timeControl);
  return (
    <li data-band={row.severity} className={`flex flex-wrap items-center justify-between gap-2 rounded border-l-4 bg-surface-container-lowest px-2 py-1 ${BAND_BORDER[row.severity] ?? 'border-transparent'}`}>
      <span>{formatPlayedDate(row.playedAt)}</span>
      <span className="font-semibold text-on-surface">{row.movePlayed}</span>
      <span>{evaluationLossLabel(row.severity)}</span>
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary hover:underline">
          View game
        </a>
      )}
      {row.gameId && (
        <a href={gameLink(row.gameId, row.plyNumber)} className="font-semibold text-primary hover:underline">
          {row.gameAnalysed ? 'View analysis' : 'Analyze'}
        </a>
      )}
    </li>
  );
}

/** "Show all n times": every occurrence of a position, in the order served, loaded when first opened. */
export function OccurrenceList({ count, load }: { count: number; load: () => Promise<PositionOccurrence[]> }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<PositionOccurrence[] | null>(null);
  const [failed, setFailed] = useState(false);

  const fetchRows = () => {
    setFailed(false);
    load().then(setRows, (error: unknown) => {
      console.error('Failed to load occurrences:', error);
      setFailed(true);
    });
  };

  const toggle = () => {
    if (!open && !rows) fetchRows();
    setOpen(!open);
  };

  return (
    <div className="space-y-1.5 text-caption text-on-surface-variant">
      <button type="button" aria-expanded={open} onClick={toggle} className="font-semibold text-primary hover:underline cursor-pointer">
        {open ? 'Hide times' : `Show all ${count} ${count === 1 ? 'time' : 'times'}`}
      </button>
      {open && failed && (
        <p role="alert" className="text-error">
          We couldn&apos;t load these times.{' '}
          <button type="button" onClick={fetchRows} className="font-semibold underline cursor-pointer">Retry</button>
        </p>
      )}
      {open && !failed && !rows && <p role="status">Loading…</p>}
      {open && rows && (
        <ul className="max-h-64 space-y-1 overflow-y-auto">
          {rows.map((row) => (
            <OccurrenceRow key={`${row.gameId}-${row.plyNumber}`} row={row} />
          ))}
        </ul>
      )}
    </div>
  );
}
