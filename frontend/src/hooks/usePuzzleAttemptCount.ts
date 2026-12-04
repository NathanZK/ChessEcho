'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  fetchAttemptCountByFen,
  fetchPuzzleAttemptCount,
  recordPuzzleEvent,
  submitTrainingAttempt,
  PuzzleSubmissionError,
  type PuzzleAttemptCounts,
  type PuzzleEventRequest,
  type TrainingAttemptPayload,
} from '../services/api';

export interface PuzzleAttemptContext {
  userId: string;
  accountId?: string;
  puzzleId: string;
  playerColor: 'WHITE' | 'BLACK';
  /** The stored position row; without it the position is named by `fen`. */
  positionId?: string;
  fen?: string;
  /** Whether answers also tell spaced repetition. */
  schedules?: boolean;
}

export type PuzzleAttemptCountState =
  | { status: 'hidden' | 'loading' | 'error' }
  | ({ status: 'loaded' } & PuzzleAttemptCounts);

export type AnswerAttempt = Pick<
  TrainingAttemptPayload,
  'solved' | 'mode' | 'elapsedMs' | 'allowedMs' | 'outcome'
>;

interface PendingAnswer {
  id: string;
  key: string;
  userId: string;
  attempt: TrainingAttemptPayload;
  event?: PuzzleEventRequest;
  /** The attempt is stored, so only the scheduling event is still to be sent. */
  attemptStored: boolean;
  status: 'recording' | 'failed';
  retryable: boolean;
}

function contextKey(context: PuzzleAttemptContext | null): string {
  return context
    ? JSON.stringify([context.userId, context.accountId, context.positionId ?? context.fen, context.puzzleId, context.playerColor])
    : '';
}

/** Failed and Solved follow the server's own rule, so the panel agrees with the next read. */
function advance(counts: PuzzleAttemptCounts, attempt: TrainingAttemptPayload, solved: boolean): PuzzleAttemptCounts {
  if (solved) {
    const times = [counts.bestSolvedMs, attempt.elapsedMs].filter((ms): ms is number => typeof ms === 'number');
    return {
      ...counts,
      solvedCount: counts.solvedCount + 1,
      ...(times.length ? { bestSolvedMs: Math.min(...times) } : {}),
    };
  }
  return attempt.outcome === 'CANCELLED' ? counts : { ...counts, failedCount: counts.failedCount + 1 };
}

/** Attempts are never removed, so the larger number and the faster time are the newer ones. */
function newest(known: PuzzleAttemptCounts, read: PuzzleAttemptCounts): PuzzleAttemptCounts {
  const times = [known.bestSolvedMs, read.bestSolvedMs].filter((ms): ms is number => typeof ms === 'number');
  return {
    solvedCount: Math.max(known.solvedCount, read.solvedCount),
    failedCount: Math.max(known.failedCount, read.failedCount),
    ...(times.length ? { bestSolvedMs: Math.min(...times) } : {}),
  };
}

function readCounts(context: PuzzleAttemptContext): Promise<PuzzleAttemptCounts> | null {
  if (context.positionId) {
    return context.accountId
      ? fetchPuzzleAttemptCount(context.positionId, context.accountId, context.playerColor)
      : null;
  }
  return context.fen ? fetchAttemptCountByFen(context.fen, context.playerColor) : null;
}

/**
 * The signed-in user's answers to the position on screen: the counts, read once when it opens and then advanced by each
 * stored attempt, and the answers that are still to be stored.
 */
export function usePuzzleAttemptCount(context: PuzzleAttemptContext | null, userId?: string) {
  const key = contextKey(context);
  const current = useRef({ key, userId, mounted: true });
  const readVersion = useRef(0);
  const reading = useRef<Promise<void>>(Promise.resolve());
  const writing = useRef(new Set<string>());
  const loadedRef = useRef<{ key: string; state: PuzzleAttemptCountState }>({ key: '', state: { status: 'hidden' } });
  const [loaded, setLoadedState] = useState<{ key: string; state: PuzzleAttemptCountState }>({ key: '', state: { status: 'hidden' } });
  const [answers, setAnswers] = useState<PendingAnswer[]>([]);
  const [answerOwner, setAnswerOwner] = useState(userId);
  const setLoaded = useCallback((next: { key: string; state: PuzzleAttemptCountState }) => {
    loadedRef.current = next;
    setLoadedState(next);
  }, []);
  if (answerOwner !== userId) {
    setAnswerOwner(userId);
    setAnswers([]);
    setLoadedState({ key: '', state: { status: 'hidden' } });
  }

  useLayoutEffect(() => {
    const versions = readVersion;
    current.current = { key, userId, mounted: true };
    return () => {
      current.current.mounted = false;
      versions.current++;
    };
  }, [key, userId]);

  const load = useCallback(() => {
    if (!context) return Promise.resolve();
    const version = ++readVersion.current;
    const isCurrent = () => current.current.mounted && current.current.key === key && readVersion.current === version;
    const read = Promise.resolve()
      .then(() => readCounts(context))
      .then((counts) => {
        if (counts && isCurrent()) setLoaded({ key, state: { status: 'loaded', ...counts } });
      }, () => {
        if (isCurrent()) setLoaded({ key, state: { status: 'error' } });
      });
    reading.current = read;
    return read;
  }, [context, key, setLoaded]);

  useEffect(() => { void load(); }, [load]);

  const reload = useCallback(async () => {
    if (!context) return;
    setLoaded({ key, state: { status: 'loading' } });
    await load();
  }, [context, key, load, setLoaded]);

  const stillOwned = (answer: PendingAnswer) => current.current.mounted && current.current.userId === answer.userId;

  /** Reads the counts again behind the numbers on screen, so they match what the server has recorded. */
  const confirm = useCallback(async (answered: string) => {
    if (!context || current.current.key !== answered) return;
    const version = ++readVersion.current;
    try {
      const read = await readCounts(context);
      const known = loadedRef.current;
      if (!read || !current.current.mounted || current.current.key !== answered || readVersion.current !== version) return;
      if (known.key === answered && known.state.status === 'loaded') {
        setLoaded({ key: answered, state: { status: 'loaded', ...newest(known.state, read) } });
      }
    } catch {
      // The numbers on screen already include the stored attempt.
    }
  }, [context, setLoaded]);

  const storeAttempt = useCallback(async (answer: PendingAnswer) => {
    // The first read must be over, or it could arrive afterwards and count this attempt a second time.
    await reading.current;
    const stored = await submitTrainingAttempt(answer.attempt);
    if (current.current.key !== answer.key) return;
    const known = loadedRef.current;
    if (known.key === answer.key && known.state.status === 'loaded') {
      const solved = stored?.solved ?? answer.attempt.solved;
      setLoaded({ key: answer.key, state: { status: 'loaded', ...advance(known.state, answer.attempt, solved) } });
      void confirm(answer.key);
    } else {
      await reload();
    }
  }, [confirm, reload, setLoaded]);

  const record = useCallback(async (answer: PendingAnswer) => {
    if (writing.current.has(answer.id) || current.current.userId !== answer.userId) return;
    writing.current.add(answer.id);
    const put = (next: PendingAnswer) => setAnswers((previous) => [...previous.filter((item) => item.id !== next.id), next]);
    put({ ...answer, status: 'recording' });
    let attemptStored = answer.attemptStored;
    try {
      if (!attemptStored) {
        await storeAttempt(answer);
        attemptStored = true;
      }
      if (answer.event) await recordPuzzleEvent(answer.event);
      if (stillOwned(answer)) setAnswers((previous) => previous.filter((item) => item.id !== answer.id));
    } catch (error) {
      if (stillOwned(answer)) {
        const retryable = !(error instanceof PuzzleSubmissionError) || error.status >= 500;
        put({ ...answer, attemptStored, status: 'failed', retryable });
      }
    } finally {
      writing.current.delete(answer.id);
    }
  }, [storeAttempt]);

  /**
   * Stores one answer. `move` is the move that decided it; an expired countdown has none. `target` names the position
   * answered when it is no longer the one on screen, so a late judgement is still stored against its own position.
   */
  const submit = useCallback(async (
    attempt: AnswerAttempt,
    move?: { san: string; correct: boolean },
    target: PuzzleAttemptContext | null = context,
  ) => {
    if (!target) return;
    const id = crypto.randomUUID();
    const position = target.positionId
      ? { positionId: target.positionId }
      : { fen: target.fen, playerColor: target.playerColor };
    await record({
      id, key: contextKey(target), userId: target.userId, status: 'recording', retryable: true, attemptStored: false,
      attempt: {
        ...attempt, ...position, attemptId: id, puzzleId: target.puzzleId,
        ...(target.accountId ? { accountId: target.accountId } : {}),
      },
      event: move && target.schedules && target.positionId && target.accountId
        ? {
            positionId: target.positionId, playerColor: target.playerColor, accountId: target.accountId,
            eventType: move.correct ? 'SOLVED' : 'FAILED', submissionId: id, submittedMove: move.san,
          }
        : undefined,
    });
  }, [context, record]);

  const retry = useCallback(async (id: string) => {
    const answer = answers.find((item) => item.id === id && item.key === key && item.userId === userId && item.retryable);
    if (answer) await record(answer);
  }, [answers, key, userId, record]);

  const state: PuzzleAttemptCountState = !context ? { status: 'hidden' }
    : loaded.key === key ? loaded.state : { status: 'loading' };
  const own = answers.filter((answer) => answer.key === key && answer.userId === userId);
  return {
    state,
    pending: own.filter((answer) => answer.status === 'failed'),
    recording: own.some((answer) => answer.status === 'recording'),
    submit, retry, reload,
  };
}
