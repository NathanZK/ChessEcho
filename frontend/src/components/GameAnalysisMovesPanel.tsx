'use client';

import React from 'react';
import { GameAnalysisFilterBar } from './GameAnalysisFilterBar';
import { GameAnalysisPliesList } from './GameAnalysisPliesList';
import { GameAnalysisMoveDetail } from './GameAnalysisMoveDetail';
import type { MoveSelection } from '@/hooks/useMoveSelection';
import type { AnalyzedPly, GameAnalysisResponse } from '@/services/api';
import { emptyListMessage } from '@/utils/gameAnalysisFilters';
import { EVALUATION_LOSS_LOWER_BOUNDS_PAWNS } from '@/utils/severityNames';

export interface GameAnalysisMovesPanelProps {
  analysis: GameAnalysisResponse | null;
  moves: MoveSelection;
  /** The line saying only the costliest moves are searched, when they are. */
  searching: string | null;
  similarCounts: (ply: AnalyzedPly) => string | null;
  steps: { previous?: AnalyzedPly; next?: AnalyzedPly; step: (delta: 1 | -1) => void };
  onSelect: (plyNumber: number) => void;
  onPractice?: () => void;
  onFindSimilar?: () => void;
}

const LOWEST = EVALUATION_LOSS_LOWER_BOUNDS_PAWNS.INACCURACY;

/** "Whole game" and the two stepping buttons. */
function Stepping({ moves, steps }: Pick<GameAnalysisMovesPanelProps, 'moves' | 'steps'>) {
  const noun = moves.wholeGame ? 'move' : 'mistake';
  const buttons = [
    [-1, `Previous ${noun}`, steps.previous],
    [1, `Next ${noun}`, steps.next],
  ] as const;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
      <button
        type="button"
        role="switch"
        aria-checked={moves.wholeGame}
        onClick={moves.toggleWholeGame}
        className={`rounded border px-2.5 py-1 font-semibold cursor-pointer ${moves.wholeGame ? 'bg-primary/20 border-primary text-primary' : 'border-outline-variant text-on-surface-variant'}`}
      >
        Whole game
      </button>
      <div className="flex gap-2">
        {buttons.map(([delta, label, target]) => (
          <button
            key={delta}
            type="button"
            disabled={!target}
            onClick={() => steps.step(delta)}
            className="rounded border border-outline-variant px-2.5 py-1 font-semibold text-on-surface-variant disabled:opacity-40 cursor-pointer"
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The "Moves" tab: the filters, the stepping, the listed moves and the open one. */
export function GameAnalysisMovesPanel(props: GameAnalysisMovesPanelProps) {
  const { analysis, moves, onSelect } = props;
  const couldList = !moves.wholeGame && moves.threshold > LOWEST && moves.yours.some((ply) => (ply.evalLoss ?? 0) >= LOWEST);
  return (
    <div role="tabpanel" aria-label="Moves" className="space-y-3">
      <GameAnalysisFilterBar
        evalLossThreshold={moves.threshold}
        onEvalLossThresholdChange={moves.changeThreshold}
        timingFilters={moves.timingFilters}
        onToggleTimingFilter={moves.toggleTiming}
      />
      <Stepping moves={moves} steps={props.steps} />
      {props.searching && <p className="text-caption text-on-surface-variant">{props.searching}</p>}
      <GameAnalysisPliesList
        title={moves.wholeGame ? 'All moves' : 'Qualifying Mistake Moves'}
        plies={moves.listed}
        selectedPlyNumber={moves.selected}
        onSelectPly={onSelect}
        emptyMessage={
          analysis ? emptyListMessage(moves.yours, moves.threshold, analysis.analysisStatus, moves.timingFilters) : 'No listed moves yet.'
        }
        onShowInaccuracies={couldList ? () => moves.changeThreshold(LOWEST) : undefined}
        similarCounts={props.similarCounts}
      />
      {moves.active && (
        <GameAnalysisMoveDetail
          ply={moves.active}
          evalLossThreshold={moves.threshold}
          onPractice={props.onPractice}
          onFindSimilar={props.onFindSimilar}
        />
      )}
    </div>
  );
}
