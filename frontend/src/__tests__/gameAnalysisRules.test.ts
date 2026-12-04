import { describe, expect, it } from 'vitest';
import {
  costliestPlies,
  emptyListMessage,
  gameCardStatus,
  readGameLink,
  userSide,
  type AnalyzedPly,
} from '../utils/gameAnalysisFilters';

const ply = (plyNumber: number, evalLoss: number | null, playerColor: 'WHITE' | 'BLACK' = 'WHITE'): AnalyzedPly => ({
  plyNumber,
  movePlayed: 'e4',
  playerColor,
  preMoveFen: 'x',
  evalLoss,
});

describe('game analysis rules', () => {
  it('takes your side from your username, whatever its case, else White', () => {
    const players = { whiteUsername: 'Rival', blackUsername: 'Hero' };
    expect(userSide(players, 'hero')).toBe('BLACK');
    expect(userSide(players, 'rival')).toBe('WHITE');
    expect(userSide(players, undefined)).toBe('WHITE');
  });

  it('searches the costliest moves at or above the level, and says how many qualified', () => {
    const plies = [ply(1, 0.9), ply(3, 2.2), ply(5, 0.5), ply(7, null), ply(9, 1.6)];
    expect(costliestPlies(plies, 0.8, 2)).toEqual({ searched: [ply(3, 2.2), ply(9, 1.6)], qualifying: 3 });
  });

  it('says why the move list is empty only once every move is analysed', () => {
    expect(emptyListMessage([ply(1, 1.0)], 1.5, 'ANALYZED', ['All'])).toBe('No mistakes at 1.50 pawns (Blunder).');
    expect(emptyListMessage([ply(1, 0.1)], 0.8, 'ANALYZED', ['All'])).toBe('No inaccuracies, mistakes or blunders in this game.');
    expect(emptyListMessage([ply(1, 2)], 0.8, 'ANALYZED', ['Critical'])).toBe('No moves match these filters.');
    expect(emptyListMessage([], 0.8, 'IN_PROGRESS', ['All'])).toBe('No listed moves yet.');
  });

  it.each([
    [{}, 'Not analysed yet'],
    [{ analysisStatus: 'WAITING' }, 'Waiting…'],
    [{ analysisStatus: 'IN_PROGRESS', movesAnalysed: 12, movesTotal: 40 }, 'Analysing… 12 of 40 moves'],
    [{ analysisStatus: 'PARTLY_ANALYZED', movesAnalysed: 18, movesTotal: 40 }, 'Partly analysed · 18 of 40 moves'],
    [{ analysisStatus: 'ANALYZED', mistakeCount: 2, blunderCount: 1 }, '2 mistakes · 1 blunder'],
    [{ analysisStatus: 'ANALYZED', mistakeCount: 1, blunderCount: 0 }, '1 mistake · 0 blunders'],
  ] as const)('words a card from %o', (game, words) => {
    expect(gameCardStatus(game)).toBe(words);
  });

  it('reads the game and move a link names', () => {
    expect(readGameLink('#game-analysis?game=g-1&ply=9')).toEqual({ gameId: 'g-1', plyNumber: 9 });
    expect(readGameLink('#game-analysis?game=g-1')).toEqual({ gameId: 'g-1', plyNumber: null });
    expect(readGameLink('#game-analysis')).toBeNull();
    expect(readGameLink('#puzzles?game=g-1')).toBeNull();
  });
});
