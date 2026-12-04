import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { toCanonicalMove, derivePositionPlayerColor } from '../utils/chessMove';
import { GameAnalysisMoveDetail } from '../components/GameAnalysisMoveDetail';
import type { AnalyzedPly } from '../services/api';

describe('Game Analysis Practice and Similarity Regressions', () => {
  describe('1. Puzzle move encoding: Stockfish PV UCI to canonical SAN and side-to-move derivation', () => {
    it('converts UCI moves into canonical SAN for the exact position FEN', () => {
      const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
      const knightFen = 'r1bqkbnr/pppppppp/2n5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2';

      const pawnMove = toCanonicalMove(startFen, 'e2e4');
      expect(pawnMove).not.toBeNull();
      expect(pawnMove?.san).toBe('e4');

      const knightMove = toCanonicalMove(knightFen, 'g1f3');
      expect(knightMove).not.toBeNull();
      expect(knightMove?.san).toBe('Nf3');

      // Illegal move returns null
      expect(toCanonicalMove(startFen, 'e2e5')).toBeNull();
    });

    it('derives player color from position side-to-move when occurrence metadata is absent', () => {
      const whiteTurnFen = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 4 4';
      const blackTurnFen = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 4 4';

      // White to move without occurrence metadata
      expect(derivePositionPlayerColor(whiteTurnFen, undefined)).toBe('WHITE');
      expect(derivePositionPlayerColor(whiteTurnFen, null)).toBe('WHITE');

      // Black to move without occurrence metadata
      expect(derivePositionPlayerColor(blackTurnFen, undefined)).toBe('BLACK');
      expect(derivePositionPlayerColor(blackTurnFen, null)).toBe('BLACK');

      // Occurrence metadata takes precedence over FEN side to move
      expect(derivePositionPlayerColor(whiteTurnFen, 'BLACK')).toBe('BLACK');
      expect(derivePositionPlayerColor(blackTurnFen, 'WHITE')).toBe('WHITE');
      expect(derivePositionPlayerColor(whiteTurnFen, 'WHITE')).toBe('WHITE');
    });
  });

  describe('2. Configured threshold consistency', () => {
    const mockPly: AnalyzedPly = {
      plyNumber: 14,
      movePlayed: 'Bc4',
      playerColor: 'WHITE',
      preMoveFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      decisionTimeMs: 12000,
      decisionSeverity: 'CRITICAL',
      bestMove: 'Nf3',
      evalCp: 30,
      evalLoss: 0.50, // 0.50 is between 0.30 and 0.80
      weaknessSeverity: 'INACCURACY',
    };

    it('calls the practice button by whether the move is at the threshold', () => {
      const { rerender } = render(<GameAnalysisMoveDetail ply={mockPly} evalLossThreshold={0.8} onPractice={vi.fn()} />);
      expect(screen.getByText('Practice this position')).toBeDefined();

      rerender(<GameAnalysisMoveDetail ply={mockPly} evalLossThreshold={0.4} onPractice={vi.fn()} />);
      expect(screen.getByText('Practice this mistake')).toBeDefined();
    });
  });
});
