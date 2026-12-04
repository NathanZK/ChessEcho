'use client';

import React from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, Lightbulb, ArrowLeftRight, Volume2, VolumeX, Search } from 'lucide-react';

interface BoardControlsProps {
  onUndo: () => void;
  onRedo: () => void;
  /** Absent when the position has no reset of its own (blindfold). */
  onReset?: () => void;
  /** Absent where there is nothing to hint at (game analysis). */
  onHint?: () => void;
  onFindSimilar?: () => void;
  /** Prev / Next Puzzle appear only when there is a queue to step through. */
  onPreviousPuzzle?: () => void;
  onNextPuzzle?: () => void;
  /** Replaces both the name and the text of Next Puzzle. */
  nextLabel?: string;
  canUndo: boolean;
  canRedo: boolean;
  canReset?: boolean;
  canHint?: boolean;
  onFlipBoard?: () => void;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  flipLabel?: string;
}

function HintButton({ onHint, canHint }: { onHint: () => void; canHint: boolean }) {
  return (
    <button
      onClick={onHint}
      disabled={!canHint}
      title={canHint ? 'Show Move Hint' : 'Hint is available on your turn, before the puzzle is solved'}
      className="flex items-center space-x-1 px-2.5 h-9 bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-30 disabled:hover:bg-amber-500/20 text-amber-300 rounded-lg text-caption font-semibold transition border border-amber-500/30 cursor-pointer disabled:cursor-not-allowed"
    >
      <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
      <span>Hint</span>
    </button>
  );
}

/** The accessible name and the visible text of the forward button. */
const nextNames = (label?: string) => (label ? { name: label, text: label } : { name: 'Next Puzzle', text: 'Next' });

export const BoardControls: React.FC<BoardControlsProps> = ({
  onUndo,
  onRedo,
  onReset,
  onHint,
  onFindSimilar,
  onPreviousPuzzle,
  onNextPuzzle,
  nextLabel,
  canUndo,
  canRedo,
  canReset = true,
  canHint = true,
  onFlipBoard,
  soundEnabled = true,
  onToggleSound,
  flipLabel = 'Flip',
}) => {
  const next = nextNames(nextLabel);
  return (
    <div className="flex items-center justify-between gap-1.5 p-2.5 whitespace-nowrap bg-slate-900 rounded-xl border border-slate-800 shadow-md">
      {/* < and > Move Navigation with Keyboard Indicator */}
      <div className="flex items-center space-x-1.5">
        <button
          onClick={onUndo}
          disabled={!canUndo}
          title="Previous Move (Left Arrow ←)"
          className="flex items-center justify-center w-10 h-9 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-200 rounded-lg text-emphasis font-bold transition border border-slate-700/60"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <button
          onClick={onRedo}
          disabled={!canRedo}
          title="Next Move (Right Arrow →)"
          className="flex items-center justify-center w-10 h-9 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-200 rounded-lg text-emphasis font-bold transition border border-slate-700/60"
        >
          <ChevronRight className="w-5 h-5" />
        </button>

        {onReset && (
          <button
            onClick={onReset}
            disabled={!canReset}
            title="Reset Position"
            aria-label="Reset"
            className="flex items-center px-2.5 h-9 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 rounded-lg text-caption font-semibold transition border border-slate-700/60"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Action Controls: Sound Toggle, Flip, Hint, Prev Puzzle & Next Puzzle */}
      <div className="flex items-center space-x-1.5">
        {onToggleSound && (
          <button
            onClick={onToggleSound}
            title={soundEnabled ? 'Mute Sound' : 'Enable Sound'}
            aria-label={soundEnabled ? 'Mute Sound' : 'Enable Sound'}
            className="flex items-center space-x-1 px-2.5 h-9 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-caption font-bold transition border border-slate-700/60 cursor-pointer"
          >
            {soundEnabled ? (
              <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>
        )}

        {onFlipBoard && (
          <button
            onClick={onFlipBoard}
            title="Flip Board (X)"
            aria-label={flipLabel}
            className="flex items-center space-x-1 px-2.5 h-9 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-caption font-bold transition border border-slate-700/60 cursor-pointer"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
          </button>
        )}

        {onHint && <HintButton onHint={onHint} canHint={canHint} />}

        {onFindSimilar && (
          <button
            onClick={onFindSimilar}
            className="flex items-center space-x-1 px-2.5 h-9 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-caption font-bold transition border border-slate-700/60 cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Find similar positions</span>
          </button>
        )}

        {onPreviousPuzzle && (
          <button
            onClick={onPreviousPuzzle}
            title="Previous Puzzle"
            className="flex items-center space-x-1 px-2.5 h-9 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-caption font-bold transition border border-slate-700/60 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
        )}

        {onNextPuzzle && (
          <button
            onClick={onNextPuzzle}
            title={next.name}
            aria-label={next.name}
            className="flex items-center space-x-1 px-2.5 h-9 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-caption font-bold transition shadow-md shadow-emerald-900/40 cursor-pointer"
          >
            <span>{next.text}</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
