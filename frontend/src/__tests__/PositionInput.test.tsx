import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PositionInput, usePositionInput } from '../components/PositionInput';
import type { PositionExplorationStart } from '../components/ExplorePositionModal';

const ITALIAN = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';

function Harness({ onContinue }: { onContinue?: (position: PositionExplorationStart | null) => void }) {
  const input = usePositionInput();
  const go = (fen?: string) => {
    const position = input.submit(undefined, fen);
    onContinue?.(position);
  };
  return (
    <>
      <PositionInput input={input} onSideAdded={go} />
      <button type="button" onClick={() => go()}>Continue</button>
    </>
  );
}

const box = () => screen.getByLabelText<HTMLInputElement>('FEN Position');
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const square = (name: string) => {
  const element = document.querySelector<HTMLElement>(`[data-square="${name}"]`);
  if (!element) throw new Error(`no square ${name}`);
  return element;
};
const preview = () => screen.queryByTestId('position-preview');
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('PositionInput', () => {
  it('fills the box from a sample chip and shows its pieces on the preview', () => {
    render(<Harness />);
    expect(preview()).not.toBeInTheDocument();

    press('Italian Game');

    expect(box().value).toBe(ITALIAN);
    expect(square('c4')).toHaveAttribute('data-piece', 'wb');
    expect(square('d4')).not.toHaveAttribute('data-piece');
  });

  it('removes the preview and says why when the typed position is not one', () => {
    render(<Harness />);
    type(ITALIAN);
    type('not a fen');

    expect(preview()).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("That isn't a valid position.");
  });

  it('places, moves and removes pieces by clicking, rewriting the box', () => {
    render(<Harness />);
    type('4k3/8/8/8/8/8/8/4K3 w - - 0 1');

    press('White queen');
    fireEvent.click(square('d4'));
    expect(box().value).toBe('4k3/8/8/8/3Q4/8/8/4K3 w - - 0 1');

    press('White queen');
    fireEvent.click(square('d4'));
    fireEvent.click(square('a1'));
    expect(box().value).toBe('4k3/8/8/8/8/8/8/Q3K3 w - - 0 1');

    press('Remove piece');
    fireEvent.click(square('a1'));
    expect(box().value).toBe('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
  });

  it('keeps the editor and refuses a position whose king was removed', () => {
    render(<Harness />);
    type(ITALIAN);

    press('Remove piece');
    fireEvent.click(square('e1'));

    expect(preview()).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("That isn't a valid position.");
  });

  it('marks the side to move and adds a missing one before continuing', () => {
    const onContinue = vi.fn();
    render(<Harness onContinue={onContinue} />);
    type('4k3/8/8/8/8/8/8/4K3');
    expect(screen.getByRole('alert')).toHaveTextContent('Add which side moves.');
    expect(preview()).toBeInTheDocument();

    press('Black to move');

    expect(screen.getByRole('button', { name: 'Black to move' })).toHaveAttribute('aria-pressed', 'true');
    expect(onContinue).toHaveBeenCalledWith({ fen: '4k3/8/8/8/8/8/8/4K3 b - - 0 1', sanHistory: [] });
  });

  it('lists a pasted game at once with the last move chosen, and gives its history', () => {
    const onContinue = vi.fn();
    render(<Harness onContinue={onContinue} />);
    fireEvent.click(screen.getByRole('tab', { name: 'PGN' }));
    fireEvent.change(screen.getByLabelText('PGN'), { target: { value: '1. e4 e5 2. Nf3' } });

    expect(screen.getByLabelText<HTMLSelectElement>('Choose a position').value).toBe('3');
    expect(square('f3')).toHaveAttribute('data-piece', 'wn');

    fireEvent.change(screen.getByLabelText('Choose a position'), { target: { value: '1' } });
    press('Continue');

    expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ sanHistory: ['e4'] }));
  });

  it('says an empty box is not a position only once Continue is pressed', () => {
    render(<Harness />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    press('Continue');

    expect(screen.getByRole('alert')).toHaveTextContent("That isn't a valid position.");
  });
});
