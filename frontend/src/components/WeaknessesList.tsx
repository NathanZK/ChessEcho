'use client';

import React from 'react';
import { ExactPositionView } from './ExactPositionView';
import { WeaknessLibraryView, type LibraryPracticeContext } from './WeaknessLibraryView';
import type { Puzzle, ColorFilter } from '@/types/puzzle';

export { adaptWeaknessToPuzzle } from '@/utils/weaknessPuzzle';
export { formatLastPlayed } from './ExactPositionCard';

export type WeaknessColorFilter = ColorFilter | 'ALL';

export interface WeaknessesListProps {
  mode?: 'library' | 'analysis';
  accountId?: string;
  username?: string;
  minEvalLoss?: number;
  onMinEvalLossChange?: (val: number) => void;
  minMistakeCount?: number;
  onMinMistakeCountChange?: (val: number) => void;
  onSelectPractice: (
    puzzle: Puzzle,
    fullList?: Puzzle[],
    context?: LibraryPracticeContext
  ) => void;
  onFindSimilar?: (fen: string) => void;
  onNavigateImport?: () => void;
  onRetryAccountLoad?: () => void;
  onWeaknessCountChange?: (count: number) => void;
  activeColorFilter?: WeaknessColorFilter;
  onColorFilterChange?: (color: WeaknessColorFilter) => void;
  isAnalysisActive?: boolean;
  refreshKey?: number;
  sessionStatus?: 'loading' | 'authenticated' | 'unauthenticated' | 'error';
  accountStatus?: 'loading' | 'connected' | 'unconnected' | 'error';
  initialClusterType?: 'STRUCTURAL' | 'DYNAMIC';
  initialExpandedClusterId?: string;
  initialEvidencePage?: number;
}

export const WeaknessesList: React.FC<WeaknessesListProps> = (props) => {
  if (props.mode === 'library') {
    return (
      <WeaknessLibraryView
        accountId={props.accountId}
        username={props.username}
        isAnalysisActive={props.isAnalysisActive}
        sessionStatus={props.sessionStatus}
        onSelectPractice={props.onSelectPractice}
        onWeaknessCountChange={props.onWeaknessCountChange}
        refreshKey={props.refreshKey}
        initialClusterType={props.initialClusterType}
        initialExpandedClusterId={props.initialExpandedClusterId}
        initialEvidencePage={props.initialEvidencePage}
      />
    );
  }

  return <ExactPositionView {...props} />;
};
