import type { LongDecisionTimeControl, DecisionSeverity } from '../services/api';

export type ColorFilter = 'BOTH' | 'WHITE' | 'BLACK';

export type PuzzleSource = 'puzzle' | 'weakness' | 'long-decision' | 'similar' | 'supplied';

export interface LongDecisionContext {
  timeControl: LongDecisionTimeControl;
  decisionTimeMs: number;
  movePlayed: string;
  severity: DecisionSeverity;
  gameUrl?: string | null;
  platformGameId?: string;
  plyNumber?: number;
}

export interface SimilarPositionContext {
  score?: number;
  rank?: number;
  canonicalFen?: string;
}

export interface AcceptableMove {
  move: string;
  evalLoss: number;
}

export interface MoveBreakdown {
  move: string;
  timesPlayed: number;
  averageLoss: number;
}

export type PuzzleTag = 'LOSS' | 'DECISION_TIME';

/** The cluster a queue puzzle is served under, as `GET /api/puzzles` names it. */
export interface PuzzleWeakness {
  clusterId: string;
  clusterType: 'STRUCTURAL' | 'DYNAMIC';
  /** Place among its type in the unfiltered weakness list; 1 is the most costly. */
  rank: number;
  /** Band of the weakness's mean mistake loss; null without a mistake. */
  criticality: string | null;
  /** The weakness's puzzles after filters, and this one's 1-based place among them. */
  puzzleCount: number;
  indexInWeakness: number;
}

export interface Puzzle {
  puzzleId: string;
  /** Where the position came from. Kept as data only: the practice view never branches on it. */
  source?: PuzzleSource;
  /** The stored position row, when there is one. Without it the position is identified by `fen` and `playerColor`. */
  positionId?: string;
  /** The game the position was taken from; left out of its own similar positions. */
  sourceGameId?: string;
  /** Typed in by the user: it has no timer and does not feed scheduling. */
  typedIn?: boolean;
  /** Already in the account's practice history (opened from Progress): its answers keep its schedule, which is what
   * Progress is built from, though it carries no recurrence counts to show. */
  practised?: boolean;
  /** The small line above the heading, and the sentence shown before the first move. */
  eyebrow?: string;
  prompt?: string;
  fen: string;
  playerColor: 'WHITE' | 'BLACK';
  targetMove: string;
  openingTitle: string;
  acceptableMoves: AcceptableMove[];
  movesPlayed: MoveBreakdown[];
  priority: number;
  timesReached: number;
  mistakeCount: number;
  mistakeRate: number;
  gameUrls?: string[];
  evalCp?: number; // Stockfish evaluation in centipawns (e.g. +50 = +0.5 pawns)
  longDecisionContext?: LongDecisionContext;
  similarContext?: SimilarPositionContext;
  /** Set on queue puzzles only. */
  weakness?: PuzzleWeakness;
  tags?: PuzzleTag[];
}

/**
 * True when the position has genuine recurrence evidence from the account's games (times reached or mistakes made).
 * Positions without it are built with zeros, so no 0.0% / 0 games statistics are ever fabricated for them.
 */
export function isWeaknessBacked(puzzle: Puzzle | null | undefined): boolean {
  if (!puzzle) return false;
  return (puzzle.timesReached ?? 0) > 0 || (puzzle.mistakeCount ?? 0) > 0;
}
