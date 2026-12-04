import { getClusterPositions, type ClusterMemberPosition, type WeaknessResponse } from '@/services/api';
import { buildExactPlyChessComUrl } from '@/utils/urlUtils';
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
    positionId: weakness.positionId,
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

/** Every member position of a cluster; throws rather than return a short list. */
export async function fetchAllClusterPositions(
  clusterId: string,
  options: { accountId?: string; playableOnly?: boolean }
): Promise<ClusterMemberPosition[]> {
  const all: ClusterMemberPosition[] = [];
  let page = 0;
  let hasNext = true;
  let expectedTotal: number | null = null;
  let expectedPages: number | null = null;
  while (hasNext) {
    const data = await getClusterPositions(clusterId, { ...options, size: 100, page });
    const batch = data.positions || [];
    if (data.hasNext && batch.length === 0) {
      throw new Error('Inconsistent pagination metadata: empty page received with hasNext=true');
    }
    if (typeof data.totalElements === 'number') expectedTotal ??= data.totalElements;
    if (typeof data.totalPages === 'number') expectedPages ??= data.totalPages;
    all.push(...batch);
    hasNext = Boolean(data.hasNext);
    page++;
  }
  if (expectedTotal !== null && all.length < expectedTotal) {
    throw new Error(`Incomplete playlist: retrieved ${all.length} of ${expectedTotal} positions`);
  }
  if (expectedPages !== null && page < expectedPages) {
    throw new Error(`Incomplete playlist: retrieved ${page} of ${expectedPages} pages`);
  }
  return all;
}

export function clusterPositionToPuzzle(pos: ClusterMemberPosition): Puzzle {
  const playerColor: 'WHITE' | 'BLACK' =
    pos.playerColor === 'WHITE' || pos.playerColor === 'BLACK'
      ? pos.playerColor
      : pos.fen?.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE';
  const gameUrl = pos.platformGameId
    ? buildExactPlyChessComUrl(pos.platformGameId, pos.plyNumber, pos.timeControl)
    : null;
  return {
    puzzleId: pos.positionId,
    positionId: pos.positionId,
    source: 'weakness',
    fen: pos.fen,
    playerColor,
    targetMove: pos.targetMove || '',
    acceptableMoves: pos.acceptableMoves || [],
    openingTitle: `Cluster Weakness: Move ${pos.moveNumber}`,
    movesPlayed: [{ move: pos.movePlayed, timesPlayed: 1, averageLoss: pos.evalLoss ?? 1.0 }],
    priority: Math.round((pos.evalLoss ?? 1.0) * 100),
    timesReached: 1,
    mistakeCount: 1,
    mistakeRate: 100,
    gameUrls: gameUrl ? [gameUrl] : [],
  };
}
