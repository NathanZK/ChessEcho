'use client';

import React, { FormEvent, useState } from 'react';
import type { BlindfoldGameState } from '@/utils/blindfoldGameState';

interface NotationExchangeUIProps {
  state: BlindfoldGameState;
  onPlayerMove: (notation: string) => void;
  onReveal: () => void;
  onHide?: () => void;
  onToggleVisibility?: () => void;
  onReset: () => void;
  onExit?: () => void;
}

function getTerminalMessage(state: BlindfoldGameState): string | null {
  if (!state.isTerminal) return null;
  if (state.winner === 'PLAYER') return 'Checkmate! You won.';
  if (state.winner === 'CHESSPROBE') return 'Checkmate! ChessProbe won.';
  if (state.terminalReason === 'STALEMATE') return 'Draw by stalemate.';
  if (state.terminalReason === 'DRAW') return 'Game drawn.';
  return 'Game complete.';
}

export const NotationExchangeUI: React.FC<NotationExchangeUIProps> = ({
  state,
  onPlayerMove,
  onReveal,
  onHide,
  onToggleVisibility,
  onReset,
  onExit,
}) => {
  const [value, setValue] = useState('');
  const isInputDisabled = state.currentTurn !== 'PLAYER' || state.isLoading || Boolean(state.isTerminal);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isInputDisabled) return;
    onPlayerMove(value);
    setValue('');
  };

  const handleToggleVisibility = () => {
    if (state.isVisible) {
      if (onHide) onHide();
      else if (onToggleVisibility) onToggleVisibility();
      else onReveal();
    } else {
      if (onReveal) onReveal();
      else if (onToggleVisibility) onToggleVisibility();
    }
  };

  const terminalMessage = getTerminalMessage(state);

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-xl">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <p className="text-caption font-bold uppercase tracking-wider text-emerald-400">Blindfold continuation</p>
          <p className="text-caption text-slate-400">
            {state.isTerminal
              ? 'Game finished'
              : state.currentTurn === 'PLAYER'
                ? 'Your turn — enter SAN notation'
                : 'ChessProbe is responding…'}
          </p>
        </div>
        <span className="rounded-full bg-slate-800 px-2 py-1 text-caption font-bold text-slate-300">
          {state.moveCount} moves
        </span>
      </div>
      <form onSubmit={submit} className="flex gap-2">
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={isInputDisabled}
          placeholder="e4, Nf3, O-O"
          aria-label="Move notation"
          className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-body text-white outline-none focus:border-emerald-500 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={isInputDisabled || !value.trim()}
          className="rounded-lg bg-emerald-600 px-3 py-2 text-caption font-bold text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          Send
        </button>
      </form>
      {state.notationError && <p className="mt-2 text-caption text-rose-400">{state.notationError}</p>}
      {state.lastChessEchoMove?.san && (
        <div
          data-testid="blindfold-computer-reply-text"
          className="mt-2 rounded-lg border border-slate-700 bg-slate-800/60 p-2 text-caption font-medium text-slate-200"
        >
          <span className="font-bold text-slate-400">ChessProbe played:</span>{' '}
          <span data-mono className="font-bold text-white">{state.lastChessEchoMove.san}</span>
        </div>
      )}
      {state.lastPlayerMove?.feedbackText && (
        <div
          data-testid="blindfold-feedback-text"
          className={`mt-2 rounded-lg p-2 text-caption font-medium ${
            state.lastPlayerMove.acceptable === false
              ? 'border border-amber-600/40 bg-amber-950/30 text-amber-300'
              : 'border border-emerald-600/40 bg-emerald-950/30 text-emerald-300'
          }`}
        >
          <span className="font-bold">{state.lastPlayerMove.san}:</span> {state.lastPlayerMove.feedbackText}
        </div>
      )}
      {terminalMessage && (
        <div
          data-testid="blindfold-terminal-banner"
          className="mt-3 rounded-lg border border-emerald-500/50 bg-emerald-950/40 p-3 text-caption font-semibold text-emerald-200"
        >
          {terminalMessage}
        </div>
      )}
      <div className="mt-3 max-h-32 overflow-y-auto rounded-lg bg-slate-950/70 p-2 text-caption text-slate-300">
        {state.moveHistory.length === 0 ? 'No moves entered yet.' : state.moveHistory.map((move, index) => (
          <span key={`${move.timestamp}-${index}`} className="mr-2">{move.san}</span>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={handleToggleVisibility}
          aria-label={state.isVisible ? 'Hide board' : 'Reveal board'}
          className="rounded-lg border border-amber-700/60 px-3 py-2 text-caption font-bold text-amber-300"
        >
          {state.isVisible ? 'Hide board' : 'Reveal board'}
        </button>
        <button type="button" onClick={onReset} className="rounded-lg border border-slate-700 px-3 py-2 text-caption font-bold text-slate-300">Reset</button>
        {onExit && <button type="button" onClick={onExit} className="ml-auto rounded-lg border border-slate-700 px-3 py-2 text-caption font-bold text-slate-400">Exit</button>}
      </div>
    </section>
  );
};
