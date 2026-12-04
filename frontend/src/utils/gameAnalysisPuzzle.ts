import type { Puzzle } from '@/types/puzzle';
import type { AnalyzedPly, GameAnalysisResponse, SimilarPositionResult } from '@/services/api';
import { derivePositionPlayerColor, resolveCanonicalPuzzleMove } from './chessMove';

export function buildMistakePracticePuzzle(
  ply: AnalyzedPly,
  analysis: GameAnalysisResponse
): Puzzle {
  const targetMove = resolveCanonicalPuzzleMove(ply.preMoveFen, ply.bestMove);
  const playerColor = derivePositionPlayerColor(ply.preMoveFen, ply.playerColor);
  return {
    puzzleId: `game-analysis-${analysis.gameId}-ply-${ply.plyNumber}`,
    sourceGameId: analysis.gameId,
    source: 'weakness',
    fen: ply.preMoveFen,
    playerColor,
    targetMove,
    openingTitle: `Game Mistake (Move ${Math.ceil(ply.plyNumber / 2)})`,
    acceptableMoves: targetMove ? [{ move: targetMove, evalLoss: 0 }] : [],
    movesPlayed: [],
    priority: 1,
    // No recurrence evidence: one move in one game.
    timesReached: 0,
    mistakeCount: 0,
    mistakeRate: 0,
    evalCp: ply.evalCp ?? undefined,
  };
}

export function buildSimilarPositionPracticePuzzle(
  match: SimilarPositionResult,
  analysis: GameAnalysisResponse
): Puzzle {
  const occ = match.occurrences[0];
  // Without a line the evaluation service judges every move: the move played there may be the mistake.
  const targetMove = resolveCanonicalPuzzleMove(match.fen, match.principalVariations[0]?.moves[0] ?? '');
  const playerColor = derivePositionPlayerColor(match.fen, occ?.playerColor);

  return {
    puzzleId: `game-analysis-similar-${analysis.gameId}-${match.positionId}`,
    source: 'similar',
    fen: match.fen,
    playerColor,
    targetMove,
    openingTitle: `Similar Position (Move ${occ ? Math.ceil(occ.plyNumber / 2) : '?'})`,
    acceptableMoves: targetMove ? [{ move: targetMove, evalLoss: 0 }] : [],
    movesPlayed: [],
    priority: 1,
    // No recurrence evidence: it is someone's similar position, not this account's repeated mistake.
    timesReached: 0,
    mistakeCount: 0,
    mistakeRate: 0,
    positionId: match.positionId,
    eyebrow: 'Similar Position Exploration',
    prompt: 'best move or an acceptable alternative from this matching pawn structure.',
    similarContext: {
      score: match.score,
      rank: match.rank,
      canonicalFen: match.canonicalFen,
    },
  };
}
