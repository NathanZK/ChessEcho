'use client';

import React, { useEffect, useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { formatPlayedDate } from '@/utils/formatters';

export interface HistoricalGame {
  /** Chess.com link, or null when the stored id cannot be turned into one. */
  url: string | null;
  playedAt?: string | null;
  /** Where "Analyze" goes; omitted when the game cannot be opened in My Games. */
  analyzeHref?: string;
  analysed?: boolean;
}

interface HistoricalGamesModalProps {
  /** null closes the dialog. */
  games: HistoricalGame[] | null;
  status?: 'loading' | 'error';
  onRetry?: () => void;
  onClose: () => void;
}

const LINK = 'font-semibold text-slate-300 hover:text-emerald-400 hover:underline transition';

const GameItem: React.FC<{ game: HistoricalGame; idx: number }> = ({ game, idx }) => (
  <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-950 border border-slate-800 text-caption">
    <span className="text-slate-400">
      Game {idx + 1}
      {game.playedAt !== undefined && ` · ${formatPlayedDate(game.playedAt)}`}
    </span>
    <span className="flex gap-3">
      {game.url && (
        <a href={game.url} target="_blank" rel="noreferrer" className={LINK}>
          View game
        </a>
      )}
      {game.analyzeHref && (
        <a href={game.analyzeHref} className={LINK}>
          {game.analysed ? 'View analysis' : 'Analyze'}
        </a>
      )}
    </span>
  </div>
);

export const HistoricalGamesModal: React.FC<HistoricalGamesModalProps> = ({
  games,
  status,
  onRetry,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  const isOpen = games !== null && (games.length > 0 || status !== undefined);

  useEffect(() => {
    if (!isOpen) return;

    previousActiveElementRef.current = document.activeElement as HTMLElement | null;

    const focusTimer = setTimeout(() => {
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (focusable && focusable.length > 0) {
        focusable[0].focus();
      } else {
        dialogRef.current?.focus();
      }
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusableElements = dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusableElements.length === 0) return;

        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];

        if (event.shiftKey) {
          if (document.activeElement === firstElement) {
            lastElement.focus();
            event.preventDefault();
          }
        } else {
          if (document.activeElement === lastElement) {
            firstElement.focus();
            event.preventDefault();
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      if (previousActiveElementRef.current && typeof previousActiveElementRef.current.focus === 'function') {
        previousActiveElementRef.current.focus();
      }
    };
  }, [isOpen, onClose]);

  if (!isOpen || !games) return null;

  return (
    <div
      className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="historical-games-modal-title"
        className="bg-slate-900 border border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4 focus:outline-none"
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 id="historical-games-modal-title" className="text-emphasis font-bold text-white flex items-center gap-2">
            <ExternalLink className="w-4 h-4 text-emerald-400" />
            Source Games
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-caption text-slate-400">
          The following source games contain this recurring position:
        </p>

        <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
          {status === 'loading' && <p role="status" className="text-caption text-slate-400">Loading games…</p>}
          {status === 'error' && (
            <p role="alert" className="text-caption text-rose-300">
              We couldn&apos;t load these games.{' '}
              <button type="button" onClick={onRetry} className="font-semibold underline cursor-pointer">Retry</button>
            </p>
          )}
          {games.map((game, idx) => (
            <GameItem key={idx} game={game} idx={idx} />
          ))}
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white text-caption font-bold rounded-xl transition cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
