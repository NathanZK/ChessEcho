'use client';

import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Chess, type Square } from 'chess.js';
import { ChessBoardView } from './ChessBoardView';
import { BoardControls } from './BoardControls';
import {
  BOARD_CONTAINER_CLASS,
} from './boardPresentation';
import { playSound } from '@/services/soundService';
import { moveEvaluationService } from '@/services/continuationService';
import { ContinuationCandidate, ExplorationPlayMode } from '@/services/api';
import {
  applyChessMoveOrUseFen,
  cloneChessGameWithHistory,
  createChessGameAtPosition,
} from '@/utils/chessGame';
import { STRICT_OPPONENT_EVAL_LOSS_THRESHOLD } from '@/utils/practiceConstants';
import { formatPawnLoss } from '@/utils/formatters';

const EMPTY_BOARD_FEN = '8/8/8/8/8/8/8/8 w - - 0 1';

export interface ChessBoardHistorySnapshot {
  fens: string[];
  index: number;
}

interface ChessBoardAreaProps {
  puzzleId?: string;
  initialDecisionEnabled?: boolean;
  isMoveEvaluationPending?: boolean;
  /**
   * Rejects board input while a solved single-decision puzzle is showing.
   * Ignored during Line Exploration, which is how a solved board is unlocked.
   */
  isLocked?: boolean;
  blindfoldMode?: boolean;
  initialFen: string;
  initialBoardHistory?: ChessBoardHistorySnapshot | null;
  onBoardHistoryChange?: (snapshot: ChessBoardHistorySnapshot) => void;
  initialMoveHistorySan?: string[];
  initialMoveHistoryStartFen?: string;
  playerColor: 'WHITE' | 'BLACK';
  boardOrientation?: 'white' | 'black';
  targetMove: string;
  acceptableMoves: Array<{ move: string; evalLoss: number }>;
  movesPlayed: Array<{ move: string; timesPlayed: number; averageLoss: number }>;
  onMoveAttempt: (
    moveSan: string,
    isCorrect: boolean,
    isHistoricalMistake: boolean,
    historicalInfo?: { timesPlayed: number; averageLoss: number },
    isInitialDecision?: boolean
  ) => void;
  onPreviousPuzzle?: () => void;
  onNextPuzzle?: () => void;
  nextLabel?: string;
  /** Previous / Next Move have stepped the board to `fen`. */
  onUndo?: (fen: string) => void;
  onRedo?: (fen: string) => void;
  /** The move Hint points at: `targetMove` when omitted, and Hint is off when null. */
  hintMove?: string | null;
  onHint?: () => void;
  onFindSimilar?: () => void;
  /** A position to move to from outside the board: a forced reply, or a move entered blindfold. */
  followFen?: string;
  /** The board has moved to `followFen`; until then it stays asked for, even while the board is off screen. */
  onFollowed?: () => void;
  /** One press of Previous / Next Move steps to the user's own turn, over the reply as well. */
  pairedSteps?: boolean;
  onFlipBoard?: () => void;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  onFenChange?: (fen: string) => void;
  pendingContinuationCandidate?: ContinuationCandidate | null;
  onContinuationApplied?: () => void;
  isExplorationActive?: boolean;
  onUnacceptableMove?: (message?: string | null) => void;
  onUserExplorationMove?: (
    moveSan: string,
    nextFen: string,
    feedback?: { isBest: boolean; loss: number; evalCp?: number | null; fromFen?: string; bestMove?: string }
  ) => void;
  onChessProbeExplorationMove?: (moveSan: string) => void;
  onReset?: () => void;
  alternativeContinuationToApply?: { parentFen: string; candidate: ContinuationCandidate } | null;
  onAlternativeContinuationApplied?: () => void;
  explorationPlayMode?: ExplorationPlayMode;
  isChallengeComplete?: boolean;
  onMoveEvaluationPendingChange?: (pending: boolean) => void;
  resetTrigger?: number;
}

export const ChessBoardArea: React.FC<ChessBoardAreaProps> = ({
  puzzleId,
  initialDecisionEnabled = true,
  isMoveEvaluationPending = false,
  isLocked = false,
  blindfoldMode = false,
  initialFen,
  initialBoardHistory,
  onBoardHistoryChange,
  initialMoveHistorySan = [],
  initialMoveHistoryStartFen,
  playerColor,
  boardOrientation,
  targetMove,
  acceptableMoves,
  movesPlayed,
  onMoveAttempt,
  onPreviousPuzzle,
  onNextPuzzle,
  nextLabel,
  onUndo,
  onRedo,
  hintMove,
  onHint,
  onFindSimilar,
  followFen,
  onFollowed,
  pairedSteps = false,
  onFlipBoard,
  soundEnabled,
  onToggleSound,
  onFenChange,
  pendingContinuationCandidate,
  onContinuationApplied,
  isExplorationActive = false,
  onUnacceptableMove,
  onUserExplorationMove,
  onChessProbeExplorationMove,
  onReset,
  alternativeContinuationToApply,
  onAlternativeContinuationApplied,
  explorationPlayMode = 'CHESSPROBE',
  onMoveEvaluationPendingChange,
  resetTrigger,
}) => {
  const createInitialHistory = (snapshot?: ChessBoardHistorySnapshot | null) => {
    if (
      snapshot &&
      snapshot.fens[0] === initialFen &&
      Number.isInteger(snapshot.index) &&
      snapshot.index >= 0 &&
      snapshot.index < snapshot.fens.length
    ) {
      const history = snapshot.fens.map((fen) => new Chess(fen));
      return { games: history, fens: snapshot.fens, index: snapshot.index };
    }
    const initialGame = createChessGameAtPosition(
      initialFen,
      initialMoveHistorySan,
      initialMoveHistoryStartFen,
    );
    return { games: [initialGame], fens: [initialFen], index: 0 };
  };
  const [initialHistory] = useState(() => createInitialHistory(initialBoardHistory));
  const [game, setGame] = useState<Chess>(() => initialHistory.games[initialHistory.index]);
  const [gameHistory, setGameHistory] = useState<Chess[]>(() => initialHistory.games);
  const currentBoardFenRef = useRef<string>(initialFen);
  const [fenHistory, setFenHistory] = useState<string[]>(() => initialHistory.fens);
  const [historyIndex, setHistoryIndex] = useState<number>(() => initialHistory.index);
  const [customSquareStyles, setCustomSquareStyles] = useState<Record<string, React.CSSProperties>>({});
  const [moveFromSquare, setMoveFromSquare] = useState<string | null>(null);
  const pendingEvaluationsRef = useRef(0);

  // Commit-phase mirror of the board position used by the stale-evaluation guard
  useEffect(() => {
    currentBoardFenRef.current = game.fen();
  }, [game]);

  // Latest-callback refs, declared before every consumer
  const onFenChangeRef = useRef(onFenChange);
  const onChessProbeExplorationMoveRef = useRef(onChessProbeExplorationMove);
  const onContinuationAppliedRef = useRef(onContinuationApplied);
  const onAlternativeContinuationAppliedRef = useRef(onAlternativeContinuationApplied);
  const onMoveEvaluationPendingChangeRef = useRef(onMoveEvaluationPendingChange);
  useLayoutEffect(() => {
    onMoveEvaluationPendingChangeRef.current = onMoveEvaluationPendingChange;
    onFenChangeRef.current = onFenChange;
    onChessProbeExplorationMoveRef.current = onChessProbeExplorationMove;
    onContinuationAppliedRef.current = onContinuationApplied;
    onAlternativeContinuationAppliedRef.current = onAlternativeContinuationApplied;
  });

  // A board that goes off screen drops the judgement it was waiting for, and says it is no longer waiting.
  useEffect(
    () => () => {
      currentBoardFenRef.current = '';
      if (pendingEvaluationsRef.current > 0) onMoveEvaluationPendingChangeRef.current?.(false);
    },
    []
  );

  // Reset board state whenever initialFen or puzzle identity changes
  const [fenNotification, setFenNotification] = useState<{ fen: string }>(() => ({ fen: initialHistory.fens[initialHistory.index] }));
  const initialPositionKey = `${puzzleId ?? ''}\u0000${initialFen}\u0000${initialMoveHistoryStartFen ?? ''}\u0000${initialMoveHistorySan.join('\u0000')}`;
  const [trackedInitialPositionKey, setTrackedInitialPositionKey] = useState(initialPositionKey);
  if (trackedInitialPositionKey !== initialPositionKey) {
    const initialGame = createChessGameAtPosition(
      initialFen,
      initialMoveHistorySan,
      initialMoveHistoryStartFen,
    );
    setTrackedInitialPositionKey(initialPositionKey);
    setGame(initialGame);
    setGameHistory([initialGame]);
    setFenHistory([initialFen]);
    setHistoryIndex(0);
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    setFenNotification({ fen: initialFen });
  }

  const [trackedResetTrigger, setTrackedResetTrigger] = useState(resetTrigger);
  if (resetTrigger !== undefined && trackedResetTrigger !== resetTrigger) {
    setTrackedResetTrigger(resetTrigger);
    const prevFen = fenHistory[0] ?? initialFen;
    setGame(cloneChessGameWithHistory(gameHistory[0] ?? new Chess(prevFen)));
    setFenHistory([prevFen]);
    setGameHistory((prev) => [prev[0] ?? new Chess(prevFen)]);
    setHistoryIndex(0);
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    setFenNotification({ fen: prevFen });
  }

  useEffect(() => {
    onBoardHistoryChange?.({ fens: fenHistory, index: historyIndex });
  }, [fenHistory, historyIndex, onBoardHistoryChange]);

  // Delivered in the same commit as the render that produced the position, so a
  // deferred notification can never overwrite a newer position with a stale one.
  useLayoutEffect(() => {
    onFenChangeRef.current?.(fenNotification.fen);
  }, [fenNotification]);

  // Starts unset, so a position asked for while the board was off screen is played when it mounts.
  const [trackedFollow, setTrackedFollow] = useState<string | undefined>(undefined);
  if (trackedFollow !== followFen) {
    setTrackedFollow(followFen);
    if (followFen && followFen !== fenHistory[historyIndex]) {
      const nextGame = new Chess(followFen);
      setGame(nextGame);
      setFenHistory([...fenHistory.slice(0, historyIndex + 1), followFen]);
      setGameHistory([...gameHistory.slice(0, historyIndex + 1), nextGame]);
      setHistoryIndex(historyIndex + 1);
      setMoveFromSquare(null);
      setCustomSquareStyles({});
      setFenNotification({ fen: followFen });
    }
  }

  type BoardEffectuation =
    | { kind: 'applied'; fen: string; move?: string; source: 'pending' | 'alternative' }
    | { kind: 'failed'; error: unknown; source: 'pending' | 'alternative' };

  const [effectuation, setEffectuation] = useState<BoardEffectuation | null>(null);

  const onFollowedRef = useRef(onFollowed);
  useEffect(() => {
    onFollowedRef.current = onFollowed;
  });
  useEffect(() => {
    if (followFen) onFollowedRef.current?.();
  }, [followFen]);

  // Apply continuation candidate move when pendingContinuationCandidate changes
  const [trackedPending, setTrackedPending] = useState<{ value: typeof pendingContinuationCandidate } | null>(null);
  if (!trackedPending || trackedPending.value !== pendingContinuationCandidate) {
    setTrackedPending({ value: pendingContinuationCandidate });
    if (isExplorationActive && pendingContinuationCandidate?.resultingFen) {
      const nextFen = pendingContinuationCandidate.resultingFen;
      try {
        const nextGame = applyChessMoveOrUseFen(game, pendingContinuationCandidate.move, nextFen);
        setGame(nextGame);

        setFenHistory((prev) => {
          const newHistory = prev.slice(0, historyIndex + 1);
          newHistory.push(nextFen);
          return newHistory;
        });
        setGameHistory((prev) => {
          const newHistory = prev.slice(0, historyIndex + 1);
          newHistory.push(nextGame);
          return newHistory;
        });
        setHistoryIndex((prev) => prev + 1);

        setEffectuation({
          kind: 'applied',
          fen: nextFen,
          move: pendingContinuationCandidate.move,
          source: 'pending',
        });
      } catch (e) {
        setEffectuation({ kind: 'failed', error: e, source: 'pending' });
      }
    }
  }

  // Apply alternative continuation candidate (replaces the current ChessEcho move)
  const [trackedAlternative, setTrackedAlternative] = useState<{ value: typeof alternativeContinuationToApply } | null>(null);
  if (!trackedAlternative || trackedAlternative.value !== alternativeContinuationToApply) {
    setTrackedAlternative({ value: alternativeContinuationToApply });
    if (isExplorationActive && alternativeContinuationToApply) {
      const { parentFen, candidate } = alternativeContinuationToApply;

      // Find parentFen strictly in fenHistory using exact match
      const parentIndex = fenHistory.findIndex(f => f === parentFen);
      if (parentIndex !== -1) {
        try {
          const parentGame = gameHistory[parentIndex] ?? game;
          const nextGame = applyChessMoveOrUseFen(parentGame, candidate.move, candidate.resultingFen);

          setGame(nextGame);
          setFenHistory((prev) => [...prev.slice(0, parentIndex + 1), candidate.resultingFen]);
          setGameHistory((prev) => [...prev.slice(0, parentIndex + 1), nextGame]);
          setHistoryIndex(parentIndex + 1);

          setEffectuation({
            kind: 'applied',
            fen: candidate.resultingFen,
            move: candidate.move,
            source: 'alternative',
          });
        } catch (e) {
          setEffectuation({ kind: 'failed', error: e, source: 'alternative' });
        }
      }
    }
  }

  // Replay the side effects of an applied (or failed) candidate after it is committed
  useEffect(() => {
    if (!effectuation) return;
    const isPending = effectuation.source === 'pending';
    const message = isPending
      ? 'Failed to apply continuation candidate resultingFen:'
      : 'Failed to apply alternative candidate:';
    try {
      if (effectuation.kind === 'failed') {
        console.error(message, effectuation.error);
        return;
      }

      playSound('move');
      onFenChangeRef.current?.(effectuation.fen);

      if (effectuation.move && onChessProbeExplorationMoveRef.current) {
        onChessProbeExplorationMoveRef.current(effectuation.move);
      }
    } catch (e) {
      console.error(message, e);
    } finally {
      if (isPending) {
        onContinuationAppliedRef.current?.();
      } else {
        onAlternativeContinuationAppliedRef.current?.();
      }
    }
  }, [effectuation]);



  const isInputLocked = isLocked && !isExplorationActive;

  const handlePieceDrop = (sourceSquare: string, targetSquare: string): boolean => {
    if (blindfoldMode || isMoveEvaluationPending) return false;
    if (isInputLocked) return false;
    if (historyIndex === 0 && !initialDecisionEnabled) return false;
    try {
      const gameCopy = cloneChessGameWithHistory(game);
      const move = gameCopy.move({
        from: sourceSquare,
        to: targetSquare,
        promotion: 'q',
      });

      if (!move) return false; // Illegal chess move

      const moveSan = move.san;

      const isInitialDecision = historyIndex === 0;

      // Active Exploration User Move Evaluation. Challenge Mode records the move only: nothing judges or answers it.
      if (isExplorationActive && explorationPlayMode !== 'CHALLENGE') {
        const currentFen = game.fen();
        const nextFen = gameCopy.fen();

        setMoveFromSquare(null);
        setCustomSquareStyles({});
        currentBoardFenRef.current = nextFen;
        setGame(gameCopy);

        pendingEvaluationsRef.current += 1;
        if (pendingEvaluationsRef.current === 1) onMoveEvaluationPendingChangeRef.current?.(true);

        moveEvaluationService.evaluateMove(currentFen, moveSan).then((res) => {
          // Stale evaluation guard: verify board has not moved or reset while request was in flight
          if (currentBoardFenRef.current !== nextFen) {
            return;
          }

          const isWhiteTurn = currentFen.split(' ')[1] === 'w';
          const isUserWhite = playerColor === 'WHITE';
          const isOpponentTurn = isWhiteTurn !== isUserWhite;
          const shouldUseStrictThreshold = isOpponentTurn && explorationPlayMode === 'BOTH_SIDES';

          if (res) {
            const evalLossPawns = res.evalLoss ?? 0;
            const evalCp = res.evalCp ?? null;
            // Every move of the user's own side is played and shows its loss (flowchart 2.3, "Move feedback"). Only
            // the opponent's side in Play Both Sides still has to find their strongest move.
            const acceptable = !shouldUseStrictThreshold || evalLossPawns <= STRICT_OPPONENT_EVAL_LOSS_THRESHOLD;
            let errorMessage: string | null = null;
            if (!acceptable) {
              errorMessage = res.acceptable
                ? `Good response, but there's a stronger move. This move loses ${formatPawnLoss(evalLossPawns)} pawns. Keep looking.`
                : `That move is too inaccurate. It loses ${formatPawnLoss(evalLossPawns)} pawns compared with the best move.`;
            }

            if (!acceptable) {
              playSound('incorrect');
              setGame(cloneChessGameWithHistory(gameHistory[historyIndex] ?? new Chess(currentFen)));
              onUnacceptableMove?.(errorMessage);
            } else {
              const isBest = moveSan === res.bestMove;
              if (isBest) {
                playSound('completion');
                onUserExplorationMove?.(moveSan, nextFen, { isBest: true, loss: 0, evalCp, fromFen: currentFen, bestMove: res.bestMove });
              } else {
                playSound('correct');
                onUserExplorationMove?.(moveSan, nextFen, { isBest: false, loss: evalLossPawns, evalCp, fromFen: currentFen, bestMove: res.bestMove });
              }
              onUnacceptableMove?.(null);
              const newHistory = fenHistory.slice(0, historyIndex + 1);
              newHistory.push(nextFen);
              setFenHistory(newHistory);
              setGameHistory((prev) => [...prev.slice(0, historyIndex + 1), gameCopy]);
              setHistoryIndex(newHistory.length - 1);
              onFenChange?.(nextFen);
            }
          } else {
            // Fallback if res is null
            playSound('incorrect');
            setGame(cloneChessGameWithHistory(gameHistory[historyIndex] ?? new Chess(currentFen)));
            onUnacceptableMove?.("Evaluation failed. Please try again.");
          }
        }).catch(() => {
          // Stale evaluation guard: verify board has not moved or reset
          if (currentBoardFenRef.current !== nextFen) {
            return;
          }
          // Fallback if network/evaluation fails: accept move
          playSound('move');
          onUnacceptableMove?.(null);
          const newHistory = fenHistory.slice(0, historyIndex + 1);
          newHistory.push(nextFen);
          setFenHistory(newHistory);
          setGameHistory((prev) => [...prev.slice(0, historyIndex + 1), gameCopy]);
          setHistoryIndex(newHistory.length - 1);
          onFenChange?.(nextFen);
          onUserExplorationMove?.(moveSan, nextFen, { isBest: false, loss: 0, evalCp: null, fromFen: currentFen });
        }).finally(() => {
          pendingEvaluationsRef.current -= 1;
          if (pendingEvaluationsRef.current === 0) onMoveEvaluationPendingChangeRef.current?.(false);
        });

        return true;
      }

      setMoveFromSquare(null);
      setCustomSquareStyles({});
      setGame(gameCopy);

      // Truncate future history if making a move after undo
      const newHistory = fenHistory.slice(0, historyIndex + 1);
      newHistory.push(gameCopy.fen());
      setFenHistory(newHistory);
      setGameHistory((prev) => [...prev.slice(0, historyIndex + 1), gameCopy]);
      setHistoryIndex(newHistory.length - 1);
      onFenChange?.(gameCopy.fen());
      if (isExplorationActive) {
        playSound('move');
        return true;
      }

      if (isInitialDecision) {
        // Check if move matches best move or acceptable moves
        const isBest = targetMove ? moveSan === targetMove : false;
        const isAcceptable = acceptableMoves.some((m) => m.move === moveSan);
        const isCorrect = isBest || isAcceptable;

        // Check if move matches a historical mistake played by the user
        const historicalMistake = movesPlayed.find((m) => m.move === moveSan);

        // Sound feedback for initial puzzle decision
        if (!targetMove) {
          playSound('move');
        } else if (isBest) {
          playSound('completion');
        } else if (isAcceptable) {
          playSound('correct');
        } else if (historicalMistake) {
          playSound('incorrect');
        } else {
          // The evaluation service judges this move; its verdict plays the sound.
          playSound('move');
        }

        onMoveAttempt(
          moveSan,
          isCorrect,
          !!historicalMistake,
          historicalMistake
            ? {
                timesPlayed: historicalMistake.timesPlayed,
                averageLoss: historicalMistake.averageLoss,
              }
            : undefined,
          true
        );
      } else {
        // Opponent move / line continuation: do not evaluate against initial targetMove
        playSound('move');
        onMoveAttempt(moveSan, false, false, undefined, false);
      }

      return true;
    } catch {
      return false;
    }
  };

  const isUserTurn = (fen: string) => (fen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE') === playerColor;

  /** The history entry one press of Previous (-1) or Next (+1) Move lands on. */
  const stepTarget = (delta: -1 | 1) => {
    let target = historyIndex + delta;
    while (pairedSteps && target > 0 && target < fenHistory.length - 1 && !isUserTurn(fenHistory[target])) {
      target += delta;
    }
    return target;
  };

  const step = (delta: -1 | 1) => {
    if (isInputLocked) return;
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    const index = stepTarget(delta);
    if (index < 0 || index >= fenHistory.length) return;
    const fen = fenHistory[index];
    currentBoardFenRef.current = fen;
    setGame(cloneChessGameWithHistory(gameHistory[index] ?? new Chess(fen)));
    setHistoryIndex(index);
    onFenChange?.(fen);
    (delta < 0 ? onUndo : onRedo)?.(fen);
  };

  const handleUndo = () => step(-1);
  const handleRedo = () => step(1);

  // Laptop arrow key navigation (ArrowLeft = <, ArrowRight = >)
  const handleUndoRef = useRef(handleUndo);
  const handleRedoRef = useRef(handleRedo);
  // A layout effect, so a key pressed as soon as a position is on screen acts on that position.
  useLayoutEffect(() => {
    handleUndoRef.current = handleUndo;
    handleRedoRef.current = handleRedo;
  });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't trigger if user is typing in an input field
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;

      if (e.key === 'ArrowLeft') {
        handleUndoRef.current();
      } else if (e.key === 'ArrowRight') {
        handleRedoRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleReset = () => {
    if (isInputLocked) return;
    const resetGame = createChessGameAtPosition(
      initialFen,
      initialMoveHistorySan,
      initialMoveHistoryStartFen,
    );
    currentBoardFenRef.current = initialFen;
    setGame(resetGame);
    setGameHistory([resetGame]);
    setFenHistory([initialFen]);
    setHistoryIndex(0);
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    onFenChange?.(initialFen);
    onReset?.();
  };

  const hintTarget = hintMove === undefined ? targetMove : hintMove;

  /** Highlights the piece that makes the hint move in the position on the board. */
  const handleHint = () => {
    if (!hintTarget) return;
    try {
      // `targetMove` belongs to the starting position; a `hintMove` belongs to the one on the board.
      const base = hintMove === undefined && !isExplorationActive ? initialFen : (fenHistory[historyIndex] ?? game.fen());
      const from = new Chess(base)
        .moves({ verbose: true })
        .find((candidate) => candidate.san === hintTarget)?.from;
      if (!from) return;
      setCustomSquareStyles({
        [from]: {
          backgroundColor: 'rgba(245, 158, 11, 0.65)',
          boxShadow: 'inset 0 0 10px rgba(245, 158, 11, 0.8)',
        },
      });
      onHint?.();
    } catch {
      // A position chess.js cannot read has no hint.
    }
  };

  const orientation = boardOrientation ?? (playerColor === 'BLACK' ? 'black' : 'white');

  const handleSquareClick = ({ piece, square }: { piece?: unknown; square: string }) => {
    if (blindfoldMode || isMoveEvaluationPending) return;
    if (isInputLocked) return;

    if (!moveFromSquare) {
      // The library reports the old pieces while a move is still animating; the position itself is current.
      if (piece ?? game.get(square as Square)) {
        setMoveFromSquare(square);
        setCustomSquareStyles({
          [square]: { backgroundColor: 'rgba(245, 158, 11, 0.4)' },
        });
      }
      return;
    }

    if (moveFromSquare === square) {
      setMoveFromSquare(null);
      setCustomSquareStyles({});
      return;
    }

    const success = handlePieceDrop(moveFromSquare, square);
    setMoveFromSquare(null);
    if (!success && piece) {
      setMoveFromSquare(square);
      setCustomSquareStyles({
        [square]: { backgroundColor: 'rgba(245, 158, 11, 0.4)' },
      });
    } else {
      setMoveFromSquare(null);
      setCustomSquareStyles({});
    }
  };

  return (
    <div className={BOARD_CONTAINER_CLASS}>
      <ChessBoardView
        fen={blindfoldMode ? EMPTY_BOARD_FEN : game.fen()}
        boardOrientation={orientation}
        allowDragging={!blindfoldMode && !isMoveEvaluationPending && !isInputLocked}
        customSquareStyles={blindfoldMode ? {} : customSquareStyles}
        animationDurationInMs={200}
        onSquareClick={handleSquareClick}
        onPieceDrop={({ sourceSquare, targetSquare }) => {
          setMoveFromSquare(null);
          if (!targetSquare) return false;
          return handlePieceDrop(sourceSquare, targetSquare);
        }}
        containerClassName="w-full"
      />

      {/* Board Navigation Controls */}
      <BoardControls
        onUndo={handleUndo}
        onRedo={handleRedo}
        onReset={blindfoldMode ? undefined : handleReset}
        onHint={handleHint}
        onFindSimilar={onFindSimilar}
        onPreviousPuzzle={onPreviousPuzzle}
        onNextPuzzle={onNextPuzzle}
        nextLabel={nextLabel}
        canUndo={!isInputLocked && historyIndex > 0}
        canRedo={!isInputLocked && historyIndex < fenHistory.length - 1}
        canReset={!isInputLocked}
        canHint={Boolean(hintTarget)}
        onFlipBoard={onFlipBoard}
        soundEnabled={soundEnabled}
        onToggleSound={onToggleSound}
      />
    </div>
  );
};
