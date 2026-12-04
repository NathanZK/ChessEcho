import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MoveBoard } from '../components/ChessBoardView';
import { applyMove } from '../utils/chessMove';

const BEFORE = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
const AFTER = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

describe('the board of a played move', () => {
  it('derives the position after the move and its squares from the position before it', () => {
    expect(applyMove(BEFORE, 'Bc4')).toEqual({ fen: AFTER, from: 'f1', to: 'c4' });
    expect(applyMove(BEFORE, 'Qh8')).toBeNull();
    expect(applyMove('not a position', 'e4')).toBeNull();
  });

  it.each([
    ['INACCURACY', '?!'],
    ['MISTAKE', '?'],
    ['BLUNDER', '??'],
  ] as const)('highlights both squares and marks a %s with %s on the destination', (band, glyph) => {
    const { container } = render(<MoveBoard fen={AFTER} orientation="white" move={{ from: 'f1', to: 'c4' }} band={band} />);
    expect(container.querySelectorAll('[data-highlight="played"]')).toHaveLength(2);
    expect(container.querySelector('[data-square="f1"][data-highlight="played"]')).not.toBeNull();
    const marks = container.querySelectorAll('[data-testid="move-annotation"]');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe(glyph);
    expect(marks[0].closest('[data-highlight="played"]')?.getAttribute('data-square')).toBe('c4');
  });

  it('marks nothing without a band and exposes the position shown', () => {
    const { container } = render(<MoveBoard fen={AFTER} orientation="black" move={{ from: 'f1', to: 'c4' }} band="NO_CONCERN" />);
    expect(container.querySelector('[data-testid="move-annotation"]')).toBeNull();
    expect(container.querySelector('[data-testid="analysis-board"]')?.getAttribute('data-board-fen')).toBe(AFTER);
  });
});
