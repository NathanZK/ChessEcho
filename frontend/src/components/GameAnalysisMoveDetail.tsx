'use client';

import React from 'react';
import { Search, Swords } from 'lucide-react';
import { lossText, thinkTimeText } from './GameAnalysisPliesList';
import type { AnalyzedPly } from '../services/api';
import { formatEvaluation } from '../utils/gameAnalysisFilters';

export interface GameAnalysisMoveDetailProps {
  ply: AnalyzedPly;
  /** The threshold the list is filtered by: at or above it the move is called a mistake to practise. */
  evalLossThreshold: number;
  onPractice?: () => void;
  onFindSimilar?: () => void;
}

export const GameAnalysisMoveDetail: React.FC<GameAnalysisMoveDetailProps> = ({ ply, evalLossThreshold, onPractice, onFindSimilar }) => {
  const time = thinkTimeText(ply.decisionTimeMs);
  const isMistake = ply.evalLoss !== null && ply.evalLoss !== undefined && ply.evalLoss >= evalLossThreshold;
  const hasBestEval = ply.bestEvalCp !== null && ply.bestEvalCp !== undefined;
  return (
    <div data-testid="move-detail" className="space-y-2 rounded-lg border border-outline-variant bg-surface-container-high p-3 text-caption">
      <h3 className="text-body font-bold text-on-surface">
        Ply {ply.plyNumber}: <span className="text-primary">{ply.movePlayed}</span>
      </h3>
      <p className="text-on-surface-variant">{[lossText(ply.evalLoss), time].filter(Boolean).join(' · ')}</p>
      {ply.bestMove && (
        <p className="font-semibold text-on-surface">
          {`Best move: ${ply.bestMove}${hasBestEval ? ` (${formatEvaluation(ply.bestEvalCp)})` : ''}`}
        </p>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        {onPractice && (
          <button type="button" onClick={onPractice} className="flex items-center gap-2 rounded bg-primary px-3 py-1.5 font-bold text-on-primary hover:bg-primary/90 cursor-pointer">
            <Swords className="w-4 h-4" />
            <span>{isMistake ? 'Practice this mistake' : 'Practice this position'}</span>
          </button>
        )}
        {onFindSimilar && (
          <button type="button" onClick={onFindSimilar} className="flex items-center gap-2 rounded border border-outline-variant px-3 py-1.5 font-semibold text-on-surface-variant hover:text-on-surface cursor-pointer">
            <Search className="w-4 h-4" />
            <span>Find similar positions</span>
          </button>
        )}
      </div>
    </div>
  );
};
