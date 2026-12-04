import { Chess } from 'chess.js';

export interface CanonicalMove {
  from: string;
  to: string;
  promotion: string | null;
  san: string;
}

function parseStringMove(chess: Chess, trimmed: string) {
  try {
    return chess.move(trimmed);
  } catch {
    const uciMatch = /^([a-h][1-8])([a-h][1-8])([qrbnQRBN])?$/.exec(trimmed);
    if (!uciMatch) return null;
    try {
      return chess.move({
        from: uciMatch[1],
        to: uciMatch[2],
        promotion: uciMatch[3]?.toLowerCase(),
      });
    } catch {
      return null;
    }
  }
}

/**
 * Normalizes a chess move representation (SAN, UCI, or coordinate object)
 * into a canonical coordinate identity (from, to, promotion) strictly against
 * the provided immutable reference FEN.
 *
 * Returns null if the FEN is invalid, or if the move is illegal/unparseable.
 */
export function toCanonicalMove(
  fen: string,
  moveInput: string | { from: string; to: string; promotion?: string } | null | undefined
): CanonicalMove | null {
  if (!fen || !moveInput) return null;
  try {
    const chess = new Chess(fen);
    let moveObj = null;

    if (typeof moveInput === 'string') {
      const trimmed = moveInput.trim();
      if (!trimmed) return null;
      moveObj = parseStringMove(chess, trimmed);
    } else {
      // Object input { from, to, promotion }
      moveObj = chess.move({
        from: moveInput.from,
        to: moveInput.to,
        promotion: moveInput.promotion?.toLowerCase(),
      });
    }

    if (!moveObj) return null;

    return {
      from: moveObj.from,
      to: moveObj.to,
      promotion: moveObj.promotion ? moveObj.promotion.toLowerCase() : null,
      san: moveObj.san,
    };
  } catch {
    return null;
  }
}

/**
 * Compares two moves for canonical identity (origin, destination, promotion piece).
 */
export function areMovesEqual(
  m1: CanonicalMove | null | undefined,
  m2: CanonicalMove | null | undefined
): boolean {
  if (!m1 || !m2) return false;
  return m1.from === m2.from && m1.to === m2.to && m1.promotion === m2.promotion;
}

/**
 * Converts a centipawn score to absolute White perspective.
 *
 * In UCI and Stockfish, evaluation scores are relative to the side to move
 * (+ = side to move is winning). This helper converts relative centipawns
 * to absolute centipawns (+ = White is winning, - = Black is winning).
 *
 * @param evalCp Centipawn evaluation relative to the player to move in [fenOrColor].
 * @param fenOrColor The chess position in FEN notation before the move was played, or a color indicator ('WHITE' | 'BLACK' | 'w' | 'b').
 * @returns Absolute centipawns from White's perspective (+ = White advantage, - = Black advantage).
 */
export function toWhitePerspective(evalCp: number, fenOrColor: string): number {
  const trimmed = fenOrColor.trim();
  const isWhite =
    trimmed === 'WHITE' ||
    trimmed === 'w' ||
    (trimmed.includes(' ') ? trimmed.split(/\s+/)[1] === 'w' : false);
  return isWhite ? evalCp : -evalCp;
}

/**
 * Resolves player color from occurrence metadata, falling back strictly to
 * the FEN position side-to-move so that positions never default to Black.
 */
export function derivePositionPlayerColor(
  fen: string,
  occurrenceColor?: string | null
): 'WHITE' | 'BLACK' {
  if (occurrenceColor) {
    const norm = occurrenceColor.trim().toUpperCase();
    if (norm === 'WHITE' || norm === 'BLACK') return norm;
  }
  const turn = fen.trim().split(/\s+/)[1];
  return turn === 'b' ? 'BLACK' : 'WHITE';
}

/**
 * Converts a raw move (UCI or SAN) into canonical SAN using the position FEN.
 */
export function resolveCanonicalPuzzleMove(fen: string, rawMove?: string | null): string {
  if (!rawMove) return '';
  const canonical = toCanonicalMove(fen, rawMove);
  return canonical ? canonical.san : rawMove;
}

/** The position after `san` is played in `fen`, with the squares it left and reached; null when it cannot be played. */
export function applyMove(fen: string, san: string): { fen: string; from: string; to: string } | null {
  try {
    const move = new Chess(fen).move(san);
    return { fen: move.after, from: move.from, to: move.to };
  } catch {
    return null;
  }
}
