import { describe, expect, it } from 'vitest';
import { POSITION_MESSAGES, editFen, parseFenInput, parsePgnMainLine } from '../utils/positionImport';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

describe('parseFenInput', () => {
  it('trims and accepts a valid FEN', () => {
    expect(parseFenInput(`  ${START_FEN}  `)).toEqual({ ok: true, fen: START_FEN });
  });

  it.each(['', 'not a fen', '8/8/8/8/8/8/8/8 w - -'])(
    'rejects invalid FEN input %j',
    (input) => {
      expect(parseFenInput(input).ok).toBe(false);
    },
  );

  it('detects piece-placement-only FEN inputs missing active color and provides placement', () => {
    const placement = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R';
    const result = parseFenInput(`  ${placement}  `);

    expect(result).toEqual({
      ok: false,
      error: 'Add which side moves.',
      missingActiveColor: true,
      piecePlacement: placement,
    });
  });

  it('rejects structurally invalid 8-rank inputs without flagging missingActiveColor', () => {
    // 8 ranks with no kings
    const invalidPlacement = '8/8/8/8/8/8/8/8';
    const result = parseFenInput(invalidPlacement);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missingActiveColor).toBe(false);
    }
  });
});

describe('parsePgnMainLine', () => {
  it('returns the start position and each main-line ply with exact FEN and SAN history', () => {
    const result = parsePgnMainLine('1. e4 e5 2. Nf3');

    expect(result).toEqual({
      ok: true,
      startFen: START_FEN,
      plies: [
        {
          ply: 0,
          moveNumber: 1,
          color: 'w',
          san: '',
          sanHistory: [],
          fen: START_FEN,
          label: 'Start',
        },
        {
          ply: 1,
          moveNumber: 1,
          color: 'w',
          san: 'e4',
          sanHistory: ['e4'],
          fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
          label: '1. e4',
        },
        {
          ply: 2,
          moveNumber: 1,
          color: 'b',
          san: 'e5',
          sanHistory: ['e4', 'e5'],
          fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
          label: '1... e5',
        },
        {
          ply: 3,
          moveNumber: 2,
          color: 'w',
          san: 'Nf3',
          sanHistory: ['e4', 'e5', 'Nf3'],
          fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
          label: '2. Nf3',
        },
      ],
    });
  });

  it.each(['[Event "No moves"]', '1-0'])('says a game with no moves has none: %j', (input) => {
    expect(parsePgnMainLine(input)).toEqual({ ok: false, error: 'That PGN has no moves.' });
  });

  it('preserves a PGN setup FEN as the start of its selectable history', () => {
    const startFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const result = parsePgnMainLine(
      `[Event "Custom setup"]\n[SetUp "1"]\n[FEN "${startFen}"]\n\n2. Nf3 Nc6`,
    );

    expect(result).toMatchObject({
      ok: true,
      startFen,
      plies: [
        { ply: 0, fen: startFen, sanHistory: [], label: 'Start' },
        { ply: 1, fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2', sanHistory: ['Nf3'] },
        { ply: 2, sanHistory: ['Nf3', 'Nc6'], label: '2... Nc6' },
      ],
    });
  });

  it.each(['', 'not valid PGN'])('rejects malformed PGN input %j', (input) => {
    expect(parsePgnMainLine(input).ok).toBe(false);
  });

  it('rejects a second game with a specific error', () => {
    expect(parsePgnMainLine('1. e4 e5 1-0\n\n[Event "Second game"]\n\n1. d4 d5 0-1')).toEqual({
      ok: false,
      error: 'Paste one game only.',
    });
  });

  it('rejects variations without treating parenthesized comments as variations', () => {
    expect(parsePgnMainLine('1. e4 (1. d4) e5')).toEqual({
      ok: false,
      error: 'Paste the main line only, without variations.',
    });
    expect(parsePgnMainLine('1. e4 {a note (not a variation)} e5').ok).toBe(true);
  });
});

describe('the plain messages of a position that cannot be used', () => {
  it.each([
    ['not a fen', "That isn't a valid position."],
    ['', "That isn't a valid position."],
    ['4k3/8/8/8/8/8/8/8 w - - 0 1', "That isn't a valid position."],
    ['4k3/8/8/8/8/8/8/3PK3 w - - 0 1', "That isn't a valid position."],
    // More pieces than a game can hold.
    ['4k3/8/8/8/8/QQQQQQQQ/QQQQQQQQ/QQQ1K3 w - - 0 1', "That isn't a valid position."],
    ['4k3/8/8/8/8/8/8/4K3 w K - 0 1', "That isn't a valid position."],
    ['4k3/8/8/8/8/8/4R3/4K3 w - - 0 1', "That position can't occur: the side not to move is in check."],
    ['rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', 'This position is already over (checkmate).'],
    ['7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', 'This position is already over (stalemate).'],
    ['bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1', 'Only standard chess is supported.'],
  ])('%j reads %j', (input, error) => {
    expect(parseFenInput(input)).toMatchObject({ ok: false, error });
  });

  // The server reads both counters as 32-bit integers and answers anything else with 400 (FenPositionValidatorTest keeps
  // these strings, bar the last two, which it accepts). chess.js alone would accept most of them, so Practice would open
  // on requests that cannot succeed. The frontend is stricter than the server, never looser.
  it.each([
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4junk',
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4junk 4',
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4.5',
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 2147483648',
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 99999999999999999999 4',
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - +4 4',
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4 5',
  ])('refuses non-numeric text in a move counter: %j', (input) => {
    expect(parseFenInput(input)).toMatchObject({ ok: false, error: POSITION_MESSAGES.invalid });
  });

  it('still accepts the same placement with numeric counters', () => {
    const fen = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    expect(parseFenInput(fen)).toEqual({ ok: true, fen });
  });

  it('allows two kings alone and completes a FEN without move counters', () => {
    expect(parseFenInput('4k3/8/8/8/8/8/8/4K3 w - -')).toEqual({ ok: true, fen: '4k3/8/8/8/8/8/8/4K3 w - - 0 1' });
  });

  it.each([
    ['1. e4 zzz', "That PGN can't be read. Check the moves."],
    ['[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1"]\n\n1. g3 *', 'Only standard chess is supported.'],
  ])('PGN %j reads %j', (input, error) => {
    expect(parsePgnMainLine(input)).toEqual({ ok: false, error });
  });
});

describe('a PGN position after a two-square pawn move', () => {
  it('names the en passant square as imported games do, also when no capture is possible', () => {
    const result = parsePgnMainLine('1. e4 c5 2. Nf3');

    expect(result.ok && result.plies.map((ply) => ply.fen.split(' ')[3])).toEqual(['-', 'e3', 'c6', '-']);
  });
});

describe('editFen', () => {
  const ITALIAN = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';

  it('places, moves and removes pieces', () => {
    expect(editFen('4k3/8/8/8/8/8/8/4K3 w - - 0 1', { type: 'place', square: 'd4', piece: 'Q' }))
      .toBe('4k3/8/8/8/3Q4/8/8/4K3 w - - 0 1');
    expect(editFen('4k3/8/8/8/3Q4/8/8/4K3 w - - 0 1', { type: 'move', from: 'd4', to: 'a1' }))
      .toBe('4k3/8/8/8/8/8/8/Q3K3 w - - 0 1');
    expect(editFen('4k3/8/8/8/8/8/8/Q3K3 w - - 0 1', { type: 'remove', square: 'a1' }))
      .toBe('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
  });

  it('drops the castling rights a moved king or rook carried and clears en passant', () => {
    expect(editFen(ITALIAN, { type: 'move', from: 'e1', to: 'd1' }).split(' ')[2]).toBe('kq');
    expect(editFen(ITALIAN, { type: 'remove', square: 'h8' }).split(' ')[2]).toBe('KQq');
    expect(editFen('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2', { type: 'remove', square: 'a2' }).split(' ')[3]).toBe('-');
  });

  it('keeps the side missing when the FEN has none', () => {
    expect(editFen('4k3/8/8/8/8/8/8/4K3', { type: 'place', square: 'a1', piece: 'r' })).toBe('4k3/8/8/8/8/8/8/r3K3');
  });
});
