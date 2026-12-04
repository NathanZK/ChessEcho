'use client';

import React from 'react';
import type { AnalyzedPly } from '../services/api';
import { classifyEvaluationLoss, decisionSeverityName, evaluationLossName } from '../utils/severityNames';

export interface GameAnalysisPliesListProps {
  title: string;
  plies: AnalyzedPly[];
  selectedPlyNumber: number | null;
  onSelectPly: (plyNumber: number) => void;
  emptyMessage: string;
  /** Offered on an empty list that a lower threshold would fill. */
  onShowInaccuracies?: () => void;
  /** "Structural 5 · Dynamic 3" for a move whose similar positions are found. */
  similarCounts?: (ply: AnalyzedPly) => string | null;
}

/** The loss with its band ("-1.25 · Mistake"), or "Not evaluated". */
export function lossText(evalLoss: number | null | undefined): string {
  if (evalLoss === null || evalLoss === undefined) return 'Not evaluated';
  const name = evaluationLossName(classifyEvaluationLoss(evalLoss));
  return `-${evalLoss.toFixed(2)}${name ? ` · ${name}` : ''}`;
}

export const thinkTimeText = (milliseconds: number | null | undefined) =>
  milliseconds === null || milliseconds === undefined ? null : `${Math.round(milliseconds / 1000)} s`;

/** The name of the two timing severities a move is marked with; the others are not said here. */
function timingMark(severity: string | null | undefined): string | null {
  return severity === 'SIGNIFICANT' || severity === 'CRITICAL' ? decisionSeverityName(severity) : null;
}

export const GameAnalysisPliesList: React.FC<GameAnalysisPliesListProps> = ({
  title,
  plies,
  selectedPlyNumber,
  onSelectPly,
  emptyMessage,
  onShowInaccuracies,
  similarCounts,
}) => (
  <div className="rounded-lg border border-outline-variant bg-surface-container-high p-3 text-caption">
    <div className="mb-2 flex items-center justify-between border-b border-outline-variant pb-2">
      <span className="font-semibold text-on-surface">{title}</span>
      <span className="font-bold text-on-surface-variant">{plies.length}</span>
    </div>
    {plies.length === 0 ? (
      <div className="space-y-2 py-6 text-center text-on-surface-variant">
        <p>{emptyMessage}</p>
        {onShowInaccuracies && (
          <button type="button" onClick={onShowInaccuracies} className="font-semibold text-primary underline cursor-pointer">
            Show inaccuracies
          </button>
        )}
      </div>
    ) : (
      <ul className="max-h-48 space-y-1 overflow-y-auto">
        {plies.map((ply) => {
          const selected = ply.plyNumber === selectedPlyNumber;
          const time = thinkTimeText(ply.decisionTimeMs);
          const mark = timingMark(ply.decisionSeverity);
          const counts = similarCounts?.(ply);
          return (
            <li key={ply.plyNumber}>
              <button
                type="button"
                data-testid="analysis-ply"
                data-selected-ply={selected ? ply.plyNumber : undefined}
                aria-current={selected}
                onClick={() => onSelectPly(ply.plyNumber)}
                className={`w-full rounded border p-2 text-left transition cursor-pointer ${
                  selected
                    ? 'bg-primary/10 border-primary text-on-surface'
                    : 'bg-surface-container/60 border-outline-variant/60 text-on-surface-variant hover:text-on-surface'
                }`}
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="font-bold text-primary">#{ply.plyNumber}</span>{' '}
                    <span className="font-bold text-on-surface">{ply.movePlayed}</span>
                  </span>
                  <span className="font-semibold">{lossText(ply.evalLoss)}</span>
                  <span>{[time, mark].filter(Boolean).join(' · ')}</span>
                </span>
                {counts && <span className="block text-primary">{counts}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    )}
  </div>
);
