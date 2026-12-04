'use client';

import React from 'react';
import type { DecisionSeverityCategory } from '../utils/gameAnalysisFilters';
import {
  classifyEvaluationLoss,
  evaluationLossName,
  EVALUATION_LOSS_LOWER_BOUNDS_PAWNS,
  GAME_TIMING_CATEGORIES,
} from '../utils/severityNames';

export interface GameAnalysisFilterBarProps {
  evalLossThreshold: number;
  onEvalLossThresholdChange: (value: number) => void;
  timingFilters: DecisionSeverityCategory[];
  onToggleTimingFilter: (category: DecisionSeverityCategory) => void;
}

export const GameAnalysisFilterBar: React.FC<GameAnalysisFilterBarProps> = ({
  evalLossThreshold,
  onEvalLossThresholdChange,
  timingFilters,
  onToggleTimingFilter,
}) => (
  <div className="space-y-3 rounded-lg border border-outline-variant bg-surface-container-high p-3 text-caption">
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor="eval-loss-threshold" className="font-semibold text-primary">
          Eval Loss Threshold
        </label>
        <span className="font-bold text-on-surface-variant">
          {evalLossThreshold.toFixed(2)} pawns ·{' '}
          <span data-testid="threshold-band">{evaluationLossName(classifyEvaluationLoss(evalLossThreshold))}</span>
        </span>
      </div>
      <input
        id="eval-loss-threshold"
        aria-label="Eval Loss Threshold"
        type="range"
        min={EVALUATION_LOSS_LOWER_BOUNDS_PAWNS.INACCURACY}
        max="3"
        step="0.05"
        value={evalLossThreshold}
        onChange={(event) => onEvalLossThresholdChange(parseFloat(event.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface-container accent-primary"
      />
    </div>
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="font-semibold text-primary">Thinking time</span>
      {GAME_TIMING_CATEGORIES.map((category) => {
        const isActive = timingFilters.includes(category);
        return (
          <button
            key={category}
            type="button"
            aria-pressed={isActive}
            onClick={() => onToggleTimingFilter(category)}
            className={`rounded border px-2.5 py-1 font-semibold transition cursor-pointer ${
              isActive
                ? 'bg-primary/20 border-primary text-primary'
                : 'bg-surface-container border-outline-variant text-on-surface-variant hover:text-on-surface'
            }`}
          >
            {category}
          </button>
        );
      })}
    </div>
  </div>
);
