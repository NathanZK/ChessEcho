'use client';

import React from 'react';
import { ExactPositionView } from './ExactPositionView';
import { WeaknessLibraryView, type LibraryPracticeContext } from './WeaknessLibraryView';
import type { AccountAnalysisControl } from '@/hooks/useAccountAnalysis';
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
  /** The account's analysis, shared by both pages. */
  analysis?: AccountAnalysisControl;
  refreshKey?: number;
  sessionStatus?: 'loading' | 'authenticated' | 'unauthenticated' | 'error';
  accountStatus?: 'loading' | 'connected' | 'unconnected' | 'error';
  practisedClusterId?: string;
  onPractisedChecked?: () => void;
  openClusterId?: string;
  onOpenClusterChange?: (clusterId: string | null) => void;
}

export const WeaknessesList: React.FC<WeaknessesListProps> = (props) => {
  if (props.mode === 'library') {
    return <WeaknessLibraryView {...props} />;
  }

  return <ExactPositionView {...props} />;
};
