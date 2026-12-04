import React from 'react';
import { Chessboard } from 'react-chessboard';
import {
  BOARD_CONTAINER_CLASS,
  BOARD_FRAME_CLASS,
  BOARD_DARK_SQUARE_STYLE,
  BOARD_LIGHT_SQUARE_STYLE,
} from './boardPresentation';
import type { EvaluationLossSeverity } from '../utils/severityNames';

// Coordinate labels follow the board's own width, capped at the library's 13px, so a small card board is not
// covered by large board lettering (#810).
const NOTATION_STYLE: React.CSSProperties = { fontSize: 'min(13px, 3.2cqw)' };

export type BoardOrientationInput = 'white' | 'black' | 'WHITE' | 'BLACK' | string | null | undefined;

export function normalizeBoardOrientation(orientation?: BoardOrientationInput): 'white' | 'black' {
  if (!orientation) return 'white';
  const lower = orientation.toLowerCase();
  return lower === 'black' ? 'black' : 'white';
}

export interface ChessBoardViewProps {
  fen: string;
  boardOrientation?: BoardOrientationInput;
  allowDragging?: boolean;
  containerClassName?: string;
  frameClassName?: string;
  customSquareStyles?: Record<string, React.CSSProperties>;
  animationDurationInMs?: number;
  onPieceDrop?: (args: { piece?: unknown; sourceSquare: string; targetSquare: string | null }) => boolean;
  onSquareClick?: (args: { piece?: unknown; square: string }) => void;
  options?: Record<string, unknown>;
}

export const ChessBoardView: React.FC<ChessBoardViewProps> = ({
  fen,
  boardOrientation = 'white',
  allowDragging = false,
  containerClassName,
  frameClassName,
  customSquareStyles,
  animationDurationInMs,
  onPieceDrop,
  onSquareClick,
  options: additionalOptions,
}) => {
  const normalizedOrientation = normalizeBoardOrientation(boardOrientation);

  const containerClasses = containerClassName ?? BOARD_CONTAINER_CLASS;
  const frameClasses = frameClassName ?? BOARD_FRAME_CLASS;

  return (
    <div className={containerClasses}>
      <div className={frameClasses} style={{ containerType: 'inline-size' }}>
        <Chessboard
          options={{
            position: fen,
            boardOrientation: normalizedOrientation,
            allowDragging,
            darkSquareStyle: BOARD_DARK_SQUARE_STYLE,
            lightSquareStyle: BOARD_LIGHT_SQUARE_STYLE,
            alphaNotationStyle: NOTATION_STYLE,
            numericNotationStyle: NOTATION_STYLE,
            ...(customSquareStyles ? { squareStyles: customSquareStyles } : {}),
            ...(animationDurationInMs !== undefined ? { animationDurationInMs } : {}),
            ...(onPieceDrop ? { onPieceDrop } : {}),
            ...(onSquareClick ? { onSquareClick } : {}),
            ...additionalOptions,
          }}
        />
      </div>
    </div>
  );
};

/** The band's colour and the mark written on the destination square; the other severities mark nothing. */
const MOVE_MARKS: Partial<Record<EvaluationLossSeverity, { glyph: string; color: string }>> = {
  INACCURACY: { glyph: '?!', color: '#eab308' },
  MISTAKE: { glyph: '?', color: '#f97316' },
  BLUNDER: { glyph: '??', color: '#ef4444' },
};
const PLAYED_SQUARE = 'rgba(250, 204, 21, 0.45)';
const ARROW_COLOR = '#2563eb';

export interface MoveBoardProps {
  fen: string;
  orientation: BoardOrientationInput;
  /** The move that led to `fen`: its two squares are highlighted. */
  move?: { from: string; to: string } | null;
  /** The move's loss band, marked with ?!, ? or ?? on the destination square. */
  band?: EvaluationLossSeverity | null;
  /** A move to draw as an arrow, such as the best one. */
  arrow?: { from: string; to: string } | null;
}

/** The read-only board of one played move. */
export function MoveBoard({ fen, orientation, move, band, arrow }: MoveBoardProps) {
  const mark = band ? MOVE_MARKS[band] : undefined;
  const squareRenderer = ({ square, children }: { square: string; children?: React.ReactNode }) => {
    const played = square === move?.from || square === move?.to;
    return (
      <div
        data-square={square}
        data-highlight={played ? 'played' : undefined}
        style={{ position: 'relative', width: '100%', height: '100%', backgroundColor: played ? PLAYED_SQUARE : undefined }}
      >
        {children}
        {mark && square === move?.to && (
          <span
            data-testid="move-annotation"
            className="absolute right-0 top-0 z-20 rounded-full px-1 text-caption font-extrabold leading-tight text-white shadow"
            style={{ backgroundColor: mark.color }}
          >
            {mark.glyph}
          </span>
        )}
      </div>
    );
  };
  return (
    <div data-testid="analysis-board" data-board-fen={fen}>
      <ChessBoardView
        fen={fen}
        boardOrientation={orientation}
        containerClassName="w-full"
        options={{
          squareRenderer,
          showAnimations: false,
          allowDrawingArrows: false,
          arrows: arrow ? [{ startSquare: arrow.from, endSquare: arrow.to, color: ARROW_COLOR }] : [],
        }}
      />
    </div>
  );
}
