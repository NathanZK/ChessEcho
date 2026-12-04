import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NotationExchangeUI } from '../components/NotationExchangeUI';
import { createBlinfoldGameState } from '../utils/blindfoldGameState';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

describe('NotationExchangeUI', () => {
  it('renders move quality feedback when available on lastPlayerMove', () => {
    const state = {
      ...createBlinfoldGameState(START_FEN, 'WHITE'),
      lastPlayerMove: {
        san: 'e4',
        evalLoss: 0,
        acceptable: true,
        feedbackText: 'Best move!',
      },
    };

    render(
      <NotationExchangeUI
        state={state}
        onPlayerMove={vi.fn()}
      />,
    );

    expect(screen.getByText('Best move!')).toBeInTheDocument();
    expect(screen.getByText(/e4:/)).toBeInTheDocument();
  });

  it('renders ChessProbe responding and checkmate terminal messages', () => {
    const respondingState = {
      ...createBlinfoldGameState(START_FEN, 'WHITE'),
      currentTurn: 'CHESSPROBE' as const,
    };

    const { rerender } = render(
      <NotationExchangeUI
        state={respondingState}
        onPlayerMove={vi.fn()}
      />,
    );

    expect(screen.getByText('ChessProbe is responding…')).toBeInTheDocument();

    const wonState = {
      ...createBlinfoldGameState(START_FEN, 'WHITE'),
      isTerminal: true,
      winner: 'CHESSPROBE' as const,
      terminalReason: 'CHECKMATE' as const,
    };

    rerender(
      <NotationExchangeUI
        state={wonState}
        onPlayerMove={vi.fn()}
      />,
    );

    expect(screen.getByText('Checkmate! ChessProbe won.')).toBeInTheDocument();
  });

  it('renders terminal banner and disables input when game is terminal', () => {
    const state = {
      ...createBlinfoldGameState(START_FEN, 'WHITE'),
      isTerminal: true,
      terminalReason: 'CHECKMATE' as const,
      winner: 'PLAYER' as const,
    };

    render(
      <NotationExchangeUI
        state={state}
        onPlayerMove={vi.fn()}
      />,
    );

    expect(screen.getByText('Checkmate! You won.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Move notation' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('renders draw announcement on stalemate', () => {
    const state = {
      ...createBlinfoldGameState(START_FEN, 'WHITE'),
      isTerminal: true,
      terminalReason: 'STALEMATE' as const,
      winner: 'DRAW' as const,
    };

    render(
      <NotationExchangeUI
        state={state}
        onPlayerMove={vi.fn()}
      />,
    );

    expect(screen.getByText('Draw by stalemate.')).toBeInTheDocument();
  });

  it('renders explicit ChessProbe computer reply text when state.lastChessEchoMove.san is present', () => {
    const state = {
      ...createBlinfoldGameState(START_FEN, 'WHITE'),
      lastChessEchoMove: {
        san: 'e5',
        fromFen: START_FEN,
        toFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      },
    };

    render(
      <NotationExchangeUI
        state={state}
        onPlayerMove={vi.fn()}
      />
    );

    const replyBanner = screen.getByTestId('blindfold-computer-reply-text');
    expect(replyBanner).toBeInTheDocument();
    expect(replyBanner).toHaveTextContent(/ChessProbe played:\s*e5/i);
  });
});
