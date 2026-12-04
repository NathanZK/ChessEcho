'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { Chess } from 'chess.js';
import type { TabType } from '@/components/Header';
import { TAB_NAMES } from '@/utils/tabNames';
import type { PositionExplorationStart } from '@/components/ExplorePositionModal';
import { EvalBar } from '@/components/EvalBar';
import { ChessBoardArea, type ChessBoardHistorySnapshot } from '@/components/ChessBoardArea';
import { NotationExchangeUI } from '@/components/NotationExchangeUI';
import { ArrowLeft } from 'lucide-react';
import { useBlindfoldSession } from '@/hooks/useBlindfoldSession';
import { usePuzzleAttemptCount, type AnswerAttempt, type PuzzleAttemptContext } from '@/hooks/usePuzzleAttemptCount';
import { useDocumentHidden, usePracticeTimer, type TimerMode } from '@/hooks/usePracticeTimer';
import { forcedMoves, moversOwn, repliersOwn, useForcingLine } from '@/hooks/useForcingLine';
import { PuzzleFeedbackPanel } from '@/components/PuzzleFeedbackPanel';
import { Puzzle, type LongDecisionContext, type SimilarPositionContext, isWeaknessBacked } from '@/types/puzzle';
import {
  fetchClusterFreshness,
  fetchGames,
  fetchPuzzles,
  fetchPuzzleContinuation,
  evaluateMove,
  toWhitePerspective,
  type SessionState,
  type LongDecisionOccurrence,
} from '@/services/api';
import { soundService } from '@/services/soundService';
import { useLineExploration, type PuzzleFeedbackState } from '@/hooks/useLineExploration';
import { DEFAULT_QUEUE_FILTERS, PuzzleFilterBar, isFiltered, queryOf, sameFilters } from '@/components/PuzzleFilterBar';
import { nextWeakness, previousWeakness, queueLabel, requeue, resumeIndex, runAt, slotOf } from '@/utils/puzzleQueue';
import { PUZZLE_TAG_NAMES } from '@/utils/severityNames';
import { errorMessageOf } from '@/utils/errorMessage';

export const FEEDBACK_DISMISSAL_MIN_DURATION_MS = 1500;
/** Where the queue was left, to come back to it after a reload. */
const PUZZLE_ID_KEY = 'chessecho_puzzle_id';
const ACCOUNT_NEEDED = 'Select a connected Chess.com account before recording this attempt.';

export type PracticePuzzlesViewHandle = {
  explorePosition: (position: PositionExplorationStart, originatingTab?: TabType) => boolean;
  exploreLongDecision: (occurrenceOrFen: LongDecisionOccurrence | string) => boolean;
  exploreSimilarPositions: (position: PositionExplorationStart, metadata?: SimilarPositionContext) => boolean;
  /** `scoped` marks `fullList` as one weakness's queue: no wrap, Done at the end, and a miss comes back. */
  selectPracticeFromLibrary: (puzzle: Puzzle, fullList?: Puzzle[], originatingTab?: TabType, scoped?: boolean) => void;
  /** Ends a practice another page started, so the Practice Puzzles tab shows its queue. */
  showQueue: () => void;
  clearAccountUiState: () => void;
  invalidatePuzzleRequests: () => void;
};

export type PracticePuzzlesViewProps = {
  hidden?: boolean;
  actionsRef?: React.RefObject<PracticePuzzlesViewHandle | null>;
  sessionStatus: SessionState['status'];
  sessionUserId?: string;
  activeAccountId?: string;
  activeUsername?: string;
  sessionGatePromise: Promise<boolean>;
  sessionGateOpen: boolean;
  onNavigateTab: (tab: TabType) => void;
  onWeaknessCountChange?: (count: number) => void;
  /** Leaves practice for the page that opened it. */
  onReturnToTab?: (tab: TabType) => void;
  /** Opens Similar Positions for the position on the board, leaving out the game it came from. */
  onFindSimilar?: (fen: string, excludeGameId?: string) => void;
  /** A linked "Explore a position" to restore once, given only after the account has settled (F151). */
  restoredExploration?: { fen: string; from: TabType } | null;
};

/** One opened position. Its key is new every time the position is opened, which is what starts it over. */
type Opened = {
  key: string;
  puzzle: Puzzle;
  index: number;
  sanHistory?: string[];
  historyStartFen?: string;
};

/** Practice another page started. `opener` is the page it goes back to; `practiceKey` names its history entry. */
type OneOff = Opened & {
  practiceKey: string;
  opener: TabType | null;
  list: Puzzle[];
  scoped?: boolean;
  /** Restored from the link: history may hold nothing to go back to, so the way back opens the page. */
  restored?: boolean;
};

const turnOf = (fen: string) => (fen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE');

const fenAfter = (fen: string, san: string): string | null => {
  try {
    const game = new Chess(fen);
    game.move(san);
    return game.fen();
  } catch {
    return null;
  }
};

const isLegalFen = (fen: string) => {
  try {
    new Chess(fen);
    return true;
  } catch {
    return false;
  }
};

/** A position that has no statistics of its own: everything beyond the board is added by the caller. */
const singlePosition = (puzzleId: string, fen: string, extra: Partial<Puzzle>): Puzzle => ({
  puzzleId,
  fen,
  playerColor: turnOf(fen),
  targetMove: '',
  openingTitle: '',
  acceptableMoves: [],
  movesPlayed: [],
  priority: 0,
  timesReached: 0,
  mistakeCount: 0,
  mistakeRate: 0,
  ...extra,
});

const subscribeNever = () => () => {};

const WEAKNESS_BUTTON =
  'px-3 py-1.5 rounded-lg border border-outline-variant bg-surface-container hover:bg-surface-container-high text-caption text-on-surface cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
const MESSAGE_BUTTON =
  'px-5 py-2.5 bg-primary-container hover:bg-primary text-on-primary-container font-bold text-caption rounded-xl transition shadow-lg cursor-pointer';

/** What the page says when there is no puzzle to show, and the ways on from it. */
function QueueMessage({ title, detail, actions }: { title: string; detail?: string; actions: Array<[string, () => void]> }) {
  return (
    <div className="py-16 text-center space-y-4 max-w-lg mx-auto bg-surface-container-low p-8 rounded-xl border border-outline-variant shadow-xl">
      <div>
        <h3 className="text-section font-bold text-on-surface">{title}</h3>
        {detail && <p className="text-caption text-on-surface-variant mt-1">{detail}</p>}
      </div>
      <div className="flex justify-center gap-3">
        {actions.map(([label, onClick]) => (
          <button key={label} type="button" onClick={onClick} className={MESSAGE_BUTTON}>{label}</button>
        ))}
      </div>
    </div>
  );
}

type PracticeSessionProps = {
  opened: Opened;
  /** The user can see this position now: the clock runs and its keys work. */
  onScreen: boolean;
  /** Held back while the puzzle list reloads over it. */
  covered: boolean;
  /** Answers are refused until the account the position belongs to is loaded. */
  ready: boolean;
  backLabel: string | null;
  onBack: () => void;
  queueLabel: string | null;
  onPreviousPuzzle?: () => void;
  onNextPuzzle?: () => void;
  /** Prev / Next Weakness, in the Practice Puzzles queue only; an absent move is disabled. */
  weaknessNav?: { onPrevious?: () => void; onNext?: () => void };
  /** What Next Puzzle is called when it ends the queue. */
  nextLabel?: string;
  /** Shown under the practice panel. */
  sidebarExtra?: React.ReactNode;
  timerMode: TimerMode;
  timerAllowedMs: number;
  onTimerModeChange: (mode: TimerMode) => void;
  onTimerAllowedMsChange: (ms: number) => void;
  isBoardFlipped: boolean;
  onFlipBoard: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  /** Whether the signed-in user's answer to this position can be stored. */
  recordable: boolean;
  attempts: ReturnType<typeof usePuzzleAttemptCount>;
  onAnswer: (attempt: AnswerAttempt, move?: { san: string; correct: boolean }) => void;
  onFindSimilar?: (fen: string) => void;
};

function PracticeSession({
  opened,
  onScreen,
  covered,
  ready,
  backLabel,
  onBack,
  queueLabel,
  onPreviousPuzzle,
  onNextPuzzle,
  weaknessNav,
  nextLabel,
  sidebarExtra,
  timerMode,
  timerAllowedMs,
  onTimerModeChange,
  onTimerAllowedMsChange,
  isBoardFlipped,
  onFlipBoard,
  soundEnabled,
  onToggleSound,
  recordable,
  attempts,
  onAnswer,
  onFindSimilar,
}: PracticeSessionProps) {
  const [puzzle, setPuzzle] = useState<Puzzle>(opened.puzzle);
  const startEval = opened.puzzle.evalCp ?? 35;
  const [currentEvalCp, setCurrentEvalCp] = useState<number>(startEval);
  const [isEvalUnknown, setIsEvalUnknown] = useState<boolean>(opened.puzzle.evalCp === undefined);
  const [evalHistory, setEvalHistory] = useState<number[]>([startEval]);
  const [feedbackHistory, setFeedbackHistory] = useState<PuzzleFeedbackState[]>([{ status: 'IDLE' }]);
  const [historyIndex, setHistoryIndex] = useState<number>(0);
  const [feedback, setFeedback] = useState<PuzzleFeedbackState>({ status: 'IDLE' });
  const [currentBoardFen, setCurrentBoardFen] = useState<string>(opened.puzzle.fen);
  const [boardHistory, setBoardHistory] = useState<ChessBoardHistorySnapshot | null>(null);
  const [boardResetTrigger, setBoardResetTrigger] = useState<number>(0);
  const [boardKey, setBoardKey] = useState<number>(0);
  /** The position the user must answer from; it moves down a forcing line as they play it. */
  const [lineFen, setLineFen] = useState<string>(opened.puzzle.fen);
  /** A position the board is to move to: a forced reply, or a move entered blindfold. */
  const [followFen, setFollowFen] = useState<string | undefined>(undefined);
  const [isEvaluatingMove, setIsEvaluatingMove] = useState<boolean>(false);
  const [solved, setSolved] = useState<{
    feedback: PuzzleFeedbackState;
    solveMs: number | null;
    elapsedMs: number;
    expired: boolean;
  } | null>(null);
  const [accountNeeded, setAccountNeeded] = useState<boolean>(false);
  // These stick until the position is opened again, whatever the timer is changed to afterwards.
  const hintedRef = React.useRef(false);
  const timeUpRef = React.useRef(false);
  /** A not-solved attempt has been recorded for this opening, and spaced repetition has been told of it. */
  const missedRef = React.useRef(false);
  const failedEventRef = React.useRef(false);
  const lineMoveRef = React.useRef<string | null>(null);
  const requestIdRef = React.useRef<number>(0);

  const handleUpdateEval = React.useCallback((evalCp: number, isUnknown: boolean) => {
    setCurrentEvalCp(evalCp);
    setIsEvalUnknown(isUnknown);
  }, []);

  const requestBlindfoldMove = React.useCallback(async (fen: string) => {
    const response = await fetchPuzzleContinuation(fen, 'ENGINE');
    return response?.candidates[0]?.move ?? null;
  }, []);
  const blindfold = useBlindfoldSession(requestBlindfoldMove);
  const isBlindfoldActive = blindfold.state !== null;
  const [trackedBlindfoldFen, setTrackedBlindfoldFen] = useState<string | undefined>(undefined);
  if (trackedBlindfoldFen !== blindfold.state?.currentFen) {
    setTrackedBlindfoldFen(blindfold.state?.currentFen);
    if (blindfold.state) setFollowFen(blindfold.state.currentFen);
  }

  const restartLine = (fen: string) => {
    requestIdRef.current += 1;
    setIsEvaluatingMove(false);
    setLineFen(fen);
    setFollowFen(undefined);
  };

  /** Puts the board back on the starting position, whether or not it is on screen right now. */
  const resetBoard = () => {
    setBoardResetTrigger((trigger) => trigger + 1);
    setBoardHistory(null);
  };

  const handleExitExploration = () => {
    blindfold.exit();
    setCurrentBoardFen(puzzle.fen);
    // Remount the board at the entry position. Without this it keeps the solved move in its history and the next
    // attempt is treated as a line continuation, so it is never evaluated (issue #779).
    setBoardHistory(null);
    setBoardKey((key) => key + 1);
    restartLine(puzzle.fen);
    setFeedback(solved?.feedback ?? { status: 'IDLE' });
    setHistoryIndex(0);
  };

  const lineExploration = useLineExploration({
    activePuzzle: puzzle,
    currentBoardFen,
    currentEvalCp,
    isEvalUnknown,
    onUpdateEval: handleUpdateEval,
    onFeedbackChange: setFeedback,
    onExitExploration: handleExitExploration,
  });
  const isExploring = lineExploration.isExplorationActive;

  // This position's clock takes the chosen timer only while the position is on screen, so a choice made on another
  // position does not start a clock nobody is looking at.
  const [clock, setClock] = useState<{ mode: TimerMode; allowedMs: number } | null>(null);
  if (onScreen && (!clock || clock.mode !== timerMode || clock.allowedMs !== timerAllowedMs)) {
    setClock({ mode: timerMode, allowedMs: timerAllowedMs });
  }
  const allowedMs = clock?.allowedMs ?? timerAllowedMs;
  const chosenMode = clock ? clock.mode : timerMode;
  const timed = puzzle.typedIn ? null : chosenMode;
  const documentHidden = useDocumentHidden();
  const isEngineBusy =
    isEvaluatingMove ||
    lineExploration.continuation.loading ||
    lineExploration.isMoveEvaluationPending ||
    (blindfold.state !== null && (blindfold.state.currentTurn === 'CHESSPROBE' || blindfold.state.isLoading));

  const answer = (result: Omit<AnswerAttempt, 'mode' | 'allowedMs'>, move?: { san: string; correct: boolean }) => {
    setAccountNeeded(Boolean(timed) && !recordable);
    if (!result.solved) missedRef.current = true;
    onAnswer(
      { ...result, mode: timed ?? 'OFF', ...(timed === 'COUNTDOWN' ? { allowedMs } : {}) },
      move,
    );
  };

  const timer = usePracticeTimer({
    mode: clock && !solved ? timed : null,
    allowedMs,
    running: onScreen && !documentHidden && !isEngineBusy && !isExploring,
    onExpire: (elapsedMs) => {
      if (timeUpRef.current) return;
      timeUpRef.current = true;
      answer({ solved: false, outcome: 'EXPIRED', elapsedMs });
    },
  });

  /** How the answer being given now is stored. A miss stays a miss, and a solve after one adds no second Failed. */
  const gradeAnswer = (correct: boolean, move: string): { solveMs: number | null; elapsedMs?: number } => {
    const reading = timed ? timer.read() : null;
    // The allowance ran out before the clock's next tick: that miss is recorded first, as the tick would have.
    if (reading?.expired && !timeUpRef.current) {
      timeUpRef.current = true;
      answer({ solved: false, outcome: 'EXPIRED', elapsedMs: reading.elapsedMs });
    }
    const timeUp = timeUpRef.current || Boolean(reading?.expired);
    const counts = correct && !hintedRef.current && !timeUp && !missedRef.current;
    // Scheduling hears of every wrong move, of a solve, and of any other miss only once.
    const schedule = !correct || counts || !failedEventRef.current;
    const alreadyFailed = timeUp || (correct && missedRef.current);
    if (!counts) failedEventRef.current = true;
    answer(
      {
        solved: counts,
        outcome: alreadyFailed ? 'CANCELLED' : 'SUBMITTED',
        ...(reading ? { elapsedMs: reading.elapsedMs } : {}),
      },
      schedule ? { san: lineMoveRef.current ?? move, correct: counts } : undefined,
    );
    return { solveMs: counts && reading ? reading.elapsedMs : null, elapsedMs: reading?.elapsedMs };
  };

  const pushHistory = (nextEval: number, nextFeedback: PuzzleFeedbackState) => {
    setEvalHistory((prev) => [...prev.slice(0, historyIndex + 1), nextEval]);
    setFeedbackHistory((prev) => [...prev.slice(0, historyIndex + 1), nextFeedback]);
    setHistoryIndex(historyIndex + 1);
  };

  const solve = (move: string, nextEval: number, evalUnknown: boolean, evalLoss: number | undefined) => {
    const { solveMs, elapsedMs } = gradeAnswer(true, move);
    const nextFeedback: PuzzleFeedbackState = { status: 'CORRECT', lastMove: move, evalLoss, attemptElapsedMs: solveMs ?? undefined };
    setIsEvaluatingMove(false);
    setSolved({ feedback: nextFeedback, solveMs, elapsedMs: elapsedMs ?? 0, expired: timeUpRef.current });
    setFeedback(nextFeedback);
    setCurrentEvalCp(nextEval);
    setIsEvalUnknown(evalUnknown);
    pushHistory(nextEval, nextFeedback);
  };

  /** An acceptable move: while the line still forces the user to move, only the reply is played for them. */
  const advance = (from: string, move: string, nextEval: number, evalUnknown: boolean, evalLoss?: number) => {
    lineMoveRef.current ??= move;
    const requestId = ++requestIdRef.current;
    const afterMove = fenAfter(from, move);
    setIsEvaluatingMove(true);
    setFeedback({ status: 'EVALUATING', lastMove: move });
    setCurrentEvalCp(nextEval);
    setIsEvalUnknown(evalUnknown);
    void (async () => {
      const response = afterMove ? await fetchPuzzleContinuation(afterMove, 'ENGINE') : null;
      if (requestId !== requestIdRef.current) return;
      const reply = response?.candidates?.[0];
      const afterReply = reply && afterMove ? fenAfter(afterMove, reply.move) : null;
      if (!afterReply || repliersOwn(forcedMoves(reply).length) === 0) {
        solve(lineMoveRef.current ?? move, nextEval, evalUnknown, evalLoss);
        return;
      }
      setIsEvaluatingMove(false);
      setFollowFen(afterReply);
      setLineFen(afterReply);
      setFeedback({ status: 'IDLE' });
      pushHistory(nextEval, { status: 'IDLE' });
    })();
  };

  const miss = (nextFeedback: PuzzleFeedbackState) => {
    gradeAnswer(false, nextFeedback.lastMove ?? '');
    setFeedback(nextFeedback);
  };

  /** A move the position's stored data cannot judge: the evaluation service decides. */
  const judgeWithEngine = (from: string, move: string) => {
    const requestId = ++requestIdRef.current;
    const isFirst = from === puzzle.fen;
    const retry = () => judgeWithEngine(from, move);
    const fail = (errorMessage: string) => {
      setIsEvaluatingMove(false);
      setFeedback({ status: 'EVALUATION_ERROR', lastMove: move, errorMessage, onRetry: retry });
    };
    setIsEvaluatingMove(true);
    setFeedback({ status: 'EVALUATING', lastMove: move });
    void evaluateMove(from, move).then(
      (result) => {
        if (requestId !== requestIdRef.current) return;
        if (!result) {
          fail('Evaluation service returned an empty response.');
          return;
        }
        setIsEvaluatingMove(false);
        if (result.evalCp === null) {
          // Nothing to compare (a forced mate is on the board): the answer is not scored.
          if (isFirst) resetBoard();
          setFeedback({ status: 'UNSCORED', lastMove: move });
          return;
        }
        if (!result.acceptable) {
          if (isFirst) resetBoard();
          soundService.playSound('incorrect');
          miss({
            status: 'INCORRECT',
            lastMove: move,
            evalLoss: result.evalLoss,
            historicalInfo: { timesPlayed: 1, averageLoss: result.evalLoss },
          });
          return;
        }
        const isBest = move === result.bestMove;
        if (isFirst) {
          setPuzzle((prev) => ({
            ...prev,
            targetMove: result.bestMove,
            acceptableMoves: [
              ...prev.acceptableMoves.filter((m) => m.move !== move),
              ...(isBest ? [] : [{ move, evalLoss: result.evalLoss }]),
            ],
          }));
        }
        soundService.playSound(isBest ? 'completion' : 'correct');
        advance(from, move, result.evalCp ?? startEval, false, result.evalLoss);
      },
      (error: unknown) => {
        if (requestId !== requestIdRef.current) return;
        fail(error instanceof Error ? error.message : 'Evaluation service network error');
      },
    );
  };

  /** The stored evaluation after a move the position's own data knows about. */
  const storedEval = (move: string, lossPawns: number | undefined) => {
    if (move === puzzle.targetMove) return { evalCp: startEval, unknown: puzzle.evalCp === undefined };
    if (lossPawns === undefined) return { evalCp: currentEvalCp, unknown: true };
    const lossCp = Math.round(lossPawns * 100);
    return {
      evalCp: puzzle.playerColor === 'BLACK' ? startEval + lossCp : startEval - lossCp,
      unknown: puzzle.evalCp === undefined,
    };
  };

  const handleMoveAttempt = (
    moveSan: string,
    isCorrect: boolean,
    isHistoricalMistake: boolean,
    historicalInfo?: { timesPlayed: number; averageLoss: number },
    isInitialDecision: boolean = true
  ) => {
    // A move after a miss is free play: it is not another answer.
    if (!isInitialDecision && feedback.status !== 'IDLE') {
      pushHistory(currentEvalCp, feedback);
      return;
    }
    const from = isInitialDecision ? puzzle.fen : lineFen;
    if (isInitialDecision) lineMoveRef.current = null;
    if (from !== puzzle.fen || !puzzle.targetMove) {
      judgeWithEngine(from, moveSan);
      return;
    }
    const acceptable = puzzle.acceptableMoves.find((m) => m.move === moveSan);
    const lossPawns = acceptable?.evalLoss ?? (isHistoricalMistake ? historicalInfo?.averageLoss : undefined);
    const next = storedEval(moveSan, lossPawns);
    if (isCorrect) {
      advance(from, moveSan, next.evalCp, next.unknown);
      return;
    }
    const nextFeedback: PuzzleFeedbackState = isHistoricalMistake
      ? { status: 'HISTORICAL_MISTAKE', lastMove: moveSan, historicalInfo }
      : { status: 'INCORRECT', lastMove: moveSan };
    miss(nextFeedback);
    setCurrentEvalCp(next.evalCp);
    setIsEvalUnknown(next.unknown);
    pushHistory(next.evalCp, nextFeedback);
  };

  const showHistory = (index: number) => {
    setHistoryIndex(index);
    setCurrentEvalCp(evalHistory[index] ?? startEval);
    setFeedback(feedbackHistory[index] ?? { status: 'IDLE' });
    setIsEvalUnknown(index === 0 && puzzle.evalCp === undefined);
  };

  /** Previous and Next Move: the board has already stepped to `fen`. */
  const handleBoardStep = (fen: string, step: -1 | 1) => {
    if (step < 0) lineExploration.handleUndo();
    else lineExploration.handleRedo();
    // Blindfold moves are no answer: only the position it plays from follows the board.
    if (blindfold.state) {
      blindfold.start(fen, puzzle.playerColor);
      return;
    }
    restartLine(turnOf(fen) === puzzle.playerColor ? fen : puzzle.fen);
    if (isExploring) return;
    showHistory(Math.min(Math.max(0, historyIndex + step), evalHistory.length - 1));
  };

  const handleBoardReset = () => {
    // A solved position is not answered again: Reset while exploring goes back to it.
    if (solved) {
      lineExploration.handleExitExploration();
      return;
    }
    restartLine(puzzle.fen);
    lineMoveRef.current = null;
    lineExploration.resetExploration();
    showHistory(0);
  };

  // One retry path for every position: back to the decision position with nothing judged. The clock keeps running.
  const handleRetryPuzzle = () => {
    blindfold.exit();
    restartLine(puzzle.fen);
    lineMoveRef.current = null;
    resetBoard();
    setEvalHistory((prev) => prev.slice(0, 1));
    setFeedbackHistory((prev) => prev.slice(0, 1));
    showHistory(0);
    setFeedback({ status: 'IDLE' });
  };

  const isBoardUnsettled =
    isEvaluatingMove ||
    lineExploration.continuation.loading ||
    !!lineExploration.requestedContinuationFen ||
    !!lineExploration.pendingContinuationCandidate ||
    !!lineExploration.alternativeContinuationToApply ||
    lineExploration.isMoveEvaluationPending;

  const handleToggleBlindfold = () => {
    if (blindfold.state) blindfold.exit();
    else if (!isBoardUnsettled) blindfold.start(currentBoardFen, puzzle.playerColor);
  };

  const isUserTurn = turnOf(currentBoardFen) === puzzle.playerColor;
  const mode = lineExploration.explorationPlayMode;
  // vs ChessProbe asks the engine for the opponent's positions itself, through the reply.
  const countedFen = isExploring
    ? (mode === 'CHESSPROBE' && !isUserTurn ? null : currentBoardFen)
    : (solved ? null : lineFen);
  const line = useForcingLine(covered ? null : countedFen);

  let movesLeft: string | null = null;
  if (line?.length) {
    const expected = !isExploring && lineFen === puzzle.fen ? puzzle.targetMove : '';
    const length = forcedMoves(line.find((candidate) => candidate.move === expected) ?? line[0]).length;
    let count = mode === 'BOTH_SIDES' && isExploring ? length : moversOwn(length);
    if (!isExploring) count = Math.max(1, count);
    movesLeft = count === 0 ? '0 of 0 moves left' : `${count} ${count === 1 ? 'move' : 'moves'} left`;
  }

  let hintMove: string | undefined;
  if (!isBlindfoldActive && !isEvaluatingMove) {
    if (isExploring) {
      if (mode === 'BOTH_SIDES' || isUserTurn) hintMove = line?.[0]?.move;
    } else if (!solved && isUserTurn) {
      hintMove = (lineFen === puzzle.fen ? puzzle.targetMove : '') || line?.[0]?.move;
    }
  }

  const handleHint = () => {
    if (!isExploring && !solved) hintedRef.current = true;
  };

  const flipRef = React.useRef(onFlipBoard);
  React.useLayoutEffect(() => {
    flipRef.current = onFlipBoard;
  });
  React.useEffect(() => {
    if (!onScreen || isBlindfoldActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) return;
      if (e.key === 'x' || e.key === 'X') flipRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onScreen, isBlindfoldActive]);

  if (covered || !onScreen) return null;

  const counts = attempts.state.status === 'loaded' ? attempts.state : null;
  const unstored = attempts.pending.some((pending) => !pending.attemptStored);
  const timerError = accountNeeded
    ? ACCOUNT_NEEDED
    : (timed && unstored ? 'Failed to record timing for this attempt.' : null);
  const boardOrientation: 'white' | 'black' =
    (puzzle.playerColor === 'WHITE') !== isBoardFlipped ? 'white' : 'black';
  const isSingleStep = isExploring && !isBlindfoldActive && mode !== 'CHESSPROBE';

  return (
    <div className="flex flex-col w-full">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-outline-variant w-full mb-4">
        {/* The height of the Back button, so the board sits in one place whether there is one or not. */}
        <div className="flex flex-wrap items-center gap-2 min-h-8">
          {backLabel && (
            <button
              type="button"
              onClick={onBack}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline-variant bg-surface-container hover:bg-surface-container-high text-caption text-on-surface transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-primary" />
              <span>{`Back to ${backLabel}`}</span>
            </button>
          )}
          <div className="text-caption text-on-surface-variant flex items-center gap-1.5">
            <span>Training Workspace</span>
            <span>/</span>
            <span className="text-primary font-semibold">Weakness Drill</span>
          </div>
        </div>
        <div className="flex items-center gap-3 text-caption text-outline">
          {movesLeft && <span data-mono className="font-bold text-on-surface">{movesLeft}</span>}
          {weaknessNav && (
            <>
              <button type="button" className={WEAKNESS_BUTTON} disabled={!weaknessNav.onPrevious} onClick={weaknessNav.onPrevious}>Prev Weakness</button>
              <button type="button" className={WEAKNESS_BUTTON} disabled={!weaknessNav.onNext} onClick={weaknessNav.onNext}>Next Weakness</button>
            </>
          )}
          {queueLabel && (
            // Two caption lines are as tall as the Back button, so tags do not move the board.
            <div className="flex flex-col items-end leading-4">
              <span className="text-primary font-bold">{queueLabel}</span>
              {puzzle.tags && puzzle.tags.length > 0 && (
                <span className="flex gap-2 text-on-surface-variant">
                  {puzzle.tags.map((tag) => <span key={tag}>{PUZZLE_TAG_NAMES[tag]}</span>)}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 w-full items-start">
        {/* Left Eval Bar & Center Interactive Chessboard */}
        <div data-testid="practice-board-column" className="lg:col-span-8 2xl:col-span-9 flex flex-col items-center">
          <div className="flex items-start justify-center gap-3 w-full">
            <div className="hidden sm:flex flex-col items-center pt-1 shrink-0">
              <span className="text-caption font-bold text-on-surface-variant mb-1.5 uppercase tracking-wider">
                Eval
              </span>
              <EvalBar
                evalCp={isExploring ? currentEvalCp : toWhitePerspective(currentEvalCp, puzzle.playerColor)}
                isExploring={!isExploring && historyIndex > 1}
                isUnknown={isEvalUnknown}
              />
            </div>

            <div
              data-testid="practice-board-area"
              data-puzzle-id={puzzle.puzzleId}
              data-puzzle-source={puzzle.source}
              data-target-move={puzzle.targetMove}
              data-board-fen={currentBoardFen}
              data-feedback-status={feedback.status}
              className="w-full max-w-[680px] shrink-0 flex flex-col space-y-2.5"
            >
              <ChessBoardArea
                key={boardKey}
                puzzleId={opened.key}
                initialFen={puzzle.fen}
                initialBoardHistory={boardHistory}
                onBoardHistoryChange={setBoardHistory}
                initialMoveHistorySan={opened.sanHistory}
                initialMoveHistoryStartFen={opened.historyStartFen}
                playerColor={puzzle.playerColor}
                blindfoldMode={isBlindfoldActive}
                boardOrientation={boardOrientation}
                targetMove={puzzle.targetMove}
                acceptableMoves={puzzle.acceptableMoves}
                movesPlayed={puzzle.movesPlayed}
                onMoveAttempt={handleMoveAttempt}
                initialDecisionEnabled={!isEvaluatingMove && ready}
                isMoveEvaluationPending={
                  isEvaluatingMove || feedback.status === 'EVALUATION_ERROR'
                }
                isLocked={feedback.status === 'CORRECT' && !isExploring && !isBlindfoldActive}
                onPreviousPuzzle={onPreviousPuzzle}
                onNextPuzzle={onNextPuzzle}
                nextLabel={nextLabel}
                onUndo={(fen) => handleBoardStep(fen, -1)}
                onRedo={(fen) => handleBoardStep(fen, 1)}
                onReset={handleBoardReset}
                resetTrigger={boardResetTrigger}
                followFen={followFen}
                onFollowed={() => setFollowFen(undefined)}
                pairedSteps={!isSingleStep}
                hintMove={hintMove ?? null}
                onHint={handleHint}
                onFindSimilar={onFindSimilar && (() => onFindSimilar(currentBoardFen))}
                onFlipBoard={onFlipBoard}
                soundEnabled={soundEnabled}
                onToggleSound={onToggleSound}
                onFenChange={setCurrentBoardFen}
                pendingContinuationCandidate={lineExploration.pendingContinuationCandidate}
                onContinuationApplied={lineExploration.handleContinuationApplied}
                isExplorationActive={isExploring}
                onUnacceptableMove={lineExploration.handleUnacceptableMove}
                onUserExplorationMove={lineExploration.handleUserExplorationMove}
                onChessProbeExplorationMove={lineExploration.handleChessEchoExplorationMove}
                alternativeContinuationToApply={lineExploration.alternativeContinuationToApply}
                onAlternativeContinuationApplied={() =>
                  lineExploration.setAlternativeContinuationToApply(null)
                }
                explorationPlayMode={mode}
                onMoveEvaluationPendingChange={lineExploration.setIsMoveEvaluationPending}
              />

              {/* Keyboard Shortcuts Micro-Bar */}
              <div className="flex flex-wrap items-center justify-between text-caption text-on-surface-variant/70 border-t border-outline-variant/60 pt-2 px-1">
                <span>&larr; Prev Move &bull; &rarr; Next Move &bull; X Flip{onNextPuzzle && <> &bull; &crarr; {nextLabel ?? 'Next Puzzle'}</>}</span>
                <span className="hidden sm:inline text-primary/80">&bull; Interactive analysis mode active</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Feedback Panel */}
        <div data-testid="practice-sidebar-panel" className="lg:col-span-4 2xl:col-span-3 w-full space-y-4">
          {blindfold.state && (
            <NotationExchangeUI state={blindfold.state} onPlayerMove={blindfold.submitPlayerMove} />
          )}
          <PuzzleFeedbackPanel
            puzzle={puzzle}
            feedback={feedback}
            onPreviousPuzzle={onPreviousPuzzle}
            onNextPuzzle={onNextPuzzle}
            nextLabel={nextLabel}
            isExplorationActive={isExploring}
            explorationDecisionMove={lineExploration.explorationDecisionMove}
            onEnterExploration={lineExploration.handleEnterExploration}
            onExitExploration={lineExploration.handleExitExploration}
            onRetryPuzzle={handleRetryPuzzle}
            isBlindfoldActive={isBlindfoldActive}
            onToggleBlindfold={handleToggleBlindfold}
            isBlindfoldEntryDisabled={isBoardUnsettled}
            solveMs={solved?.solveMs ?? null}
            explorationPlayMode={mode}
            onExplorationPlayModeChange={lineExploration.handleExplorationPlayModeChange}
            sideToMove={lineExploration.sideToMove}
            continuationCandidate={lineExploration.continuation.selectedCandidate}
            isContinuationLoading={
              lineExploration.continuation.loading || !!lineExploration.requestedContinuationFen
            }
            onRetryContinuation={
              lineExploration.continuation.error && lineExploration.requestedContinuationFen
                ? () => void lineExploration.continuation.fetchContinuation(lineExploration.requestedContinuationFen ?? '')
                : undefined
            }
            unacceptableMoveMessage={lineExploration.unacceptableMoveMessage}
            explorationFeedback={lineExploration.explorationFeedback}
            lastContinuationCandidates={lineExploration.lastContinuationCandidates}
            onAlternativeSelected={lineExploration.handleAlternativeSelected}
            challengeCandidates={lineExploration.challengeCandidates}
            challengeSubmission={lineExploration.challengeSubmission}
            challengeInput={lineExploration.challengeInput}
            onChallengeInputChange={lineExploration.onChallengeInputChange}
            onChallengeSubmit={lineExploration.onChallengeSubmit}
            challengeFeedback={lineExploration.challengeFeedback}
            isChallengeLoading={lineExploration.isChallengeLoading}
            onChallengeCandidateSelect={lineExploration.onChallengeCandidateSelect}
            activeChallengeCandidate={lineExploration.activeChallengeCandidate}
            challengeBranches={lineExploration.challengeBranches}
            onFinishChallenge={lineExploration.handleExitExploration}
            calculationInput={lineExploration.calculationInput}
            onCalculationInputChange={lineExploration.onCalculationInputChange}
            onCalculationSubmit={lineExploration.onCalculationSubmit}
            calculationFeedback={lineExploration.calculationFeedback}
            isCalculationLoading={lineExploration.isCalculationLoading}
            onCalculationBack={lineExploration.onCalculationBack}
            onBackToCandidates={lineExploration.onBackToCandidates}
            timerMode={timed}
            hasTimer={!puzzle.typedIn}
            timerElapsedMs={solved ? solved.elapsedMs : timer.elapsedMs}
            timerAllowedMs={allowedMs}
            timerExpired={solved ? solved.expired : timer.expired}
            timerSubmissionError={timerError}
            attemptCountState={attempts.state}
            attemptRecording={attempts.recording}
            pendingAttempts={attempts.pending}
            onRetryAttempt={attempts.retry}
            onReloadAttemptCount={attempts.reload}
            /* The best and the count appear once this solve is part of them, never as they stood before it. */
            bestSolvedMs={
              solved && !puzzle.typedIn && !attempts.recording && !unstored && counts && counts.solvedCount > 1
                ? counts.bestSolvedMs
                : undefined
            }
            onTimerModeChange={onTimerModeChange}
            onTimerAllowedMsChange={onTimerAllowedMsChange}
          />
          {sidebarExtra}
        </div>
      </div>
    </div>
  );
}

const EMPTY_QUEUE: { items: Puzzle[]; open: null } = { items: [], open: null };

export function PracticePuzzlesView({
  hidden = false,
  actionsRef,
  sessionStatus,
  sessionUserId,
  activeAccountId,
  activeUsername,
  sessionGatePromise,
  sessionGateOpen,
  onNavigateTab,
  onWeaknessCountChange,
  onReturnToTab,
  onFindSimilar,
  restoredExploration,
}: PracticePuzzlesViewProps) {
  /** The Practice Puzzles queue and its open item; none is open on the finish screen. */
  const [queue, setQueue] = useState<{ items: Puzzle[]; open: Opened | null }>(EMPTY_QUEUE);
  const queued = queue.open;
  /** Practice another page started, and the one set aside while Similar Positions is open from it. */
  const [oneOff, setOneOff] = useState<OneOff | null>(null);
  const [parked, setParked] = useState<OneOff | null>(null);
  const openCountRef = React.useRef(0);
  const nextKey = React.useCallback((kind: string) => `${kind}-${++openCountRef.current}`, []);

  const [loadedPuzzleContext, setLoadedPuzzleContext] = useState('');
  const [isLoadingPuzzles, setIsLoadingPuzzles] = useState<boolean>(true);
  const [puzzleLoadError, setPuzzleLoadError] = useState<boolean>(false);
  const [puzzleReloadToken, setPuzzleReloadToken] = useState<number>(0);
  const puzzleLoadSeqRef = React.useRef<number>(0);
  const [filters, setFilters] = useState(DEFAULT_QUEUE_FILTERS);
  /** Why an empty queue is empty, as far as the last load could tell. */
  const [emptyReason, setEmptyReason] = useState<'no-match' | 'no-games' | 'no-weaknesses' | null>(null);
  const [finished, setFinished] = useState<boolean>(false);
  const [rebuilt, setRebuilt] = useState<boolean>(false);
  /** The account whose saved place has been restored: only its first queue starts anywhere but the top. */
  const restoredQueueRef = React.useRef<string | null>(null);
  /** When the clusters behind this queue were built; undefined when it could not be read. */
  const builtAtRef = React.useRef<Promise<string | null | undefined>>(Promise.resolve(undefined));

  const [isBoardFlipped, setIsBoardFlipped] = useState<boolean>(false);
  const [timerMode, setTimerMode] = useState<TimerMode>('STOPWATCH');
  const [timerAllowedMs, setTimerAllowedMs] = useState<number>(30000);
  // Sound is the one setting that is stored: it is read after hydration and follows the toggle below.
  const [soundOverride, setSoundOverride] = useState<boolean | null>(null);
  const soundEnabled = useSyncExternalStore(
    subscribeNever,
    () => soundOverride ?? soundService.isSoundEnabled(),
    () => true
  );

  // Leaving the practice tab ends the practice another page started; Find similar has set it aside first.
  // Coming back to "nothing to practise" looks again, so a build or an import made elsewhere shows.
  const [wasHidden, setWasHidden] = useState(hidden);
  if (wasHidden !== hidden) {
    setWasHidden(hidden);
    if (hidden) setOneOff(null);
    else if (emptyReason === 'no-games' || emptyReason === 'no-weaknesses') setPuzzleReloadToken((token) => token + 1);
  }

  // The history entry says which practice it shows: a set-aside one comes back, and any other entry ends the one open.
  React.useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const practiceKey = (event.state as { practiceKey?: string } | null)?.practiceKey;
      if (practiceKey && parked?.practiceKey === practiceKey) {
        setOneOff(parked);
        setParked(null);
      } else if (oneOff && oneOff.practiceKey !== practiceKey) {
        setOneOff(null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [parked, oneOff]);

  const puzzleContextKey = JSON.stringify([sessionUserId, activeAccountId, activeUsername]);
  // Another account starts with the default filters.
  const [filtersContext, setFiltersContext] = useState(puzzleContextKey);
  if (filtersContext !== puzzleContextKey) {
    setFiltersContext(puzzleContextKey);
    setFilters(DEFAULT_QUEUE_FILTERS);
    setRebuilt(false);
  }
  const sessionSettled =
    sessionStatus === 'unauthenticated' ||
    sessionStatus === 'error' ||
    (sessionStatus === 'authenticated' && sessionGateOpen);
  const queueReady = loadedPuzzleContext === puzzleContextKey && !isLoadingPuzzles && sessionSettled;

  const shown: Opened | null = oneOff ?? queued;
  const shownReady = oneOff ? sessionSettled : queueReady;

  // The saved place is whatever the queue, or a Library queue, has on screen.
  let placed: Puzzle | null = null;
  if (!hidden && oneOff?.scoped) placed = oneOff.puzzle;
  else if (!hidden && !oneOff && queueReady && queued) placed = queued.puzzle;
  React.useEffect(() => {
    if (placed) localStorage.setItem(PUZZLE_ID_KEY, slotOf(placed));
  }, [placed]);

  /** Who and what an answer to `puzzle` is stored against; null when it cannot be stored. */
  const contextFor = (puzzle: Puzzle): PuzzleAttemptContext | null => {
    if (sessionStatus !== 'authenticated' || !sessionUserId || (!activeAccountId && !puzzle.typedIn)) return null;
    return {
      userId: sessionUserId,
      accountId: activeAccountId,
      puzzleId: puzzle.puzzleId,
      playerColor: puzzle.playerColor,
      positionId: puzzle.positionId,
      fen: puzzle.positionId ? undefined : puzzle.fen,
      schedules: isWeaknessBacked(puzzle),
    };
  };

  const shownContext = shown && shownReady ? contextFor(shown.puzzle) : null;
  const shownContextKey = JSON.stringify(shownContext);
  // Keyed by value: the hook reads the counts again only when what they are about changes.
  const attemptContext = React.useMemo(
    () => JSON.parse(shownContextKey) as PuzzleAttemptContext | null,
    [shownContextKey]
  );
  const attempts = usePuzzleAttemptCount(attemptContext, sessionUserId);

  const invalidatePuzzleRequests = React.useCallback(() => {
    puzzleLoadSeqRef.current++;
  }, []);

  const openQueued = React.useCallback((items: Puzzle[], index: number) => {
    setFinished(false);
    setQueue({ items, open: { key: nextKey('queue'), puzzle: items[index], index } });
  }, [nextKey]);

  const openOneOff = React.useCallback(
    (
      puzzle: Puzzle,
      from: { opener: TabType | null; list?: Puzzle[]; scoped?: boolean; index?: number; sanHistory?: string[]; historyStartFen?: string; restored?: boolean }
    ) => {
      const practiceKey = nextKey('practice');
      setOneOff({
        key: practiceKey,
        practiceKey,
        puzzle,
        index: from.index ?? 0,
        list: from.list ?? [puzzle],
        scoped: from.scoped,
        opener: from.opener === 'puzzles' ? null : from.opener,
        sanHistory: from.sanHistory,
        historyStartFen: from.historyStartFen,
        restored: from.restored,
      });
      onNavigateTab('puzzles');
      window.history.replaceState({ ...window.history.state, practiceKey }, '');
    },
    [nextKey, onNavigateTab]
  );

  const handleExplorePosition = React.useCallback(
    (position: PositionExplorationStart, originatingTab?: TabType, restored?: boolean): boolean => {
      if (!isLegalFen(position.fen)) return false;
      const puzzle = singlePosition(`supplied-position-${openCountRef.current + 1}`, position.fen, {
        source: 'supplied',
        typedIn: true,
        eyebrow: 'Supplied Position Exploration',
        openingTitle: 'Custom Position',
        prompt: 'best move in this position.',
      });
      // A second "Explore a position" replaces the first and keeps the way back to where the first was opened (F152).
      const replaced = originatingTab === 'puzzles' && oneOff?.puzzle.typedIn ? oneOff : null;
      const open = () =>
        openOneOff(puzzle, {
          opener: replaced ? replaced.opener : (originatingTab ?? null),
          restored: replaced ? replaced.restored : restored,
          sanHistory: position.sanHistory,
          historyStartFen: position.historyStartFen,
        });
      if (replaced && window.history.state?.dialog) {
        // The dialog's history entry is taken out first, so the new position takes the old one's place.
        window.addEventListener('popstate', open, { once: true });
        window.history.back();
      } else {
        open();
      }
      return true;
    },
    [openOneOff, oneOff]
  );

  const handleLongDecisionExplore = React.useCallback(
    (occurrenceOrFen: LongDecisionOccurrence | string): boolean => {
      const occurrence = typeof occurrenceOrFen === 'string' ? undefined : occurrenceOrFen;
      const fen = typeof occurrenceOrFen === 'string' ? occurrenceOrFen : occurrenceOrFen.fen;
      if (!isLegalFen(fen)) return false;
      const longDecisionContext: LongDecisionContext | undefined = occurrence && {
        timeControl: occurrence.timeControl,
        decisionTimeMs: occurrence.decisionTimeMs,
        movePlayed: occurrence.movePlayed,
        severity: occurrence.severity,
        gameUrl: occurrence.chessComUrl,
        platformGameId: occurrence.platformGameId,
        plyNumber: occurrence.plyNumber,
      };
      const puzzle = singlePosition(`decision-${occurrence?.id ?? openCountRef.current + 1}`, fen, {
        source: 'long-decision',
        sourceGameId: occurrence?.gameId,
        positionId: occurrence?.positionId,
        eyebrow: 'Decision Timing',
        openingTitle: 'Key game moment',
        prompt: 'best move. Can you improve upon your game decision under timing pressure?',
        longDecisionContext,
      });
      openOneOff(puzzle, { opener: 'long-decisions' });
      return true;
    },
    [openOneOff]
  );

  const handleSimilarPositionsExplore = React.useCallback(
    (position: PositionExplorationStart, metadata?: SimilarPositionContext): boolean => {
      if (!isLegalFen(position.fen)) return false;
      const puzzle = singlePosition(`similar-${position.positionId ?? openCountRef.current + 1}`, position.fen, {
        source: 'similar',
        positionId: position.positionId,
        eyebrow: 'Similar Position Exploration',
        openingTitle: 'Matching Structure Practice',
        prompt: 'best move or an acceptable alternative from this matching pawn structure.',
        similarContext: metadata,
      });
      openOneOff(puzzle, {
        opener: 'similar-positions',
        sanHistory: position.sanHistory,
        historyStartFen: position.historyStartFen,
      });
      return true;
    },
    [openOneOff]
  );

  const handleSelectPractice = React.useCallback(
    (puzzle: Puzzle, fullList?: Puzzle[], originatingTab?: TabType, scoped?: boolean) => {
      let list = fullList?.length ? fullList : [puzzle];
      let index = list.findIndex((p) => p.puzzleId === puzzle.puzzleId);
      if (index === -1) {
        list = [...list, puzzle];
        index = list.length - 1;
      }
      // A scoped queue's items stay the ones in its list: a miss finds its puzzle by identity.
      const selected = scoped ? list[index] : { ...list[index], gameUrls: puzzle.gameUrls || list[index].gameUrls || [] };
      if (scoped) {
        // The page's filters do not apply here, and start over once a weakness has been opened.
        setFilters((current) => (isFiltered(current) ? DEFAULT_QUEUE_FILTERS : current));
      }
      openOneOff(selected, { opener: originatingTab ?? null, list, index, scoped });
    },
    [openOneOff]
  );

  const clearQueue = React.useCallback(() => {
    setQueue(EMPTY_QUEUE);
    setPuzzleLoadError(false);
    setIsLoadingPuzzles(false);
    setEmptyReason(null);
    setFinished(false);
    setRebuilt(false);
    setFilters(DEFAULT_QUEUE_FILTERS);
  }, []);

  const clearAccountUiState = React.useCallback(() => {
    restoredQueueRef.current = null;
    clearQueue();
    setOneOff(null);
    setParked(null);
    onWeaknessCountChange?.(0);
  }, [clearQueue, onWeaknessCountChange]);

  React.useLayoutEffect(() => {
    if (actionsRef) {
      actionsRef.current = {
        explorePosition: handleExplorePosition,
        exploreLongDecision: handleLongDecisionExplore,
        exploreSimilarPositions: handleSimilarPositionsExplore,
        selectPracticeFromLibrary: handleSelectPractice,
        showQueue: () => {
          setOneOff(null);
          setParked(null);
        },
        clearAccountUiState,
        invalidatePuzzleRequests,
      };
    }
  }, [
    actionsRef,
    clearAccountUiState,
    handleExplorePosition,
    handleLongDecisionExplore,
    handleSelectPractice,
    handleSimilarPositionsExplore,
    invalidatePuzzleRequests,
  ]);

  const restoredRef = React.useRef(false);

  // The explored position is carried in the link, so a reload restores it (F151).
  React.useEffect(() => {
    // Until the link has been restored it must not be rewritten.
    if ((restoredExploration && !restoredRef.current) || hidden || !window.location.hash.startsWith('#puzzles')) return;
    const link = oneOff?.puzzle.typedIn
      ? `#puzzles?${new URLSearchParams({ fen: oneOff.puzzle.fen, from: oneOff.opener ?? 'puzzles' })}`
      : '#puzzles';
    // Only the entry's own mark is passed on: with Next's marks it would not record the address and would undo it.
    if (window.location.hash !== link) {
      window.history.replaceState({ practiceKey: window.history.state?.practiceKey }, '', link);
    }
  }, [hidden, oneOff, restoredExploration]);

  React.useEffect(() => {
    if (restoredRef.current || !restoredExploration) return;
    restoredRef.current = true;
    // The person may have gone elsewhere while the account loaded.
    if (!window.location.hash.startsWith('#puzzles')) return;
    queueMicrotask(() => handleExplorePosition({ fen: restoredExploration.fen, sanHistory: [] }, restoredExploration.from, true));
  }, [restoredExploration, handleExplorePosition]);

  const [trackedUsername, setTrackedUsername] = useState<{ value?: string } | null>(null);
  if (!trackedUsername || trackedUsername.value !== activeUsername) {
    setTrackedUsername({ value: activeUsername });
    if (!activeUsername) clearQueue();
  }

  const onWeaknessCountChangeRef = React.useRef(onWeaknessCountChange);
  React.useLayoutEffect(() => {
    onWeaknessCountChangeRef.current = onWeaknessCountChange;
  });

  const readBuiltAt = React.useCallback(
    () =>
      fetchClusterFreshness(activeAccountId, activeAccountId ? undefined : activeUsername).then(
        (freshness) => freshness?.completedAt,
        () => undefined
      ),
    [activeAccountId, activeUsername]
  );

  React.useEffect(() => {
    if (!activeUsername) {
      return;
    }
    const username = activeUsername;
    const requestSequence = puzzleLoadSeqRef;

    async function loadData() {
      const seq = ++puzzleLoadSeqRef.current;
      await sessionGatePromise;
      if (seq !== puzzleLoadSeqRef.current) return;
      setIsLoadingPuzzles(true);
      setPuzzleLoadError(false);
      setFinished(false);
      try {
        // Asked before the queue, so a rebuild between the two is noticed rather than missed.
        builtAtRef.current = readBuiltAt();
        const data = await fetchPuzzles(activeAccountId || username, queryOf(filters));
        if (seq !== puzzleLoadSeqRef.current) return;

        if (data && data.length > 0) {
          const restore = restoredQueueRef.current !== puzzleContextKey;
          restoredQueueRef.current = puzzleContextKey;
          openQueued(data, restore ? resumeIndex(data, localStorage.getItem(PUZZLE_ID_KEY)) : 0);
          setEmptyReason(null);
          setLoadedPuzzleContext(puzzleContextKey);
          if (!isFiltered(filters)) {
            onWeaknessCountChangeRef.current?.(new Set(data.map((p) => p.weakness?.clusterId)).size);
          }
        } else {
          let reason: 'no-match' | 'no-games' | 'no-weaknesses' = 'no-match';
          if (!isFiltered(filters)) {
            const games = await fetchGames(
              activeAccountId ? { accountId: activeAccountId, size: 1 } : { username, platform: 'CHESS_COM', size: 1 }
            );
            if (seq !== puzzleLoadSeqRef.current) return;
            reason = games.totalElements === 0 ? 'no-games' : 'no-weaknesses';
            onWeaknessCountChangeRef.current?.(0);
          }
          setQueue(EMPTY_QUEUE);
          setEmptyReason(reason);
        }
      } catch (err) {
        if (seq !== puzzleLoadSeqRef.current) return;
        // A guest's username the backend has never imported has no games: that is not a failed load.
        const unknownGuest = !activeAccountId && errorMessageOf(err) === 'ACCOUNT_NOT_FOUND';
        if (!unknownGuest) console.error('Failed to load puzzles from backend API:', err);
        setPuzzleLoadError(!unknownGuest);
        setQueue(EMPTY_QUEUE);
        setEmptyReason(unknownGuest ? 'no-games' : null);
      } finally {
        if (seq === puzzleLoadSeqRef.current) {
          setIsLoadingPuzzles(false);
        }
      }
    }
    loadData();
    return () => {
      requestSequence.current++;
    };
  }, [activeUsername, activeAccountId, puzzleReloadToken, puzzleContextKey, sessionGatePromise, filters, readBuiltAt, openQueued]);

  /** A new pass: the queue is read again and starts from the top. */
  const startPass = () => {
    invalidatePuzzleRequests();
    setPuzzleReloadToken((token) => token + 1);
  };

  const containerRef = React.useRef<HTMLDivElement>(null);
  /** The filter in use, to focus again: the bar moves while the queue it asked for loads. */
  const refocusRef = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    const selector = refocusRef.current;
    if (!selector) return;
    containerRef.current?.querySelector<HTMLElement>(selector)?.focus();
    if (!isLoadingPuzzles) refocusRef.current = null;
  });

  const changeFilters = (next: typeof filters) => {
    if (sameFilters(next, filters)) return;
    const active = document.activeElement;
    const label = active?.getAttribute('aria-label');
    if (label) refocusRef.current = `select[aria-label="${label}"]`;
    else if (active?.hasAttribute('aria-pressed')) refocusRef.current = '[aria-label="Filter puzzles"] [aria-pressed="true"]';
    // At once, so the bar's first move is to the loading state and not through a stale puzzle.
    setIsLoadingPuzzles(true);
    invalidatePuzzleRequests();
    setRebuilt(false);
    setFilters(next);
  };

  /** After a move in the queue: clusters rebuilt since it was read restart it. */
  const checkRebuilt = async () => {
    const seq = puzzleLoadSeqRef.current;
    const before = await builtAtRef.current;
    const after = await readBuiltAt();
    if (seq !== puzzleLoadSeqRef.current || before === undefined || after === undefined || before === after) return;
    setRebuilt(true);
    startPass();
  };

  /** A missed puzzle comes back at the end of its weakness, in whichever queue it was answered. */
  const requeueMissed = (puzzle: Puzzle) => {
    setQueue((previous) => {
      const next = requeue(previous.items, puzzle, previous.open?.index ?? -1);
      return next ? { items: next.items, open: previous.open && { ...previous.open, index: next.index } } : previous;
    });
    const requeueScoped = (practice: OneOff | null) => {
      const next = practice?.scoped ? requeue(practice.list, puzzle, practice.index) : null;
      return practice && next ? { ...practice, list: next.items, index: next.index } : practice;
    };
    setOneOff(requeueScoped);
    setParked(requeueScoped);
  };

  // Each position is a new set of controls, so focus is put back on the Prev / Next Puzzle button that was used.
  const focusTitleRef = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    const title = focusTitleRef.current;
    if (!title) return;
    focusTitleRef.current = null;
    containerRef.current?.querySelector<HTMLElement>(`button[title="${title}"]`)?.focus();
  }, [shown?.key]);

  /** Opens another item of the queue; past its last item the queue is finished. */
  const openAt = (index: number) => {
    setRebuilt(false);
    if (index < queue.items.length) openQueued(queue.items, index);
    else {
      setFinished(true);
      setQueue((previous) => ({ ...previous, open: null }));
    }
    void checkRebuilt();
  };

  /** Prev / Next Puzzle, in the queue or in a list another page handed over. */
  const step = (delta: -1 | 1) => {
    focusTitleRef.current = document.activeElement?.getAttribute('title') ?? null;
    if (!oneOff) {
      if (queued) openAt(queued.index + delta);
      return;
    }
    const { list, scoped, opener } = oneOff;
    if (scoped && oneOff.index + delta >= list.length) {
      // Done: the same way back as the button.
      if (opener) onReturnToTab?.(opener);
      return;
    }
    const index = (oneOff.index + delta + list.length) % list.length;
    setOneOff({ ...oneOff, key: nextKey('practice'), index, puzzle: list[index], sanHistory: undefined, historyStartFen: undefined });
  };

  const findSimilar = (fen: string) => {
    setParked(oneOff);
    setOneOff(null);
    onFindSimilar?.(fen, shown?.puzzle.sourceGameId);
  };

  let queueStatus: 'loading' | 'error' | 'finished' | 'empty' | null = null;
  if (isLoadingPuzzles) queueStatus = 'loading';
  else if (puzzleLoadError) queueStatus = 'error';
  else if (finished) queueStatus = 'finished';
  else if (!queued) queueStatus = 'empty';
  // One list, keyed, so a position keeps its state while it moves between being open and set aside.
  const sessions: Opened[] = [queued, oneOff, parked].filter((item): item is Opened => item !== null);

  const filterBar = <PuzzleFilterBar value={filters} onChange={changeFilters} />;
  const rebuildNotice = rebuilt && <p role="status" className="text-caption text-primary font-bold">Your weaknesses were rebuilt.</p>;
  const toLibrary: [string, () => void] = ['Go to Weakness Library', () => onNavigateTab('weaknesses')];
  const toImport: [string, () => void] = ['Import Your Games Now', () => onNavigateTab('import')];
  // Nothing to filter while there is nothing to practise at all.
  const emptyForGood = queueStatus === 'empty' && emptyReason !== 'no-match';

  let message: React.ReactNode = null;
  if (queueStatus === 'finished') {
    message = <QueueMessage title="You've practised every weakness." actions={[['Start again', () => { setRebuilt(false); startPass(); }], toLibrary]} />;
  } else if (queueStatus === 'empty') {
    if (!activeUsername) {
      message = (
        <QueueMessage
          title="No Practice Puzzles Available"
          detail="Import your games using the Import Games tab to detect your opening habits and build your custom puzzle set."
          actions={[toImport]}
        />
      );
    } else if (emptyReason === 'no-match') {
      message = <QueueMessage title="No puzzles match these filters." actions={[['Clear filters', () => changeFilters(DEFAULT_QUEUE_FILTERS)]]} />;
    } else if (emptyReason === 'no-games') {
      message = <QueueMessage title="Import your games to start practising." actions={[toImport]} />;
    } else if (emptyReason === 'no-weaknesses') {
      message = <QueueMessage title="No weaknesses to practise yet." actions={[toLibrary]} />;
    }
  }

  return (
    <div
      ref={containerRef}
      hidden={hidden}
      className={`flex-1 flex flex-col justify-start min-h-0 ${
        hidden ? 'hidden' : ''
      }`}
    >
      <div className="flex-1 flex flex-col justify-start min-h-0">
        {!hidden && !oneOff && queueStatus !== null && (
          <div className="flex flex-col items-center gap-3 mb-3">
            {rebuildNotice}
            {activeUsername && !emptyForGood && filterBar}
          </div>
        )}
        {!oneOff && queueStatus === 'loading' && (
          <div className="flex-1 flex items-center justify-center py-16">
            <div className="flex items-center space-x-3 text-primary bg-surface-container-low px-5 py-3 rounded-2xl border border-outline-variant shadow-lg">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="text-caption font-bold text-on-surface-variant">
                Loading Practice Puzzles...
              </span>
            </div>
          </div>
        )}
        {!oneOff && queueStatus === 'error' && (
          <div className="py-16 text-center space-y-4 max-w-lg mx-auto bg-surface-container-low p-8 rounded-2xl border border-error/30 shadow-xl">
            <div className="w-14 h-14 rounded-2xl bg-error-container/20 border border-error/40 flex items-center justify-center mx-auto text-error">
              <span className="text-page font-bold">!</span>
            </div>
            <div>
              <h3 className="text-section font-bold text-on-surface">Couldn&apos;t Load Puzzles</h3>
              <p className="text-caption text-error mt-1">
                We couldn&apos;t load your puzzles. Please try again.
              </p>
            </div>
            <button
              onClick={startPass}
              className="px-5 py-2.5 bg-surface-container-high hover:bg-surface-bright text-on-surface font-bold text-caption rounded-xl border border-outline-variant transition inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Retry</span>
            </button>
          </div>
        )}
        {!oneOff && message}

        {sessions.map((opened) => {
          const isOneOff = opened === oneOff;
          const isShown = opened.key === shown?.key;
          const inQueue = opened === queued;
          const list = isOneOff ? oneOff.list : queue.items;
          const scoped = isOneOff && Boolean(oneOff.scoped);
          const hasQueue = isOneOff ? scoped || list.length > 1 : inQueue;
          const opener = isOneOff ? oneOff.opener : null;
          const previous = inQueue ? previousWeakness(list, opened.index) : null;
          const next = inQueue ? nextWeakness(list, opened.index) : null;
          // The queue never wraps: Prev stops at its weakness's first puzzle.
          const canStepBack = hasQueue && !((inQueue || scoped) && opened.index === runAt(list, opened.index)[0]);
          return (
            <PracticeSession
              key={opened.key}
              opened={opened}
              onScreen={!hidden && isShown}
              covered={!isOneOff && queueStatus !== null}
              ready={shownReady}
              backLabel={opener ? TAB_NAMES[opener] : null}
              onBack={() => {
                if (opener) (isOneOff && oneOff.restored ? onNavigateTab : onReturnToTab)?.(opener);
              }}
              queueLabel={hasQueue ? queueLabel(list, opened.index) : null}
              onPreviousPuzzle={canStepBack ? () => step(-1) : undefined}
              onNextPuzzle={hasQueue ? () => step(1) : undefined}
              nextLabel={scoped && opened.index === list.length - 1 ? 'Done' : undefined}
              weaknessNav={inQueue && opened.puzzle.weakness ? {
                onPrevious: previous === null ? undefined : () => openAt(previous),
                onNext: next === null ? undefined : () => openAt(next),
              } : undefined}
              sidebarExtra={inQueue ? <div className="space-y-2">{rebuildNotice}{filterBar}</div> : undefined}
              timerMode={timerMode}
              timerAllowedMs={timerAllowedMs}
              onTimerModeChange={setTimerMode}
              onTimerAllowedMsChange={setTimerAllowedMs}
              isBoardFlipped={isBoardFlipped}
              onFlipBoard={() => setIsBoardFlipped((prev) => !prev)}
              soundEnabled={soundEnabled}
              onToggleSound={() => setSoundOverride(soundService.toggleSound())}
              recordable={contextFor(opened.puzzle) !== null}
              attempts={attempts}
              onAnswer={(attempt, move) => {
                if (!attempt.solved) requeueMissed(opened.puzzle);
                const context = contextFor(opened.puzzle);
                if (context) void attempts.submit(attempt, move, context);
              }}
              onFindSimilar={onFindSimilar && findSimilar}
            />
          );
        })}
      </div>
    </div>
  );
}
