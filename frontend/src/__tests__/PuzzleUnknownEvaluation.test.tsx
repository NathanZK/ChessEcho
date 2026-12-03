import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import Home from '../app/page';
import * as api from '../services/api';
import { continuationService, moveEvaluationService } from '../services/continuationService';
import { adaptWeaknessToPuzzle } from '../components/WeaknessesList';
import { Puzzle } from '@/types/puzzle';

vi.mock('react-chessboard', () => ({
  Chessboard: ({
    options,
  }: {
    options?: {
      onPieceDrop?: (args: { sourceSquare: string; targetSquare: string }) => boolean;
    };
  }) => (
    <div data-testid="mock-chessboard">
      <button
        data-testid="play-target-move"
        onClick={() => options?.onPieceDrop?.({ sourceSquare: 'f1', targetSquare: 'b5' })}
      >
        Play Bb5
      </button>
    </div>
  ),
}));

vi.mock('../services/soundService', () => ({
  playSound: vi.fn(),
  soundService: {
    playMoveSound: vi.fn(),
    isSoundEnabled: vi.fn().mockReturnValue(true),
  },
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchPuzzles: vi.fn(),
    fetchPuzzleContinuation: vi.fn(),
    evaluateMove: vi.fn(),
  };
});

/** A puzzle the backend returned without an evaluation: `evalCp` is absent, not a default. */
const puzzleWithoutEval: Puzzle = {
  puzzleId: 'test-puzzle-no-eval',
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  playerColor: 'WHITE',
  targetMove: 'Bb5',
  openingTitle: 'Ruy Lopez',
  acceptableMoves: [],
  movesPlayed: [],
  priority: 1.0,
  timesReached: 10,
  mistakeCount: 2,
  mistakeRate: 20.0,
};

describe('Puzzle without a backend evaluation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    continuationService.clear();
    moveEvaluationService.clear();
    localStorage.clear();
    window.history.replaceState(null, '', '#puzzles');
    localStorage.setItem('chessecho_username', 'testuser');
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzleWithoutEval]);
  });

  it('shows an explicit unknown evaluation instead of the +0.35 placeholder', async () => {
    render(<Home />);

    await waitFor(() => expect(screen.getByText('Ruy Lopez')).toBeInTheDocument());

    expect(screen.getByText('? N/A')).toBeInTheDocument();
    expect(screen.queryByText('+0.35')).not.toBeInTheDocument();
  });

  it('stays unknown after the target move is played', async () => {
    render(<Home />);
    await waitFor(() => expect(screen.getByText('Ruy Lopez')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('play-target-move'));

    await waitFor(() => expect(screen.getByText('Puzzle Solved! 🎉')).toBeInTheDocument());
    expect(screen.getByText('? N/A')).toBeInTheDocument();
    expect(screen.queryByText('+0.35')).not.toBeInTheDocument();
  });
});

describe('Weakness adapter without a backend evaluation', () => {
  it('leaves evalCp undefined instead of substituting +0.35', () => {
    const weakness = {
      positionId: '00000000-0000-4000-8000-000000000021',
      fen: puzzleWithoutEval.fen,
      bestMove: 'Bb5',
      acceptableMoves: [{ move: 'Bc4', evalLoss: 0.1 }],
      movesPlayed: [{ move: 'd3', timesPlayed: 2, averageLoss: 1.2 }],
      priority: 1,
      timesReached: 1,
      mistakeCount: 1,
      mistakeRate: 0.1,
      averageLoss: 1.2,
      gameUrls: [],
    } as Parameters<typeof adaptWeaknessToPuzzle>[0];

    expect(adaptWeaknessToPuzzle(weakness).evalCp).toBeUndefined();
  });
});
