'use client';

import React, { useCallback } from 'react';
import { BoardCard, CARD_BUTTON, CARD_PRIMARY_BUTTON } from './BoardCard';
import { OccurrenceList } from './OccurrenceList';
import { sideOf } from '@/utils/weaknessPuzzle';
import { fetchPositionOccurrences, type OccurrenceFilters, type PracticalEvidenceResponse, type WeaknessResponse } from '@/services/api';
import { formatDecimal, formatScoreRate } from '@/utils/formatters';
import { classifyEvaluationLoss, evaluationLossLabel, evaluationLossName } from '@/utils/severityNames';

export function formatLastPlayed(lastSeenAt?: string | null): string | null {
  if (!lastSeenAt) return null;
  const date = new Date(lastSeenAt);
  if (isNaN(date.getTime())) return null;

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfGameDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfGameDay.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays <= 0) return 'Last played today';
  if (diffDays === 1) return 'Last played yesterday';
  if (diffDays < 30) return `Last played ${diffDays} days ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths === 1) return 'Last played 1 month ago';
  if (diffMonths < 12) return `Last played ${diffMonths} months ago`;
  const diffYears = Math.floor(diffDays / 365);
  if (diffYears === 1) return 'Last played 1 year ago';
  return `Last played ${diffYears} years ago`;
}

function Results({ evidence }: { evidence?: PracticalEvidenceResponse | null }) {
  if (!evidence) return null;
  if (!(evidence.eligibleGames > 0) || evidence.scoreRate === null) {
    return <p>{`No score available from actual games (${evidence.eligibleGames} eligible games)`}</p>;
  }
  return (
    <>
      <p className="text-on-surface">{`Wins ${evidence.wins} · Draws ${evidence.draws} · Losses ${evidence.losses}`}</p>
      <p>{`${formatScoreRate(evidence.scoreRate)} score rate · ${evidence.eligibleGames} eligible games`}</p>
    </>
  );
}

export interface ExactPositionCardProps {
  weakness: WeaknessResponse;
  accountSelector: string;
  /** The threshold the figures on this card were fetched with. */
  minEvalLoss: number;
  filters: OccurrenceFilters;
  onPractice: () => void;
  onFindSimilar?: () => void;
  onViewGames: () => void;
}

export function ExactPositionCard({ weakness, accountSelector, minEvalLoss, filters, onPractice, onFindSimilar, onViewGames }: ExactPositionCardProps) {
  const side = sideOf(weakness);
  const rateName = evaluationLossName(classifyEvaluationLoss(minEvalLoss)) ?? 'Mistake';
  const lastPlayed = formatLastPlayed(weakness.lastSeenAt);
  // The server's count of distinct games reaching the position under the same filters: what the dialog lists.
  const gameCount = weakness.practicalEvidence?.candidateGames;
  const load = useCallback(
    () => fetchPositionOccurrences(weakness.positionId, accountSelector, side, filters),
    [weakness.positionId, accountSelector, side, filters]
  );

  return (
    <BoardCard
      fen={weakness.fen}
      orientation={side}
      band={weakness.headlineBand}
      badge="Exact position"
      headline={`Average loss: ${evaluationLossLabel(classifyEvaluationLoss(weakness.averageLoss))}`}
      actions={
        <>
          <button type="button" className={CARD_PRIMARY_BUTTON} onClick={onPractice}>Practice</button>
          {onFindSimilar && (
            <button type="button" className={CARD_BUTTON} onClick={onFindSimilar}>Find similar positions</button>
          )}
          <button type="button" className={CARD_BUTTON} onClick={onViewGames}>{gameCount ? `View Games (${gameCount})` : 'View Games'}</button>
        </>
      }
    >
      <p className="font-semibold text-on-surface">
        {`${rateName} rate ${formatDecimal(weakness.mistakeRate, 1)}% (${weakness.mistakeCount} of ${weakness.timesReached})`}
      </p>
      <Results evidence={weakness.practicalEvidence} />
      {lastPlayed && <p>{lastPlayed}</p>}
      <OccurrenceList count={weakness.timesReached} load={load} />
    </BoardCard>
  );
}
