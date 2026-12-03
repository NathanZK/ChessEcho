import { describe, expect, it } from 'vitest';
import { chessComSentence, failureSentence, lastMonths, periodWords } from '../utils/importWording';

const NOW = new Date('2026-02-15T00:00:00Z');

describe('import wording', () => {
  it('sends the current month and N - 1 months before it, across a year boundary', () => {
    expect(lastMonths(1, NOW)).toEqual({ fromDate: '2026-02', toDate: '2026-02' });
    expect(lastMonths(3, NOW)).toEqual({ fromDate: '2025-12', toDate: '2026-02' });
    expect(lastMonths(12, NOW)).toEqual({ fromDate: '2025-03', toDate: '2026-02' });
  });

  it('names a period from its months', () => {
    expect(periodWords('2026-02', '2026-02', NOW)).toBe('in the last 1 month');
    expect(periodWords('2025-12', '2026-02', NOW)).toBe('in the last 3 months');
    expect(periodWords(undefined, null, NOW)).toBe('');
    expect(periodWords('2025-09', '2025-11', NOW)).toBe('from Sep 2025 to Nov 2025');
    expect(periodWords('2025-09', undefined, NOW)).toBe('from Sep 2025');
    expect(periodWords(undefined, '2025-11', NOW)).toBe('up to Nov 2025');
  });

  it('writes one sentence per failure reason and never the server text', () => {
    expect(failureSentence('CHESS_COM_BUSY', 'carlsen')).toBe("Chess.com didn't answer. Try again in a few minutes.");
    expect(failureSentence('PLAYER_NOT_FOUND', 'carlsen')).toBe('Chess.com has no player called carlsen.');
    expect(failureSentence('INTERRUPTED', 'carlsen')).toBe('The import stopped before it finished. Try again.');
    expect(failureSentence(undefined, 'carlsen')).toBe('Something went wrong with this import. Try again.');
  });

  it('keeps "not found" apart from "unreachable" when a connect or start is refused', () => {
    expect(chessComSentence(404, 'PLAYER_NOT_FOUND', 'x')).toBe('Chess.com has no player called x.');
    expect(chessComSentence(503, 'CHESS_COM_UNAVAILABLE', 'x')).toBe("Chess.com didn't answer. Try again in a few minutes.");
    expect(chessComSentence(404, 'ACCOUNT_NOT_FOUND', 'x')).toBeNull();
  });
});
