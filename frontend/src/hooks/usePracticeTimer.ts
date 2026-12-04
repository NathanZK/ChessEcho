import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CountdownTimer, StopwatchTimer } from '@/utils/timedTraining';
import { playSound } from '@/services/soundService';

export type TimerMode = 'STOPWATCH' | 'COUNTDOWN' | null;

interface Clock {
  key: string;
  watch: StopwatchTimer | CountdownTimer;
  expired: boolean;
}

interface PracticeTimerOptions {
  mode: TimerMode;
  allowedMs: number;
  /** False while the engine works, the page is out of sight, or the puzzle is solved: the clock holds its time. */
  running: boolean;
  onExpire: (allowedMs: number) => void;
}

const elapsedOf = (clock: Clock, allowedMs: number) =>
  clock.watch instanceof StopwatchTimer ? clock.watch.getElapsed() : allowedMs - clock.watch.getRemaining();

const hold = (clock: Clock, running: boolean) => {
  if (!running || clock.expired) {
    if (clock.watch.isRunning()) clock.watch.pause();
  } else if (!clock.watch.isRunning()) {
    clock.watch.resume();
  }
};

const subscribeVisibility = (onChange: () => void) => {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
};

/** True while the browser tab is in the background. */
export const useDocumentHidden = () =>
  useSyncExternalStore(subscribeVisibility, () => document.hidden, () => false);

/** The clock of one opened position: it starts when the mode is on and starts over when the mode or allowance changes. */
export function usePracticeTimer({ mode, allowedMs, running, onExpire }: PracticeTimerOptions) {
  const clock = useRef<Clock | null>(null);
  const runningRef = useRef(running);
  const onExpireRef = useRef(onExpire);
  const [shown, setShown] = useState({ elapsedMs: 0, expired: false });
  const key = mode === 'COUNTDOWN' ? `COUNTDOWN:${allowedMs}` : mode;

  useLayoutEffect(() => {
    runningRef.current = running;
    onExpireRef.current = onExpire;
    if (clock.current) hold(clock.current, running);
  });

  useEffect(() => {
    if (!key) {
      clock.current = null;
      return;
    }
    const tick = () => {
      const current = clock.current;
      if (!current || current.key !== key) return;
      const elapsedMs = elapsedOf(current, allowedMs);
      if (!current.expired && current.watch instanceof CountdownTimer && elapsedMs >= allowedMs && runningRef.current) {
        current.expired = true;
        playSound('completion');
        onExpireRef.current(allowedMs);
      }
      setShown({ elapsedMs, expired: current.expired });
    };
    // Deferred, so that only the last of several quick selections starts a clock.
    const start = setTimeout(() => {
      if (clock.current?.key !== key) {
        const watch = key === 'STOPWATCH' ? new StopwatchTimer() : new CountdownTimer(allowedMs);
        watch.start();
        clock.current = { key, watch, expired: false };
        hold(clock.current, runningRef.current);
        playSound('move');
      }
      tick();
    }, 0);
    const interval = setInterval(tick, 100);
    return () => {
      clearTimeout(start);
      clearInterval(interval);
    };
  }, [key, allowedMs]);

  /** The time at this instant, for the answer being given now. */
  const read = useCallback(() => {
    const current = clock.current;
    if (!current) return null;
    const elapsedMs = elapsedOf(current, allowedMs);
    // Read from the time itself, so a move in the gap before the next tick is not taken as in time.
    const expired = current.expired || (current.watch instanceof CountdownTimer && elapsedMs >= allowedMs);
    return { elapsedMs, expired };
  }, [allowedMs]);

  return { elapsedMs: key ? shown.elapsedMs : 0, expired: Boolean(key) && shown.expired, read };
}
