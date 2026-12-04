'use client';

import React, { useState } from 'react';
import { BoardCard, CARD_BUTTON, CARD_PRIMARY_BUTTON } from './BoardCard';
import type { LongDecisionOccurrence } from '@/services/api';
import { formatPlayedDate } from '@/utils/formatters';
import { decisionSeverityLabel } from '@/utils/severityNames';
import { buildExactPlyChessComUrl, isValidChessComUrl } from '@/utils/urlUtils';

export const SPEED_NAMES = { BULLET: 'Bullet', BLITZ: 'Blitz', RAPID: 'Rapid', CLASSICAL: 'Classical' } as const;

export interface LongDecisionBoardCardProps {
  occurrence: LongDecisionOccurrence;
  onExplorePosition?: (occurrence: LongDecisionOccurrence) => boolean | void;
  onFindSimilar?: (fen: string, excludeGameId?: string) => void;
}

export function LongDecisionBoardCard({ occurrence, onExplorePosition, onFindSimilar }: LongDecisionBoardCardProps) {
  const [practiceFailed, setPracticeFailed] = useState(false);
  const gameUrl = isValidChessComUrl(occurrence.chessComUrl)
    ? occurrence.chessComUrl.trim()
    : buildExactPlyChessComUrl(occurrence.platformGameId, occurrence.plyNumber, occurrence.timeControl);

  return (
    <BoardCard
      fen={occurrence.fen}
      orientation={occurrence.playerColor}
      badge={SPEED_NAMES[occurrence.timeControl]}
      headline={decisionSeverityLabel(occurrence.severity)}
      actions={
        <>
          {onExplorePosition && (
            <button type="button" className={CARD_PRIMARY_BUTTON} onClick={() => setPracticeFailed(onExplorePosition(occurrence) === false)}>
              Practice this decision
            </button>
          )}
          {onFindSimilar && (
            <button type="button" className={CARD_BUTTON} onClick={() => onFindSimilar(occurrence.fen, occurrence.gameId)}>Find similar positions</button>
          )}
          {gameUrl && (
            <a href={gameUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary hover:underline">View game</a>
          )}
        </>
      }
    >
      <p className="text-emphasis font-bold text-on-surface">{`${(occurrence.decisionTimeMs / 1000).toFixed(1)} s`}</p>
      <p>{`Opponent: ${occurrence.opponentUsername || 'Unavailable'}`}</p>
      <p>{formatPlayedDate(occurrence.playedAt)}</p>
      {practiceFailed && (
        <p role="alert" className="text-error">Could not start practice for this decision. Your current state was not changed.</p>
      )}
    </BoardCard>
  );
}
