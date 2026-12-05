'use client';

import React, { useEffect, useRef } from 'react';
import { PositionInput, usePositionInput } from './PositionInput';
import { isDemo, reportDemoUnsupported } from '@/demo/demoMode';

export interface PositionExplorationStart {
  fen: string;
  sanHistory: string[];
  historyStartFen?: string;
  /** The stored row, when the position came from one. */
  positionId?: string;
}

interface ExplorePositionModalProps {
  onSubmit: (position: PositionExplorationStart) => void;
  onClose: () => void;
}

const FOCUSABLE = 'button:not([disabled]), input, textarea, select, [href], [tabindex]:not([tabindex="-1"])';

/** Tab and Shift+Tab wrap inside the dialog. */
function keepFocusInside(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab') return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const edge = event.shiftKey ? items[0] : items.at(-1);
  if (document.activeElement !== edge) return;
  event.preventDefault();
  (event.shiftKey ? items.at(-1) : items[0])?.focus();
}

export const ExplorePositionModal: React.FC<ExplorePositionModalProps> = ({ onSubmit, onClose }) => {
  const input = usePositionInput();
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const continueWith = (fen?: string) => {
    const position = input.submit(undefined, fen);
    if (!position) return;
    // The demo has no engine for a position of your own (#890).
    if (isDemo) reportDemoUnsupported();
    else onSubmit(position);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        aria-labelledby="explore-position-title"
        aria-modal="true"
        className="max-h-full w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl sm:p-7"
        role="dialog"
        onKeyDown={keepFocusInside}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 id="explore-position-title" className="text-section font-bold text-white">
              Explore a position
            </h2>
            <p className="mt-1 text-body text-slate-400">
              Provide a FEN or choose a position from a PGN game.
            </p>
          </div>
          <button
            aria-label="Close dialog"
            className="rounded-lg px-2 py-1 text-section leading-none text-slate-400 hover:bg-slate-800 hover:text-white"
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </div>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            continueWith();
          }}
        >
          <PositionInput input={input} onSideAdded={continueWith} autoFocus />
          <div className="flex justify-end">
            <button
              className="rounded-xl bg-emerald-700 px-5 py-2.5 text-body font-bold text-white transition hover:bg-emerald-800"
              type="submit"
            >
              Continue
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};
