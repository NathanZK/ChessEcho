'use client';

import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Chess } from 'chess.js';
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
  showPuzzleControls?: boolean;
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
  onNextPuzzle: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  hintSquare?: string;
  canHint?: boolean;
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
  showPuzzleControls = true,
  playerColor,
  boardOrientation,
  targetMove,
  acceptableMoves,
  movesPlayed,
  onMoveAttempt,
  onPreviousPuzzle,
  onNextPuzzle,
  onUndo,
  onRedo,
  hintSquare,
  canHint = true,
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
  const blindfoldModeRef = useRef(blindfoldMode);
  useLayoutEffect(() => {
    onMoveEvaluationPendingChangeRef.current = onMoveEvaluationPendingChange;
    blindfoldModeRef.current = blindfoldMode;
    onFenChangeRef.current = onFenChange;
    onChessProbeExplorationMoveRef.current = onChessProbeExplorationMove;
    onContinuationAppliedRef.current = onContinuationApplied;
    onAlternativeContinuationAppliedRef.current = onAlternativeContinuationApplied;
  });

  // Reset board state whenever initialFen or puzzle identity changes
  const [fenNotification, setFenNotification] = useState<{ fen: string }>({ fen: initialFen });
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

  // Apply hint square highlight if hint is triggered
  const [trackedHint, setTrackedHint] = useState<{ value: typeof hintSquare } | null>(null);
  if (!trackedHint || trackedHint.value !== hintSquare) {
    setTrackedHint({ value: hintSquare });
    if (hintSquare) {
      setCustomSquareStyles({
        [hintSquare]: {
          backgroundColor: 'rgba(245, 158, 11, 0.5)',
          borderRadius: '50%',
        },
      });
    } else {
      setMoveFromSquare(null);
      setCustomSquareStyles({});
    }
  }

  type BoardEffectuation =
    | { kind: 'applied'; fen: string; move?: string; source: 'pending' | 'alternative' }
    | { kind: 'failed'; error: unknown; source: 'pending' | 'alternative' };

  const [effectuation, setEffectuation] = useState<BoardEffectuation | null>(null);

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
          const initialCandidateGame = applyChessMoveOrUseFen(parentGame, candidate.move, candidate.resultingFen);

          let finalGame = initialCandidateGame;
          let finalFen = candidate.resultingFen;
          const replayedFens: string[] = [];
          const replayedGames: Chess[] = [];

          if (candidate.continuationSanMoves && candidate.continuationSanMoves.length > 0) {
            let currentGame = initialCandidateGame;
            let replayValid = true;

            for (const san of candidate.continuationSanMoves) {
              try {
                const nextPly = cloneChessGameWithHistory(currentGame);
                const moveResult = nextPly.move(san);
                if (!moveResult) {
                  replayValid = false;
                  break;
                }
                currentGame = nextPly;
                replayedFens.push(nextPly.fen());
                replayedGames.push(nextPly);
              } catch {
                replayValid = false;
                break;
              }
            }

            if (replayValid && replayedFens.length > 0) {
              finalGame = currentGame;
              finalFen = replayedFens[replayedFens.length - 1];
            } else {
              // Graceful fallback to resultingFen
              replayedFens.length = 0;
              replayedGames.length = 0;
            }
          }

          setGame(finalGame);

          setFenHistory((prev) => {
            const newHistory = prev.slice(0, parentIndex + 1);
            newHistory.push(candidate.resultingFen);
            if (replayedFens.length > 0) {
              newHistory.push(...replayedFens);
            }
            return newHistory;
          });

          setGameHistory((prev) => {
            const newHistory = prev.slice(0, parentIndex + 1);
            newHistory.push(initialCandidateGame);
            if (replayedGames.length > 0) {
              newHistory.push(...replayedGames);
            }
            return newHistory;
          });

          setHistoryIndex(parentIndex + 1 + replayedFens.length);

          setEffectuation({
            kind: 'applied',
            fen: finalFen,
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
    if (isMoveEvaluationPending) return false;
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

      // Active Exploration User Move Evaluation
      if (isExplorationActive) {
        if (explorationPlayMode === 'CHALLENGE') {
          return false;
        }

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
            let acceptable = res.acceptable;
            const evalLossPawns = res.evalLoss ?? 0;
            const evalCp = res.evalCp ?? null;
            let errorMessage: string | null = null;

            if (shouldUseStrictThreshold) {
              if (evalLossPawns <= STRICT_OPPONENT_EVAL_LOSS_THRESHOLD) {
                acceptable = true;
              } else {
                acceptable = false;
                if (res.acceptable) {
                  errorMessage = `Good response, but there's a stronger move. This move loses ${formatPawnLoss(evalLossPawns)} pawns. Keep looking.`;
                } else {
                  errorMessage = `That move is too inaccurate. It loses ${formatPawnLoss(evalLossPawns)} pawns compared with the best move.`;
                }
              }
            } else {
              if (!acceptable) {
                errorMessage = `That move is too inaccurate. It loses ${formatPawnLoss(evalLossPawns)} pawns compared with the best move.`;
              }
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
        } else {
          playSound('incorrect');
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

  const handleUndo = () => {
    if (isInputLocked) return;
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    if (historyIndex > 0) {
      const prevIndex = historyIndex - 1;
      const prevFen = fenHistory[prevIndex];
      currentBoardFenRef.current = prevFen;
      setGame(cloneChessGameWithHistory(gameHistory[prevIndex] ?? new Chess(prevFen)));
      setHistoryIndex(prevIndex);
      onFenChange?.(prevFen);
      onUndo?.();
    }
  };

  const handleRedo = () => {
    if (isInputLocked) return;
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    if (historyIndex < fenHistory.length - 1) {
      const nextIndex = historyIndex + 1;
      const nextFen = fenHistory[nextIndex];
      currentBoardFenRef.current = nextFen;
      setGame(cloneChessGameWithHistory(gameHistory[nextIndex] ?? new Chess(nextFen)));
      setHistoryIndex(nextIndex);
      onFenChange?.(nextFen);
      onRedo?.();
    }
  };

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
      if (blindfoldModeRef.current) return;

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

  const handleHint = () => {
    // Highlight square of piece that should make the best move
    try {
      const currentFen = fenHistory[historyIndex] ?? game.fen();
      const moveCandidate = (isExplorationActive && pendingContinuationCandidate?.move)
        ? pendingContinuationCandidate.move
        : targetMove;

      if (!moveCandidate) return;

      const tempGame = new Chess(isExplorationActive ? currentFen : initialFen);
      const moves = tempGame.moves({ verbose: true });
      const targetMoveVerbose = moves.find((m) => m.san === moveCandidate);
      if (targetMoveVerbose) {
        setCustomSquareStyles({
          [targetMoveVerbose.from]: {
            backgroundColor: 'rgba(245, 158, 11, 0.65)',
            boxShadow: 'inset 0 0 10px rgba(245, 158, 11, 0.8)',
          },
        });
      }
    } catch {
      // Fallback
    }
  };

  const orientation = boardOrientation ?? (playerColor === 'BLACK' ? 'black' : 'white');

  const handleSquareClick = ({ piece, square }: { piece?: unknown; square: string }) => {
    if (isMoveEvaluationPending) return;
    if (isInputLocked) return;
    if (explorationPlayMode === 'CHALLENGE') return;

    if (!moveFromSquare) {
      if (piece) {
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

  if (blindfoldMode) return null;

  return (
    <div className={BOARD_CONTAINER_CLASS}>
      <ChessBoardView
        fen={game.fen()}
        boardOrientation={orientation}
        allowDragging={explorationPlayMode !== 'CHALLENGE' && !isMoveEvaluationPending && !isInputLocked}
        customSquareStyles={customSquareStyles}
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
        onReset={handleReset}
        onHint={handleHint}
        onPreviousPuzzle={onPreviousPuzzle || (() => {})}
        onNextPuzzle={onNextPuzzle}
        canUndo={!isInputLocked && historyIndex > 0}
        canRedo={!isInputLocked && historyIndex < fenHistory.length - 1}
        canReset={!isInputLocked}
        canHint={canHint}
        showPuzzleControls={showPuzzleControls}
        onFlipBoard={onFlipBoard}
        soundEnabled={soundEnabled}
        onToggleSound={onToggleSound}
      />
    </div>
  );
};
