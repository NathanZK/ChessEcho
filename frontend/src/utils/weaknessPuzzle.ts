import type { WeaknessResponse } from '@/services/api';
import type { Puzzle } from '@/types/puzzle';

export function sideOf(weakness: WeaknessResponse): 'WHITE' | 'BLACK' {
  return weakness.playerColor ?? (weakness.fen?.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE');
}

export function adaptWeaknessToPuzzle(
  weakness: WeaknessResponse,
  fallbackColor: 'WHITE' | 'BLACK' = 'WHITE'
): Puzzle {
  const fenTurn = weakness.fen ? weakness.fen.split(' ')[1] : undefined;
  const playerColor: 'WHITE' | 'BLACK' =
    fenTurn === 'b' ? 'BLACK' : fenTurn === 'w' ? 'WHITE' : fallbackColor;

  return {
    puzzleId: weakness.positionId,
    source: 'weakness',
    fen: weakness.fen,
    playerColor,
    targetMove: weakness.bestMove || '',
    openingTitle: 'Weakness Position',
    acceptableMoves: weakness.acceptableMoves || [],
    movesPlayed: weakness.movesPlayed || [],
    priority: weakness.priority,
    timesReached: weakness.timesReached,
    mistakeCount: weakness.mistakeCount,
    mistakeRate: weakness.mistakeRate,
    gameUrls: weakness.gameUrls || [],
    evalCp: typeof weakness.evalCp === 'number' ? weakness.evalCp : undefined,
  };
}
