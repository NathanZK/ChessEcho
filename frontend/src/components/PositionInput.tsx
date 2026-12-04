'use client';

import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChessBoardView } from './ChessBoardView';
import type { PositionExplorationStart } from './ExplorePositionModal';
import {
  POSITION_MESSAGES,
  SAMPLE_POSITIONS,
  editFen,
  parseFenInput,
  parsePgnMainLine,
  placementGrid,
  type BoardEdit,
  type PgnParseResult,
} from '@/utils/positionImport';

type InputTab = 'fen' | 'pgn';

/** The typed, pasted or edited position of one input, shared by Explore a position and Similar Positions. */
export function usePositionInput(initialFen = '') {
  const [tab, setTab] = useState<InputTab>('fen');
  const [fen, setFenText] = useState(initialFen);
  const [pgn, setPgnText] = useState('');
  const [game, setGame] = useState<PgnParseResult | null>(null);
  const [ply, setPly] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const setFen = (text: string) => {
    setFenText(text);
    setAttempted(false);
    setRefusal(null);
  };

  const setPgn = (text: string) => {
    setPgnText(text);
    const parsed = text.trim() ? parsePgnMainLine(text) : null;
    setGame(parsed);
    const last = parsed?.ok ? parsed.plies.length - 1 : 0;
    setPly(last);
    setFen(parsed?.ok ? parsed.plies[last].fen : '');
  };

  const selectPly = (next: number) => {
    setPly(next);
    if (game?.ok) setFen(game.plies[next].fen);
  };

  /** Adds a missing side and returns the completed FEN, or changes the side and returns null. */
  const chooseSide = (side: 'w' | 'b'): string | null => {
    const fields = fen.trim().split(/\s+/);
    if (fields.length === 1) {
      const completed = `${fields[0]} ${side} - - 0 1`;
      setFen(completed);
      return completed;
    }
    // The en passant square belongs to the side that was to move.
    if (fields[1] !== side) setFen([fields[0], side, fields[2] ?? '-', '-', ...fields.slice(4)].join(' '));
    return null;
  };

  const checked = fen.trim() ? parseFenInput(fen) : null;
  const gameError = tab === 'pgn' && game && !game.ok ? game.error : null;
  const emptyError = tab === 'pgn' ? POSITION_MESSAGES.unreadablePgn : POSITION_MESSAGES.invalid;
  const error =
    refusal ?? gameError ?? (checked && !checked.ok ? checked.error : null) ?? (attempted && !checked ? emptyError : null);

  /**
   * The position to use, or null with the reason shown. `refuse` is a page's own extra reason; `text` stands in for the
   * box when a side was only just added.
   */
  const submit = (refuse?: (fen: string) => string | null, text: string = fen): PositionExplorationStart | null => {
    setAttempted(true);
    const result = parseFenInput(text);
    if (gameError || !result.ok) return null;
    const reason = refuse?.(result.fen) ?? null;
    setRefusal(reason);
    if (reason) return null;
    const chosen = tab === 'pgn' && game?.ok ? game.plies[ply] : undefined;
    return chosen && game?.ok && chosen.fen === text
      ? { fen: result.fen, sanHistory: chosen.sanHistory, historyStartFen: game.startFen }
      : { fen: result.fen, sanHistory: [] };
  };

  return {
    tab,
    setTab,
    fen,
    setFen,
    pgn,
    setPgn,
    game,
    ply,
    selectPly,
    chooseSide,
    error,
    submit,
    edit: (change: BoardEdit) => setFen(editFen(fen, change)),
  };
}

export type PositionInputState = ReturnType<typeof usePositionInput>;

const BOX = 'w-full rounded-xl border border-outline-variant bg-surface-container-lowest p-3 text-body text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none';
const CHIP = 'rounded-lg border border-outline-variant bg-surface-container px-3 py-1.5 text-caption text-on-surface-variant hover:text-on-surface hover:border-primary/50 cursor-pointer';
const toggleClass = (pressed: boolean) =>
  `rounded-lg border px-3 py-1.5 text-caption font-semibold cursor-pointer ${
    pressed ? 'border-primary bg-primary/15 text-primary' : 'border-outline-variant bg-surface-container text-on-surface-variant hover:text-on-surface'
  }`;

const PIECE_NAMES = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];
const tray = (color: 'White' | 'Black', letters: string, glyphs: string) =>
  [...letters].map((piece, index) => ({ piece, glyph: [...glyphs][index], name: `${color} ${PIECE_NAMES[index]}` }));
// White and black alternate so each row of the tray holds one kind of piece.
const BLACK_TRAY = tray('Black', 'kqrbnp', '♚♛♜♝♞♟');
const TRAY = tray('White', 'KQRBNP', '♔♕♖♗♘♙').flatMap((white, index) => [white, BLACK_TRAY[index]]);

const pieceAt = (grid: string[][], square: string) => grid[8 - Number(square[1])][square.charCodeAt(0) - 97];

/** The preview board and its piece tray: click to place, move or remove, or drag (off the board to remove). */
function BoardEditor({ grid, placement, onEdit }: { grid: string[][]; placement: string; onEdit: (edit: BoardEdit) => void }) {
  const boardId = useId();
  const boardRef = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);

  // The board library marks its squares but not what stands on them.
  useLayoutEffect(() => {
    boardRef.current?.querySelectorAll<HTMLElement>('[data-square]').forEach((element) => {
      const piece = pieceAt(grid, element.dataset.square ?? 'a1');
      if (piece) element.setAttribute('data-piece', `${piece === piece.toUpperCase() ? 'w' : 'b'}${piece.toLowerCase()}`);
      else element.removeAttribute('data-piece');
    });
  });

  const handleSquare = ({ square }: { square: string }) => {
    if (tool === 'remove') return onEdit({ type: 'remove', square });
    if (tool) return onEdit({ type: 'place', square, piece: tool });
    if (!from) return setFrom(pieceAt(grid, square) ? square : null);
    onEdit({ type: 'move', from, to: square });
    setFrom(null);
  };

  const pickTool = (next: string) => {
    setTool(tool === next ? null : next);
    setFrom(null);
  };

  return (
    <div className="flex flex-wrap items-start gap-3">
      <div ref={boardRef} data-testid="position-preview" className="h-[280px] w-[280px] overflow-hidden rounded-lg border border-outline-variant">
        <ChessBoardView
          fen={placement}
          allowDragging
          containerClassName="w-full h-full"
          frameClassName="w-full h-full"
          customSquareStyles={from ? { [from]: { boxShadow: 'inset 0 0 0 3px #22c55e' } } : {}}
          onSquareClick={handleSquare}
          onPieceDrop={({ sourceSquare, targetSquare }) => {
            setFrom(null);
            onEdit(targetSquare ? { type: 'move', from: sourceSquare, to: targetSquare } : { type: 'remove', square: sourceSquare });
            return true;
          }}
          options={{ id: boardId, showAnimations: false }}
        />
      </div>
      <div role="group" aria-label="Piece tray" className="grid w-[120px] grid-cols-2 gap-1">
        {TRAY.map(({ piece, glyph, name }) => (
          <button key={piece} type="button" aria-label={name} aria-pressed={tool === piece} onClick={() => pickTool(piece)} className={`${toggleClass(tool === piece)} h-9 px-1`}>
            {/* The text variation selector keeps the black pawn from rendering as an emoji. */}
            <span className="text-page leading-none text-on-surface" aria-hidden="true">{`${glyph}\uFE0E`}</span>
          </button>
        ))}
        <button type="button" aria-pressed={tool === 'remove'} onClick={() => pickTool('remove')} className={`${toggleClass(tool === 'remove')} col-span-2`}>
          Remove piece
        </button>
      </div>
    </div>
  );
}

function GameTab({ input }: { input: PositionInputState }) {
  return (
    <div className="space-y-2">
      <label htmlFor="position-pgn" className="block text-body font-medium text-on-surface">PGN</label>
      <textarea data-mono id="position-pgn" value={input.pgn} onChange={(event) => input.setPgn(event.target.value)} placeholder="Paste one game's PGN" className={`${BOX} min-h-28 resize-y`} />
      {input.game?.ok && (
        <>
          <label htmlFor="position-pgn-ply" className="block text-body font-medium text-on-surface">Choose a position</label>
          <select id="position-pgn-ply" value={input.ply} onChange={(event) => input.selectPly(Number(event.target.value))} className={BOX}>
            {input.game.plies.map((ply) => (
              <option key={ply.ply} value={ply.ply}>{ply.label}</option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}

interface PositionInputProps {
  input: PositionInputState;
  /** A side was added to a FEN that had none: continue with the completed FEN. */
  onSideAdded: (fen: string) => void;
  /** A sample chip filled the box. */
  onSample?: (fen: string) => void;
  autoFocus?: boolean;
}

/** The one place a position is typed or pasted: sample chips, FEN or PGN, preview and editor, side to move, errors. */
export function PositionInput({ input, onSideAdded, onSample, autoFocus }: PositionInputProps) {
  const fields = input.fen.trim().split(/\s+/);
  const grid = placementGrid(fields[0]);

  return (
    // F144: the preview sits beside the box.
    <div className="flex items-start gap-6">
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Sample positions">
          {SAMPLE_POSITIONS.map((sample) => (
            <button
              key={sample.name}
              type="button"
              onClick={() => {
                input.setTab('fen');
                input.setFen(sample.fen);
                onSample?.(sample.fen);
              }}
              className={CHIP}
            >
              {sample.name}
            </button>
          ))}
        </div>

        <div aria-label="Position input type" className="flex gap-2" role="tablist">
          {(['fen', 'pgn'] as const).map((tab) => (
            <button key={tab} type="button" role="tab" aria-selected={input.tab === tab} onClick={() => input.setTab(tab)} className={toggleClass(input.tab === tab)}>
              {tab.toUpperCase()}
            </button>
          ))}
        </div>

        {input.tab === 'fen' ? (
          <div className="space-y-1">
            <label htmlFor="position-fen" className="block text-body font-medium text-on-surface">FEN Position</label>
            <input data-mono id="position-fen" type="text" autoFocus={autoFocus} value={input.fen} onChange={(event) => input.setFen(event.target.value)} placeholder="Paste a FEN position" className={BOX} />
          </div>
        ) : (
          <GameTab input={input} />
        )}

        {input.error && <p role="alert" className="text-body text-error">{input.error}</p>}

        <div className="flex gap-2">
          {(['w', 'b'] as const).map((side) => (
            <button
              key={side}
              type="button"
              disabled={!grid}
              aria-pressed={fields[1] === side}
              onClick={() => {
                const completed = input.chooseSide(side);
                if (completed) onSideAdded(completed);
              }}
              className={`${toggleClass(fields[1] === side)} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {side === 'w' ? 'White to move' : 'Black to move'}
            </button>
          ))}
        </div>
      </div>
      {grid && <BoardEditor grid={grid} placement={fields[0]} onEdit={input.edit} />}
    </div>
  );
}
