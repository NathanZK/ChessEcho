import { useState } from 'react';
import type { AnalyzedPly, GameAnalysisResponse } from '@/services/api';
import { similarPrefsStore, type GameAnalysisReturnSnapshot } from '@/utils/browserStores';
import {
  DEFAULT_TIMING_FILTERS,
  filterQualifyingPlies,
  toggleTimingCategory,
  type DecisionSeverityCategory,
} from '@/utils/gameAnalysisFilters';
import { EVALUATION_LOSS_LOWER_BOUNDS_PAWNS } from '@/utils/severityNames';

/** The filters, starting where an earlier visit left them, else at the level chosen for "Analyze". */
function useMoveFilters(restore: Partial<GameAnalysisReturnSnapshot> | undefined) {
  const [threshold, setThreshold] = useState(
    () => restore?.evalLossThreshold ?? EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[similarPrefsStore.getSnapshot().level]
  );
  const [timingFilters, setTimingFilters] = useState(restore?.timingFilters ?? DEFAULT_TIMING_FILTERS);
  const [wholeGame, setWholeGame] = useState(restore?.wholeGame ?? false);
  return { threshold, timingFilters, wholeGame, setThreshold, setTimingFilters, setWholeGame };
}

/**
 * The moves listed (yours above the filters, or every move of the game) and the open one. A move arriving later never
 * moves the reader: it is only counted.
 */
export function useMoveSelection(
  analysis: GameAnalysisResponse | null,
  side: 'WHITE' | 'BLACK',
  restore: Partial<GameAnalysisReturnSnapshot> | undefined
) {
  const { threshold, timingFilters, wholeGame, setThreshold, setTimingFilters, setWholeGame } = useMoveFilters(restore);
  const [selected, setSelected] = useState<number | null>(restore?.plyNumber ?? null);
  // The moves there were when the reader last chose one.
  const [seen, setSeen] = useState<number[] | null>(null);

  const plies = analysis?.plies ?? [];
  const yours = plies.filter((ply) => ply.playerColor === side);
  const listOf = (loss: number, timing: DecisionSeverityCategory[], whole: boolean) =>
    whole ? plies : filterQualifyingPlies(yours, loss, timing);
  const listed = listOf(threshold, timingFilters, wholeGame);
  const open = plies.find((ply) => ply.plyNumber === selected) ?? null;

  // The first listed move opens by itself, once; a requested move is waited for until every move is in.
  const gone = !open && analysis?.analysisStatus === 'ANALYZED';
  if ((selected === null || gone) && listed.length > 0) setSelected(listed[0].plyNumber);
  if (seen === null && listed.length > 0) setSeen(plies.map((ply) => ply.plyNumber));

  /** A filter change keeps the open move while it is still listed. */
  const refilter = (next: AnalyzedPly[]) => {
    if (!next.some((ply) => ply.plyNumber === selected)) setSelected(next[0]?.plyNumber ?? null);
  };

  return {
    threshold,
    timingFilters,
    wholeGame,
    selected,
    yours,
    listed,
    active: open,
    newMoves: seen ? listed.filter((ply) => !seen.includes(ply.plyNumber)).length : 0,
    select: (plyNumber: number) => {
      setSelected(plyNumber);
      setSeen(plies.map((ply) => ply.plyNumber));
    },
    changeThreshold: (value: number) => {
      setThreshold(value);
      refilter(listOf(value, timingFilters, wholeGame));
    },
    toggleTiming: (category: DecisionSeverityCategory) => {
      const next = toggleTimingCategory(timingFilters, category);
      setTimingFilters(next);
      refilter(listOf(threshold, next, wholeGame));
    },
    toggleWholeGame: () => {
      setWholeGame(!wholeGame);
      refilter(listOf(threshold, timingFilters, !wholeGame));
    },
  };
}

export type MoveSelection = ReturnType<typeof useMoveSelection>;
