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

/** The same ramp for a variation's band name. */
const BAND_TEXT: Partial<Record<EvaluationLossSeverity, string>> = {
  BLUNDER: 'text-[#ef4444]',
  MISTAKE: 'text-[#f97316]',
  INACCURACY: 'text-[#eab308]',
  NO_CONCERN: 'text-[#22c55e]',
};

/** A variation writes its band's name in the band's colour (J01); other cards in the muted text colour. */
const bandLabelClass = (band: EvaluationLossSeverity | null | undefined, variationId?: string) =>
  (variationId && band && BAND_TEXT[band]) || 'text-on-surface-variant';

export interface BoardCardProps {
  fen: string;
  orientation: 'WHITE' | 'BLACK';
  /** Colours the board's border and writes the band's name beside it. */
  band?: EvaluationLossSeverity | null;
  badge: React.ReactNode;
  /** A caption above the board. */
  boardLabel?: string;
  /** A pointer shortcut; the same action must also be a button in `actions`. */
  onBoardClick?: () => void;
  /** Makes this the small card of one variation: its band colours the whole card and is always named. */
  variationId?: string;
  headline?: React.ReactNode;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}

/** The one card with a board on it. Pages supply the badge, stats and actions; the card holds no page data. */
export function BoardCard({ fen, orientation, band, badge, headline, children, actions, boardLabel, onBoardClick, variationId }: BoardCardProps) {
  const bandBorder = band ? BAND_BORDER[band] : undefined;
  return (
    <article
      data-testid="board-card"
      data-variation-id={variationId}
      data-band={variationId ? band ?? 'UNEVALUATED' : undefined}
      className={`flex flex-col gap-3 rounded-2xl bg-surface-container-low p-4 shadow-md ${variationId ? `border-2 ${bandBorder ?? 'border-outline-variant'}` : 'border border-outline-variant'}`}
    >
      <div className="flex items-center justify-between gap-2 text-caption">
        <span className="rounded-full border border-outline-variant bg-surface-container px-2.5 py-0.5 font-semibold text-on-surface">{badge}</span>
        {headline && <span className="font-semibold text-on-surface-variant">{headline}</span>}
      </div>
      <div className="mx-auto w-full max-w-[260px]">
        {boardLabel && <p className="pb-1 text-center text-caption text-on-surface-variant">{boardLabel}</p>}
        <div data-testid="board-card-board" data-band={band ?? undefined} onClick={onBoardClick} className={`${onBoardClick ? 'cursor-pointer ' : ''}aspect-square w-full overflow-hidden rounded-lg border-4 ${bandBorder ?? 'border-outline-variant'}`}>
          <ChessBoardView fen={fen} boardOrientation={orientation} allowDragging={false} containerClassName="w-full h-full" frameClassName="w-full h-full" />
        </div>
        {(bandBorder || variationId) && (
          <p className={`pt-1 text-center text-caption ${bandLabelClass(band, variationId)}`}>{evaluationLossLabel(band)}</p>
        )}
      </div>
      <div className="space-y-1 text-caption text-on-surface-variant">{children}</div>
      {actions && <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3 text-caption">{actions}</div>}
    </article>
  );
}

export const CARD_BUTTON = 'rounded-lg border border-outline-variant px-3 py-1.5 font-semibold text-on-surface-variant hover:text-on-surface transition cursor-pointer';
export const CARD_PRIMARY_BUTTON = 'rounded-lg bg-primary-container hover:bg-primary px-3 py-1.5 font-bold text-on-primary-container transition cursor-pointer';
