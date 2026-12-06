import { Chess, DEFAULT_POSITION, validateFen } from 'chess.js';

export interface PgnPly {
  ply: number;
  moveNumber: number;
  color: 'w' | 'b';
  san: string;
  sanHistory: string[];
  fen: string;
  label: string;
}

export type FenParseResult =
  | { ok: true; fen: string }
  | {
      ok: false;
      error: string;
      missingActiveColor?: boolean;
      piecePlacement?: string;
    };

export type PgnParseResult =
  | { ok: true; startFen: string; plies: PgnPly[] }
  | { ok: false; error: string };

/** The one set of words for a position or game that cannot be used (F149, F150, F153). */
export const POSITION_MESSAGES = {
  invalid: "That isn't a valid position.",
  missingSide: 'Add which side moves.',
  unreadablePgn: "That PGN can't be read. Check the moves.",
  manyGames: 'Paste one game only.',
  variations: 'Paste the main line only, without variations.',
  waitingSideInCheck: "That position can't occur: the side not to move is in check.",
  checkmate: 'This position is already over (checkmate).',
  stalemate: 'This position is already over (stalemate).',
  standardOnly: 'Only standard chess is supported.',
  noMoves: 'That PGN has no moves.',
};

const TAG_PAIR = /^\[\s*[A-Za-z0-9_]+\s+"(?:\\.|[^"\\])*"\s*\]/;
const TAG_PAIR_ANYWHERE = /\[\s*[A-Za-z0-9_]+\s+"(?:\\.|[^"\\])*"\s*\]/;
/** A variant header, or a starting position whose castling field names rook files (Chess960). */
const NON_STANDARD_PGN = /\[\s*Variant\s+"(?!standard"|from position")|\[\s*FEN\s+"\S+\s+[wb]\s+[A-Ha-h]/i;

export const SAMPLE_POSITIONS = [
  {
    name: 'Italian Game',
    fen: 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
  },
  {
    name: 'Sicilian Defense',
    fen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2',
  },
  {
    name: 'French Defense',
    fen: 'rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
  },
  {
    name: "Queen's Gambit",
    fen: 'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq c3 0 2',
  },
];

const FEN_DEFAULTS = ['w', '-', '-', '0', '1'];
/** Where the king and rook of each castling right stand: [row from the top, column] and the piece letter. */
const CASTLING_HOMES: Record<string, [number, number, string][]> = {
  K: [[7, 4, 'K'], [7, 7, 'R']],
  Q: [[7, 4, 'K'], [7, 0, 'R']],
  k: [[0, 4, 'k'], [0, 7, 'r']],
  q: [[0, 4, 'k'], [0, 0, 'r']],
};

/** The 8x8 pieces of a FEN placement field ('' for empty), or null when it cannot be drawn as a board. */
export function placementGrid(placement: string): string[][] | null {
  const ranks = placement.split('/');
  if (ranks.length !== 8) return null;
  const grid = ranks.map((rank) =>
    [...rank].flatMap((char) => (/[1-8]/.test(char) ? Array<string>(Number(char)).fill('') : [char]))
  );
  return grid.every((row) => row.length === 8 && row.every((piece) => /^[prnbqkPRNBQK]?$/.test(piece))) ? grid : null;
}

const hasCastlingHome = (grid: string[][], right: string) =>
  CASTLING_HOMES[right]?.every(([row, column, piece]) => grid[row][column] === piece) ?? false;

export type BoardEdit =
  | { type: 'place'; square: string; piece: string }
  | { type: 'move'; from: string; to: string }
  | { type: 'remove'; square: string };

const cellOf = (square: string): [number, number] => [8 - Number(square[1]), square.charCodeAt(0) - 97];

/**
 * The FEN after one board edit (F146). Edits need not be legal moves. Castling rights that no longer have their king
 * and rook are dropped and the en passant square is cleared; a FEN with no side to move stays without one.
 */
export function editFen(fen: string, edit: BoardEdit): string {
  const [placement, side, castling = '-', , halfmove = '0', fullmove = '1'] = fen.trim().split(/\s+/);
  const grid = placementGrid(placement);
  if (!grid) return fen;
  const set = (square: string, piece: string) => {
    const [row, column] = cellOf(square);
    grid[row][column] = piece;
  };
  if (edit.type === 'place') set(edit.square, edit.piece);
  if (edit.type === 'remove') set(edit.square, '');
  if (edit.type === 'move' && edit.from !== edit.to) {
    const [row, column] = cellOf(edit.from);
    const piece = grid[row][column];
    if (piece) {
      set(edit.to, piece);
      set(edit.from, '');
    }
  }
  const next = grid
    .map((row) => row.map((piece) => piece || '1').join('').replace(/1+/g, (run) => String(run.length)))
    .join('/');
  if (!side) return next;
  const rights = [...castling].filter((right) => hasCastlingHome(grid, right)).join('') || '-';
  return `${next} ${side} ${rights} - ${halfmove} ${fullmove}`;
}

/** More than 16 pieces or 8 pawns of one colour: no game can reach it, and the server refuses it. */
const hasTooManyPieces = (grid: string[][]) =>
  ['PRNBQK', 'prnbqk'].some((side) => {
    const pieces = grid.flat().filter((piece) => piece && side.includes(piece));
    return pieces.length > 16 || pieces.filter((piece) => piece.toLowerCase() === 'p').length > 8;
  });

const refused = (error: string): FenParseResult => ({ ok: false, error, missingActiveColor: false });

/** Why a structurally valid FEN still cannot be played from, or null. */
function unplayableReason(fen: string, grid: string[][]): string | null {
  const chess = new Chess(fen);
  const castling = fen.split(' ')[2];
  if (castling !== '-' && ![...castling].every((right) => hasCastlingHome(grid, right))) return POSITION_MESSAGES.invalid;
  const waiting = chess.turn() === 'w' ? 'b' : 'w';
  const [king] = chess.findPiece({ type: 'k', color: waiting });
  if (chess.isAttacked(king, chess.turn())) return POSITION_MESSAGES.waitingSideInCheck;
  if (chess.isCheckmate()) return POSITION_MESSAGES.checkmate;
  return chess.isStalemate() ? POSITION_MESSAGES.stalemate : null;
}

export function parseFenInput(input: string): FenParseResult {
  const tokens = input.trim().split(/\s+/);
  const grid = placementGrid(tokens[0]);
  if (!grid || tokens.length > 6 || hasTooManyPieces(grid)) return refused(POSITION_MESSAGES.invalid);
  if (/^[A-Ha-h]+$/.test(tokens[2] ?? '')) return refused(POSITION_MESSAGES.standardOnly);
  // chess.js reads a counter with parseInt, so "4junk" passes; the server parses a 32-bit integer and answers 400.
  // Nine digits keep clear of its 2147483647 limit.
  if (!tokens.slice(4).every((counter) => /^\d{1,9}$/.test(counter))) return refused(POSITION_MESSAGES.invalid);

  if (tokens.length === 1) {
    const drawable = ['w', 'b'].some((side) => validateFen(`${tokens[0]} ${side} - - 0 1`).ok);
    if (!drawable) return refused(POSITION_MESSAGES.invalid);
    return { ok: false, error: POSITION_MESSAGES.missingSide, missingActiveColor: true, piecePlacement: tokens[0] };
  }

  const fen = [...tokens, ...FEN_DEFAULTS.slice(tokens.length - 1)].join(' ');
  if (!validateFen(fen).ok) return refused(POSITION_MESSAGES.invalid);
  try {
    const reason = unplayableReason(fen, grid);
    return reason ? refused(reason) : { ok: true, fen };
  } catch {
    return refused(POSITION_MESSAGES.invalid);
  }
}

export function parsePgnMainLine(input: string): PgnParseResult {
  const pgn = input.trim();
  if (!pgn) return { ok: false, error: POSITION_MESSAGES.unreadablePgn };
  if (NON_STANDARD_PGN.test(pgn)) {
    return { ok: false, error: POSITION_MESSAGES.standardOnly };
  }

  const scanned = scanPgn(pgn);
  if (scanned.hasVariation) {
    return { ok: false, error: POSITION_MESSAGES.variations };
  }
  if (scanned.unclosedComment) {
    return { ok: false, error: POSITION_MESSAGES.unreadablePgn };
  }
  if (hasTagPairAfterInitialHeaders(scanned.visibleText)) {
    return { ok: false, error: POSITION_MESSAGES.manyGames };
  }

  try {
    const game = new Chess();
    game.loadPgn(pgn);

    const headers = game.getHeaders();
    const startFen = headers.SetUp === '1' && headers.FEN
      ? headers.FEN
      : DEFAULT_POSITION;
    const start = new Chess(startFen);
    const startFields = start.fen().split(' ');
    const verboseMoves = game.history({ verbose: true });
    if (verboseMoves.length === 0) {
      return { ok: false, error: POSITION_MESSAGES.noMoves };
    }
    const sanHistory: string[] = [];
    const plies: PgnPly[] = [
      {
        ply: 0,
        moveNumber: Number(startFields[5]),
        color: startFields[1] === 'b' ? 'b' : 'w',
        san: '',
        sanHistory: [],
        fen: start.fen(),
        label: 'Start',
      },
    ];

    for (const move of verboseMoves) {
      sanHistory.push(move.san);
      const moveNumber = Number(move.before.split(' ')[5]);
      plies.push({
        ply: sanHistory.length,
        moveNumber,
        color: move.color,
        san: move.san,
        sanHistory: [...sanHistory],
        fen: withEnPassantSquare(move),
        label: `${moveNumber}${move.color === 'b' ? '...' : '.'} ${move.san}`,
      });
    }

    return { ok: true, startFen: start.fen(), plies };
  } catch {
    return { ok: false, error: POSITION_MESSAGES.unreadablePgn };
  }
}

/**
 * Imported games record the en passant square after every two-square pawn move; chess.js records it only when a capture
 * is possible. A PGN position must name it too, or it is not recognised as the same position.
 */
function withEnPassantSquare({ after, flags, from, to }: { after: string; flags: string; from: string; to: string }): string {
  if (!flags.includes('b')) return after;
  const fields = after.split(' ');
  fields[3] = `${from[0]}${(Number(from[1]) + Number(to[1])) / 2}`;
  return fields.join(' ');
}

function scanPgn(input: string): {
  visibleText: string;
  hasVariation: boolean;
  unclosedComment: boolean;
} {
  let visibleText = '';
  let inBraceComment = false;
  let inLineComment = false;
  let inTag = false;
  let inTagString = false;
  let escaped = false;
  let hasVariation = false;

  for (const char of input) {
    if (inBraceComment) {
      if (char === '}') inBraceComment = false;
      visibleText += ' ';
      continue;
    }
    if (inLineComment) {
      if (char === '\n') {
        inLineComment = false;
        visibleText += '\n';
      } else {
        visibleText += ' ';
      }
      continue;
    }
    if (inTagString) {
      visibleText += char;
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inTagString = false;
      }
      continue;
    }

    if (!inTag && char === '{') {
      inBraceComment = true;
      visibleText += ' ';
    } else if (!inTag && char === ';') {
      inLineComment = true;
      visibleText += ' ';
    } else if (!inTag && char === '(') {
      hasVariation = true;
      visibleText += char;
    } else {
      if (char === '[' && !inTag) inTag = true;
      if (char === '"' && inTag) inTagString = true;
      if (char === ']' && inTag) inTag = false;
      visibleText += char;
    }
  }

  return { visibleText, hasVariation, unclosedComment: inBraceComment };
}

function hasTagPairAfterInitialHeaders(pgn: string): boolean {
  let cursor = 0;
  let foundInitialHeader = false;

  while (cursor < pgn.length) {
    while (/\s/.test(pgn[cursor] ?? '')) cursor += 1;
    const match = TAG_PAIR.exec(pgn.slice(cursor));
    if (!match) break;
    foundInitialHeader = true;
    cursor += match[0].length;
  }

  return TAG_PAIR_ANYWHERE.test(pgn.slice(cursor)) || (!foundInitialHeader && TAG_PAIR_ANYWHERE.test(pgn));
}
