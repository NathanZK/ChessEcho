'use client';

import React from 'react';
import { ChessBoardView } from './ChessBoardView';
import { evaluationLossLabel, type EvaluationLossSeverity } from '@/utils/severityNames';

/** The one band ramp (red, orange, yellow, green). Hex so computed colours stay readable as rgb(). */
export const BAND_BORDER: Partial<Record<EvaluationLossSeverity, string>> = {
  BLUNDER: 'border-[#ef4444]',
  MISTAKE: 'border-[#f97316]',
  INACCURACY: 'border-[#eab308]',
  NO_CONCERN: 'border-[#22c55e]',
};

export interface BoardCardProps {
  fen: string;
  orientation: 'WHITE' | 'BLACK';
  /** Colours the board's border and writes the band's name beside it. */
  band?: EvaluationLossSeverity | null;
  badge: React.ReactNode;
  headline?: React.ReactNode;
  children?: React.ReactNode;
  actions: React.ReactNode;
}

/** The one card with a board on it. Pages supply the badge, stats and actions; the card holds no page data. */
export function BoardCard({ fen, orientation, band, badge, headline, children, actions }: BoardCardProps) {
  const bandBorder = band ? BAND_BORDER[band] : undefined;
  return (
    <article data-testid="board-card" className="flex flex-col gap-3 rounded-2xl border border-outline-variant bg-surface-container-low p-4 shadow-md">
      <div className="flex items-center justify-between gap-2 text-caption">
        <span className="rounded-full border border-outline-variant bg-surface-container px-2.5 py-0.5 font-semibold text-on-surface">{badge}</span>
        {headline && <span className="font-semibold text-on-surface-variant">{headline}</span>}
      </div>
      <div className="mx-auto w-full max-w-[260px]">
        <div data-testid="board-card-board" data-band={band ?? undefined} className={`aspect-square w-full overflow-hidden rounded-lg border-4 ${bandBorder ?? 'border-outline-variant'}`}>
          <ChessBoardView fen={fen} boardOrientation={orientation} allowDragging={false} containerClassName="w-full h-full" frameClassName="w-full h-full" />
        </div>
        {bandBorder && <p className="pt-1 text-center text-caption text-on-surface-variant">{evaluationLossLabel(band)}</p>}
      </div>
      <div className="space-y-1 text-caption text-on-surface-variant">{children}</div>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3 text-caption">{actions}</div>
    </article>
  );
}

export const CARD_BUTTON = 'rounded-lg border border-outline-variant px-3 py-1.5 font-semibold text-on-surface-variant hover:text-on-surface transition cursor-pointer';
export const CARD_PRIMARY_BUTTON = 'rounded-lg bg-primary-container hover:bg-primary px-3 py-1.5 font-bold text-on-primary-container transition cursor-pointer';
