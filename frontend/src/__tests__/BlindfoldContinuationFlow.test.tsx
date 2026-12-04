import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { Chess } from 'chess.js';
import Home from '../app/page';
import * as api from '../services/api';
import { continuationService, moveEvaluationService } from '../services/continuationService';
import type { Puzzle } from '@/types/puzzle';

const DROPS: Array<[string, string]> = [
  ['e7', 'e5'],
  ['h7', 'h6'],
  ['g1', 'f3'],
  ['b8', 'c6'],
  ['e2', 'e4'],
];

vi.mock('react-chessboard', () => ({
  Chessboard: ({
    options,
  }: {
    options: {
      position: string;
      boardOrientation?: string;
      darkSquareStyle?: React.CSSProperties;
      lightSquareStyle?: React.CSSProperties;
      onPieceDrop?: (args: { sourceSquare: string; targetSquare: string }) => boolean;
    };
  }) => (
    <div
      data-testid="mock-chessboard"
      data-position={options.position}
      data-orientation={options.boardOrientation ?? 'white'}
      data-dark={JSON.stringify(options.darkSquareStyle ?? null)}
      data-light={JSON.stringify(options.lightSquareStyle ?? null)}
    >
      {DROPS.map(([from, to]) => (
        <button
          key={`${from}${to}`}
          data-testid={`drop-${from}-${to}`}
          onClick={() => options.onPieceDrop?.({ sourceSquare: from, targetSquare: to })}
        />
      ))}
    </div>
  ),
}));

vi.mock('../services/soundService', () => ({
  playSound: vi.fn(),
  soundService: {
    playSound: vi.fn(),
    playMoveSound: vi.fn(),
    isSoundEnabled: vi.fn().mockReturnValue(true),
  },
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchPuzzles: vi.fn(),
    fetchWeaknesses: vi.fn(),
    fetchPuzzleContinuation: vi.fn(),
    evaluateMove: vi.fn(),
  };
});

const after = (fen: string, ...moves: string[]) => {
  const game = new Chess(fen);
  moves.forEach((m) => game.move(m));
  return game.fen();
};

const blackPuzzle: Puzzle = {
  puzzleId: 'blindfold-black',
  fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
  playerColor: 'BLACK',
  targetMove: 'e5',
  openingTitle: "King's Pawn Opening",
  acceptableMoves: [],
  movesPlayed: [],
  priority: 1,
  timesReached: 10,
  mistakeCount: 2,
  mistakeRate: 20,
  evalCp: 30,
};

const whitePuzzle: Puzzle = {
  ...blackPuzzle,
  puzzleId: 'blindfold-white',
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  playerColor: 'WHITE',
  targetMove: 'e4',
  openingTitle: 'Starting Position',
};

const SOLVED_FEN = after(blackPuzzle.fen, 'e5');
const WRONG_FEN = after(blackPuzzle.fen, 'h6');
const REPLY_FEN = after(SOLVED_FEN, 'Nf3');
const EMPTY_FEN = '8/8/8/8/8/8/8/8 w - - 0 1';

const continuationReply = (fen: string, move: string): api.ContinuationResponse => ({
  fen,
  requestedMode: 'ENGINE',
  effectiveProvider: 'ENGINE',
  candidates: [{ move, resultingFen: after(fen, move), providerType: 'ENGINE', evalCp: 20 }],
});

// The wrong move these tests play (...h6) is rejected; every other move is the engine's best.
const evaluation = (fen: string, move: string): api.MoveEvaluationResponse => {
  const wrong = move === 'h6';
  return {
    fen,
    move,
    bestMove: wrong ? 'e5' : move,
    bestEvalCp: 20,
    evalCp: wrong ? -120 : 20,
    evalLoss: wrong ? 1.4 : 0,
    maxEvalLoss: 0.5,
    threshold: 0.5,
    acceptable: !wrong,
  };
};


const loadPuzzles = async (puzzles: Puzzle[] = [blackPuzzle]) => {
  vi.mocked(api.fetchPuzzles).mockResolvedValue(puzzles);
  render(<Home />);
  await waitFor(() => expect(screen.getByText(puzzles[0].openingTitle)).toBeInTheDocument());
};

const solve = async () => {
  fireEvent.click(screen.getByTestId('drop-e7-e5'));
  await screen.findByText('Puzzle Solved! 🎉');
};

const board = () => screen.getByTestId('mock-chessboard');
const boardFen = () => screen.getByTestId('practice-board-area').getAttribute('data-board-fen');
const notationInput = () => screen.getByRole('textbox', { name: 'Move notation' });
const enterBlindfold = () => fireEvent.click(screen.getByRole('button', { name: /train blindfold/i }));
const revealBoard = () => fireEvent.click(screen.getByRole('button', { name: 'Reveal board' }));
const play = (san: string) => {
  fireEvent.change(notationInput(), { target: { value: san } });
  fireEvent.submit(notationInput().closest('form') as HTMLFormElement);
};
const solveAndEnter = async () => {
  await loadPuzzles();
  await solve();
  enterBlindfold();
  await waitFor(() => expect(boardFen()).toBe(REPLY_FEN));
};

describe('Blindfold continuation flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    continuationService.clear();
    moveEvaluationService.clear();
    localStorage.clear();
    window.history.replaceState(null, '', '#puzzles');
    localStorage.setItem('chessecho_username', 'testuser');
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (fen) => {
      if (fen === SOLVED_FEN || fen === WRONG_FEN) return continuationReply(fen, 'Nf3');
      if (fen === after(REPLY_FEN, 'Nc6')) return continuationReply(fen, 'Bb5');
      return null;
    });
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => evaluation(fen, move));
    vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);
  });

  it('is not offered on a fresh puzzle', async () => {
    await loadPuzzles();
    expect(screen.queryByRole('button', { name: /train blindfold/i })).toBeNull();
  });

  it('hides only the pieces: the board, the panel and its controls stay', async () => {
    await loadPuzzles();
    await solve();
    const before = { dark: board().dataset.dark, light: board().dataset.light, orientation: board().dataset.orientation };
    enterBlindfold();

    expect(board().dataset.position).toBe(EMPTY_FEN);
    expect({ dark: board().dataset.dark, light: board().dataset.light, orientation: board().dataset.orientation }).toEqual(before);
    expect(screen.getByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    expect(screen.getByText('Timed Training')).toBeInTheDocument();
    expect(screen.getByText('Blindfold continuation')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Your turn — enter SAN notation')).toBeInTheDocument());
  });

  it('puts the card moves on the board, so they are there when it is revealed', async () => {
    await solveAndEnter();
    play('Nc6');
    await waitFor(() => expect(boardFen()).toBe(after(REPLY_FEN, 'Nc6', 'Bb5')));
    expect(board().dataset.position).toBe(EMPTY_FEN);

    revealBoard();
    expect(board().dataset.position).toBe(after(REPLY_FEN, 'Nc6', 'Bb5'));
    expect(screen.queryByText('Blindfold continuation')).toBeNull();
    expect(screen.getByRole('button', { name: /train blindfold/i })).toBeInTheDocument();
  });

  it('undoes the card move and the reply with one Previous Move, with no reset of its own', async () => {
    await solveAndEnter();
    play('Nc6');
    await waitFor(() => expect(boardFen()).toBe(after(REPLY_FEN, 'Nc6', 'Bb5')));

    expect(screen.queryByRole('button', { name: /^reset$/i })).toBeNull();
    fireEvent.click(screen.getByTitle(/Previous Move/i));
    expect(boardFen()).toBe(REPLY_FEN);
    expect(screen.getByText('Your turn — enter SAN notation')).toBeInTheDocument();
  });

  it('continues from the wrong-move position', async () => {
    await loadPuzzles();
    fireEvent.click(screen.getByTestId('drop-h7-h6'));
    await screen.findByText('Not the Recommended Move');
    enterBlindfold();
    await waitFor(() => expect(boardFen()).toBe(after(WRONG_FEN, 'Nf3')));
  });

  it('says an illegal move is illegal', async () => {
    await solveAndEnter();
    play('Ke5');
    expect(screen.getByText('Illegal move. Check your visualization.')).toBeInTheDocument();
    expect(boardFen()).toBe(REPLY_FEN);
  });

  it('ignores moves made on the board while the pieces are hidden', async () => {
    await solveAndEnter();
    fireEvent.click(screen.getByTestId('drop-b8-c6'));
    expect(boardFen()).toBe(REPLY_FEN);
  });

  it('submits notation with Enter without advancing the puzzle', async () => {
    await loadPuzzles([blackPuzzle, whitePuzzle]);
    await solve();
    enterBlindfold();
    await waitFor(() => expect(boardFen()).toBe(REPLY_FEN));
    fireEvent.keyDown(notationInput(), { key: 'Enter' });
    expect(screen.getByText(blackPuzzle.openingTitle)).toBeInTheDocument();
  });

  it('answers ArrowLeft from the moment the explored move unlocks the board', async () => {
    let resolveEvaluation!: (value: api.MoveEvaluationResponse) => void;
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => evaluation(fen, move));
    await loadPuzzles();
    await solve();
    vi.mocked(api.evaluateMove).mockReturnValue(new Promise((resolve) => { resolveEvaluation = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: /continue exploration/i }));
    // Exploration opens vs ChessProbe; switch before its reply lands.
    fireEvent.click(screen.getByRole('button', { name: 'Play Both Sides' }));
    fireEvent.click(screen.getByTestId('drop-g1-f3'));
    await waitFor(() => expect(board().dataset.position).toBe(after(SOLVED_FEN, 'Nf3')));
    const entry = screen.getByRole('button', { name: /train blindfold/i }) as HTMLButtonElement;
    expect(entry).toBeDisabled();

    // Press as soon as the DOM shows the board unlocked, before React runs its passive effects.
    const pressed = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (entry.disabled) return;
        observer.disconnect();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
        resolve();
      });
      observer.observe(entry, { attributes: true });
    });
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const wasActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      resolveEvaluation(evaluation(SOLVED_FEN, 'Nf3'));
      await pressed;
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment;
    }

    await waitFor(() => expect(board().dataset.position).toBe(SOLVED_FEN));
  });

  it('leaves blindfold with the puzzle it was on', async () => {
    await loadPuzzles([blackPuzzle, whitePuzzle]);
    await solve();
    enterBlindfold();
    fireEvent.click(screen.getByTitle('Next Puzzle'));
    expect(screen.getByText(whitePuzzle.openingTitle)).toBeInTheDocument();
    expect(screen.queryByText('Blindfold continuation')).toBeNull();
  });
});
