'use client';

import React from 'react';
import { BoardCard, CARD_BUTTON, CARD_PRIMARY_BUTTON } from './BoardCard';
import type { RecurringWeaknessResponse } from '@/services/api';
import { formatDecimal } from '@/utils/formatters';
import { decisionSeverityLabel, evaluationLossLabel } from '@/utils/severityNames';

export const clusterTypeName = (type: RecurringWeaknessResponse['clusterType']) => (type === 'DYNAMIC' ? 'Dynamic' : 'Structural');

/** Best to worst, with the fill of the one band ramp (see BAND_BORDER). */
const SHARES = [
  ['NO_CONCERN', 'bg-[#22c55e]'],
  ['INACCURACY', 'bg-[#eab308]'],
  ['MISTAKE', 'bg-[#f97316]'],
  ['BLUNDER', 'bg-[#ef4444]'],
] as const;

/** One bar of the four shares over the analysed occurrences, named in the line under it. */
function Shares({ cluster }: { cluster: RecurringWeaknessResponse }) {
  const percentages = cluster.evaluatedOccurrences > 0 ? cluster.evalLossPercentages : null;
  return (
    <>
      {percentages && (
        <>
          <div data-testid="loss-share-bar" aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-surface-container-lowest">
            {SHARES.map(([band, fill]) => (
              <div key={band} className={fill} style={{ width: `${percentages[band] ?? 0}%` }} />
            ))}
          </div>
          <p className="text-on-surface">
            {SHARES.map(([band, fill], index) => (
              <React.Fragment key={band}>
                {index > 0 && ' · '}
                <span className="whitespace-nowrap">
                  <span aria-hidden="true" className={`mr-1 inline-block h-2 w-2 rounded-full ${fill}`} />
                  {`${evaluationLossLabel(band)} ${Math.round(percentages[band] ?? 0)}%`}
                </span>
              </React.Fragment>
            ))}
          </p>
        </>
      )}
      {cluster.unevaluatedOccurrences > 0 && (
        <p>{`${cluster.unevaluatedOccurrences} of ${cluster.totalOccurrences} not analysed yet`}</p>
      )}
    </>
  );
}

export interface WeaknessClusterCardProps {
  cluster: RecurringWeaknessResponse;
  isStartingPractice: boolean;
  onSeeVariations: () => void;
  onPractice: () => void;
}

export function WeaknessClusterCard({ cluster, isStartingPractice, onSeeVariations, onPractice }: WeaknessClusterCardProps) {
  const { results } = cluster;
  return (
    <div data-testid="weakness-cluster-card">
      <BoardCard
        fen={cluster.representativeFen}
        orientation={cluster.representativeFen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE'}
        band={cluster.criticality}
        badge={clusterTypeName(cluster.clusterType)}
        headline={`${cluster.memberPositionCount} variations`}
        boardLabel="Representative position"
        onBoardClick={onSeeVariations}
        actions={
          <>
            {cluster.playablePositionCount === 0 ? (
              <span className="text-on-surface-variant">Nothing to practise yet</span>
            ) : (
              <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={isStartingPractice} onClick={onPractice}>
                Practice
              </button>
            )}
            <button type="button" className={CARD_BUTTON} onClick={onSeeVariations}>See variations</button>
          </>
        }
      >
        <Shares cluster={cluster} />
        {cluster.timeControlDecisionStats?.map((stat) => (
          <p key={stat.timeControl}>
            {`${stat.timeControl.charAt(0)}${stat.timeControl.slice(1).toLowerCase()}: ${Math.round(stat.averageDecisionTimeMs / 1000)} s, ${decisionSeverityLabel(stat.decisionSeverity)}`}
          </p>
        ))}
        {results && results.scoreRate !== null ? (
          <>
            <p className="text-on-surface">{`Wins ${results.wins} · Draws ${results.draws} · Losses ${results.losses}`}</p>
            <p>{`${formatDecimal(results.scoreRate, 1)}% score rate`}</p>
          </>
        ) : (
          <p>No score available from actual games</p>
        )}
      </BoardCard>
    </div>
  );
}
