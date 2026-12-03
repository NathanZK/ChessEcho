import { describe, it, expect } from "vitest";
import { buildExactPlyChessComUrl, isValidChessComUrl } from '../utils/urlUtils';

describe('buildExactPlyChessComUrl', () => {
  it('appends move parameter to live game URL', () => {
    const result = buildExactPlyChessComUrl('https://www.chess.com/game/live/123456789', 15);
    expect(result).toBe('https://www.chess.com/game/live/123456789?move=15');
  });

  it('replaces existing move parameter in URL', () => {
    const result = buildExactPlyChessComUrl('https://www.chess.com/game/live/123456789?move=2', 20);
    expect(result).toBe('https://www.chess.com/game/live/123456789?move=20');
  });

  it('formats raw numeric ID as live game by default', () => {
    const result = buildExactPlyChessComUrl('987654321', 12, '600');
    expect(result).toBe('https://www.chess.com/game/live/987654321?move=12');
  });

  it('formats raw numeric ID as daily game when timeControl indicates daily', () => {
    const result = buildExactPlyChessComUrl('987654321', 8, 'daily');
    expect(result).toBe('https://www.chess.com/game/daily/987654321?move=8');
  });

  it('clamps negative ply to zero', () => {
    const result = buildExactPlyChessComUrl('https://www.chess.com/game/live/123456789', -5);
    expect(result).toBe('https://www.chess.com/game/live/123456789?move=0');
  });

  it('returns null for non-Chess.com hostname', () => {
    const result = buildExactPlyChessComUrl('https://www.lichess.org/game/live/12345', 10);
    expect(result).toBeNull();
  });

  it('returns null for invalid/unsupported paths', () => {
    const result = buildExactPlyChessComUrl('https://www.chess.com/member/magnus', 10);
    expect(result).toBeNull();
  });

  it('returns null for empty or malformed identifier', () => {
    expect(buildExactPlyChessComUrl('', 10)).toBeNull();
    expect(buildExactPlyChessComUrl('invalid-uuid-abc', 10)).toBeNull();
  });
});

describe('isValidChessComUrl', () => {
  it('returns true for valid https and http chess.com game URLs', () => {
    expect(isValidChessComUrl('https://www.chess.com/game/live/123')).toBe(true);
    expect(isValidChessComUrl('http://www.chess.com/game/live/123')).toBe(true);
    expect(isValidChessComUrl('https://chess.com/game/daily/456')).toBe(true);
    expect(isValidChessComUrl('https://www.chess.com/game/computer/789')).toBe(true);
    expect(isValidChessComUrl('  https://www.chess.com/game/live/123?move=5  ')).toBe(true);
  });

  it('returns false for null, undefined, empty, or non-string input', () => {
    expect(isValidChessComUrl(null)).toBe(false);
    expect(isValidChessComUrl(undefined)).toBe(false);
    expect(isValidChessComUrl('')).toBe(false);
    expect(isValidChessComUrl('   ')).toBe(false);
    expect(isValidChessComUrl(12345)).toBe(false);
  });

  it('returns false for non-chess.com hostnames and lookalikes', () => {
    expect(isValidChessComUrl('https://lichess.org/game/live/123')).toBe(false);
    expect(isValidChessComUrl('https://evil-chess.com/game/live/123')).toBe(false);
    expect(isValidChessComUrl('https://chess.com.attacker.com/game/live/123')).toBe(false);
  });

  it('returns false for non-http/https protocols', () => {
    expect(isValidChessComUrl('ftp://www.chess.com/game/live/123')).toBe(false);
    expect(isValidChessComUrl('javascript:alert(1)')).toBe(false);
  });

  it('returns false for unsupported paths or malformed URLs', () => {
    expect(isValidChessComUrl('https://www.chess.com/member/testuser')).toBe(false);
    expect(isValidChessComUrl('https://www.chess.com/news/123')).toBe(false);
    expect(isValidChessComUrl('not a url')).toBe(false);
  });
});
