'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { HistoricalGamesModal, type HistoricalGame } from './HistoricalGamesModal';
import { fetchPositionOccurrences, type OccurrenceFilters, type PositionOccurrence, type WeaknessResponse } from '@/services/api';
import { gameLink } from '@/utils/gameAnalysisFilters';
import { buildExactPlyChessComUrl } from '@/utils/urlUtils';
import { sideOf } from '@/utils/weaknessPuzzle';

/**
 * Every game the position was reached in, good moves included, each once at its first row's ply (rows arrive newest
 * first). Not the server's `gameUrls`, which holds only up to 10 games where the mistake was made.
 */
function gamesFrom(rows: PositionOccurrence[]): HistoricalGame[] {
  const byGame = new Map<string, HistoricalGame>();
  for (const row of rows) {
    if (byGame.has(row.gameId)) continue;
    byGame.set(row.gameId, {
      url: buildExactPlyChessComUrl(row.platformGameId, row.plyNumber, row.timeControl),
      playedAt: row.playedAt,
      analyzeHref: gameLink(row.gameId, row.plyNumber),
      analysed: row.gameAnalysed,
    });
  }
  return [...byGame.values()];
}

/** The "View Games" dialog of one position, over the same occurrences the card counts. */
export function ExactPositionGames({ weakness, accountSelector, filters, onClose }: {
  weakness: WeaknessResponse;
  accountSelector: string;
  filters: OccurrenceFilters;
  onClose: () => void;
}) {
  const [games, setGames] = useState<HistoricalGame[]>([]);
  const [status, setStatus] = useState<'loading' | 'error' | undefined>('loading');

  const load = useCallback(() => {
    fetchPositionOccurrences(weakness.positionId, accountSelector, sideOf(weakness), filters).then(
      (rows) => {
        setGames(gamesFrom(rows));
        setStatus(undefined);
      },
      (error: unknown) => {
        console.error('Failed to load games:', error);
        setStatus('error');
      }
    );
  }, [weakness, accountSelector, filters]);

  useEffect(load, [load]);

  const retry = () => {
    setStatus('loading');
    load();
  };

  return <HistoricalGamesModal games={games} status={status} onRetry={retry} onClose={onClose} />;
}
