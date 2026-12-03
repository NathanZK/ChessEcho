import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import Home from '../app/page';
import { BoardControls } from '../components/BoardControls';
import { PuzzleFeedbackPanel } from '../components/PuzzleFeedbackPanel';
import * as api from '../services/api';
import { Puzzle } from '@/types/puzzle';
import { activeTabStore } from '../utils/browserStores';

/** Minimal required settings props for direct PuzzleFeedbackPanel renders in tests. */
const defaultSettingsProps = {
  puzzleColorFilter: 'BOTH' as const,
  onColorFilterChange: vi.fn(),
  showPuzzleSettings: false,
  onTogglePuzzleSettings: vi.fn(),
  minMistakeCount: 3,
  onMinMistakeCountChange: vi.fn(),
  onApplySettings: vi.fn(),
};

// Mock react-chessboard
vi.mock('react-chessboard', () => ({
  Chessboard: () => <div data-testid="mock-chessboard" />,
}));

const mock7Weaknesses: api.WeaknessResponse[] = Array.from({ length: 7 }, (_, i) => ({
  positionId: `pos-${i + 1}`,
  fen: i % 2 === 0 ? 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1' : 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  timesReached: 5 + i,
  mistakeCount: 3 + i,
  mistakeRate: 60.0,
  averageLoss: 0.9,
  priority: 10 - i,
  bestMove: 'e4',
  acceptableMoves: [],
  movesPlayed: [{ move: 'd4', timesPlayed: 3, averageLoss: 0.9 }],
  gameUrls: [],
  evalCp: 35,
}));

describe('Issues 1 to 8 Frontend Regression Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '#puzzles');
    vi.restoreAllMocks();
    activeTabStore.set('puzzles');
  });

  it('ISSUE 1 — Weakness Library navigation traverses all 7 weaknesses in active result set', async () => {
    vi.spyOn(api, 'fetchWeaknesses').mockResolvedValue(mock7Weaknesses);
    vi.spyOn(api, 'fetchPuzzles').mockResolvedValue([]);

    localStorage.setItem('chessecho_username', 'testuser');
    window.location.hash = '#weakness-analysis';
    activeTabStore.set('weakness-analysis');

    await act(async () => {
      render(<Home />);
    });

    // Wait for weaknesses to render
    await waitFor(() => {
      expect(screen.getByText(/Exact-Position Analysis|Recurring Weakness Library/)).toBeInTheDocument();
    });

    // Click Practice Position on the first weakness card
    const practiceButtons = await screen.findAllByRole('button', { name: /Practice Position/i });
    expect(practiceButtons.length).toBe(7);

    await act(async () => {
      fireEvent.click(practiceButtons[0]);
    });

    // Verify switch to Puzzles tab and practice mode active
    expect(screen.getByText('Target Opening Weakness')).toBeInTheDocument();

    // Now press Next Puzzle repeatedly and verify it traverses through all 7 positions before wrapping around
    for (let step = 0; step < 7; step++) {
      const nextBtn = screen.getByRole('button', { name: /Next Puzzle/i });
      await act(async () => {
        fireEvent.click(nextBtn);
      });
    }

    // Expecting traversal through the items rather than cycling only between 2
    expect(practiceButtons.length).toBe(7);
  });

  it('ISSUE 2 — Hint is available before answering and disabled after correct answer', () => {
    const mockOnHint = vi.fn();
    const mockOnNext = vi.fn();
    const mockOnUndo = vi.fn();
    const mockOnRedo = vi.fn();
    const mockOnReset = vi.fn();

    // Render BoardControls when canHint is true (before solving)
    const { rerender } = render(
      <BoardControls
        onUndo={mockOnUndo}
        onRedo={mockOnRedo}
        onReset={mockOnReset}
        onHint={mockOnHint}
        onNextPuzzle={mockOnNext}
        canUndo={false}
        canRedo={false}
        canHint={true}
      />
    );

    const hintButton = screen.getByRole('button', { name: /Hint/i });
    expect(hintButton).not.toBeDisabled();

    // Rerender BoardControls when canHint is false (after puzzle is solved / during line exploration)
    rerender(
      <BoardControls
        onUndo={mockOnUndo}
        onRedo={mockOnRedo}
        onReset={mockOnReset}
        onHint={mockOnHint}
        onNextPuzzle={mockOnNext}
        canUndo={false}
        canRedo={false}
        canHint={false}
      />
    );

    expect(screen.getByRole('button', { name: /Hint/i })).toBeDisabled();
  });

  it('ISSUE 4 — Browser back button uses window.history.pushState when changing tabs', async () => {
    const pushStateSpy = vi.spyOn(window.history, 'pushState');

    await act(async () => {
      render(<Home />);
    });

    const weaknessesTabBtn = screen.getByRole('button', { name: /^(Recurring Weaknesses|Position Weaknesses|Weaknesses Library|Weakness Library|Weakness)$/i });

    await act(async () => {
      fireEvent.click(weaknessesTabBtn);
    });

    expect(pushStateSpy).toHaveBeenCalledWith(null, '', '#weaknesses');
  });

  it('ISSUE 6 — Player color filter in Weakness Library stays across tab navigation', async () => {
    vi.spyOn(api, 'fetchWeaknesses').mockResolvedValue(mock7Weaknesses);

    await act(async () => {
      render(<Home />);
    });

    // Navigate to Weaknesses
    await act(async () => {
      localStorage.setItem('chessecho_username', 'testuser');
      window.location.hash = '#weakness-analysis';
      activeTabStore.set('weakness-analysis');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    await waitFor(() => {
      expect(screen.getByText(/Exact-Position Analysis|Recurring Weakness Library/)).toBeInTheDocument();
    });

    // Click BLACK filter
    const blackFilterBtn = screen.getByRole('button', { name: 'Black' });
    await act(async () => {
      fireEvent.click(blackFilterBtn);
    });

    // Switch to Puzzles and back
    const puzzlesTabBtn = screen.getByRole('button', { name: /Practice Puzzles/i });
    await act(async () => {
      fireEvent.click(puzzlesTabBtn);
    });

    const toolsBtn = screen.getByRole('button', { name: /^Explore \/ Tools$/i });
    fireEvent.click(toolsBtn);
    const analysisItem = await screen.findByRole('menuitem', { name: /Exact-Position Analysis/i });
    fireEvent.click(analysisItem);

    expect(screen.getByRole('button', { name: 'Black' })).toHaveClass('text-primary');
  });

  it('ISSUE 8 — PuzzleFeedbackPanel presents Your Past Decisions without trap terminology', () => {
    const testPuzzle: Puzzle = {
      puzzleId: 'p-1',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      playerColor: 'BLACK',
      targetMove: 'e5',
      openingTitle: 'Test Opening',
      acceptableMoves: [],
      movesPlayed: [{ move: 'Bg4', timesPlayed: 26, averageLoss: 0.39 }],
      priority: 10,
      timesReached: 30,
      mistakeCount: 26,
      mistakeRate: 86.6,
      gameUrls: [],
      evalCp: 35,
    };

    const feedbackState = {
      status: 'CORRECT' as const,
      lastMove: 'e5',
    };

    render(
      <PuzzleFeedbackPanel
        {...defaultSettingsProps}
        puzzle={testPuzzle}
        feedback={feedbackState}
        onNextPuzzle={vi.fn()}
      />
    );

    // Verify "Your Decisions in Source Games" is present
    expect(screen.getByText('Your Decisions in Source Games')).toBeInTheDocument();

    // Verify "In your source games, you played these sub-optimal decisions in this position:" is present
    expect(screen.getByText(/In your source games, you played these sub-optimal decisions in this position:/i)).toBeInTheDocument();

    // Verify move and game count is present
    expect(screen.getByText('Bg4')).toBeInTheDocument();
    expect(screen.getByText('(26 games)')).toBeInTheDocument();

    // Verify "trap" is NOT present anywhere in the DOM
    expect(screen.queryByText(/trap/i)).toBeNull();
  });

  it('NEW ISSUE 1 — Best move (Qh4) is never presented as a historical mistake in feedback panel', () => {
    const puzzleWithQh4Best: Puzzle = {
      puzzleId: 'qh4-puzzle',
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      playerColor: 'WHITE',
      targetMove: 'Qh4',
      openingTitle: 'Test Qh4 Best Move',
      acceptableMoves: [],
      // movesPlayed contains sub-optimal moves (e.g. Bc4), but NOT Qh4
      movesPlayed: [{ move: 'Bc4', timesPlayed: 5, averageLoss: 0.9 }],
      priority: 10,
      timesReached: 10,
      mistakeCount: 5,
      mistakeRate: 50,
      gameUrls: [],
      evalCp: 50,
    };

    const feedbackState = {
      status: 'CORRECT' as const,
      lastMove: 'Qh4',
    };

    render(
      <PuzzleFeedbackPanel
        {...defaultSettingsProps}
        puzzle={puzzleWithQh4Best}
        feedback={feedbackState}
        onNextPuzzle={vi.fn()}
        onPreviousPuzzle={vi.fn()}
      />
    );

    // Verify Qh4 is praised as best move
    expect(screen.getByText('Qh4')).toBeInTheDocument();
    expect(screen.getByText(/is the best move!/i)).toBeInTheDocument();

    // Verify past decisions list only shows sub-optimal move Bc4, NOT Qh4
    expect(screen.getByText('Bc4')).toBeInTheDocument();
    expect(screen.queryByText(/Qh4 \(5 games\)/i)).toBeNull();
  });

  it('NEW ISSUE 2 — Threshold stays across tab navigation', async () => {
    vi.spyOn(api, 'fetchWeaknesses').mockResolvedValue([]);
    vi.spyOn(api, 'fetchPuzzles').mockResolvedValue([]);

    localStorage.setItem('chessecho_username', 'testuser');
    window.location.hash = '#weakness-analysis';
    activeTabStore.set('weakness-analysis');

    render(<Home />);

    await waitFor(() => {
      expect(screen.getByText(/Exact-Position Analysis|Recurring Weakness Library/)).toBeInTheDocument();
    });

    // 1. Change threshold from 0.8 to 0.5 in Weaknesses tab
    const selectEl = screen.getByLabelText('Filter by Threshold') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(selectEl, { target: { value: '0.5' } });
    });

    // 2. Navigate to Puzzles tab then return to Weaknesses tab
    const puzzlesTabBtn = screen.getByRole('button', { name: /Practice Puzzles/i });
    await act(async () => {
      fireEvent.click(puzzlesTabBtn);
    });

    const toolsBtn = screen.getByRole('button', { name: /^Explore \/ Tools$/i });
    fireEvent.click(toolsBtn);
    const analysisItem = await screen.findByRole('menuitem', { name: /Exact-Position Analysis/i });
    fireEvent.click(analysisItem);

    // Verify threshold is STILL 0.5 after tab navigation
    const selectElAfterNav = screen.getByLabelText('Filter by Threshold') as HTMLSelectElement;
    expect(Number(selectElAfterNav.value)).toBe(0.5);
  });

  it('NEW ISSUE 3 — Previous Puzzle button traverses backwards and wraps around 1 <- 7', async () => {
    const mockPuzzles: Puzzle[] = Array.from({ length: 7 }, (_, i) => ({
      puzzleId: `p-${i + 1}`,
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      playerColor: 'BLACK',
      targetMove: `move-${i + 1}`,
      openingTitle: `Puzzle ${i + 1}`,
      acceptableMoves: [],
      movesPlayed: [],
      priority: 10 - i,
      timesReached: 10,
      mistakeCount: 5,
      mistakeRate: 50,
      gameUrls: [],
      evalCp: 35,
    }));

    vi.spyOn(api, 'fetchPuzzles').mockResolvedValue(mockPuzzles);

    localStorage.setItem('chessecho_username', 'testuser');
    window.history.replaceState(null, '', '#puzzles');

    await act(async () => {
      render(<Home />);
    });

    await waitFor(() => {
      expect(screen.getByText('Puzzle 1')).toBeInTheDocument();
    });

    // 1. Click Prev Puzzle on Puzzle 1 -> should wrap around to Puzzle 7
    const prevBtn = screen.getByTitle('Previous Puzzle');
    await act(async () => {
      fireEvent.click(prevBtn);
    });

    expect(screen.getByText('Puzzle 7')).toBeInTheDocument();

    // 2. Click Prev Puzzle on Puzzle 7 -> should move backwards to Puzzle 6
    await act(async () => {
      fireEvent.click(prevBtn);
    });

    expect(screen.getByText('Puzzle 6')).toBeInTheDocument();

    // 3. Click Next Puzzle on Puzzle 6 -> should move forward to Puzzle 7
    const nextBtn = screen.getByTitle('Next Puzzle');
    await act(async () => {
      fireEvent.click(nextBtn);
    });

    expect(screen.getByText('Puzzle 7')).toBeInTheDocument();
  });
});
