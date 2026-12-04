import React, { useEffect, useRef, useState } from 'react';
import {
  AnalysisError,
  fetchGameAnalysis,
  startGameAnalysis,
  type GameAnalysisResponse,
  type GameAnalysisStart,
} from '@/services/api';
import { activeUsernameStore, readAnalysisToken, storeAnalysisToken } from '@/utils/browserStores';
import { isGameAnalysisRunning } from '@/utils/gameAnalysisFilters';

export const GAME_POLL_MS = 2000;

export const startFailureMessage = (error: unknown) =>
  error instanceof AnalysisError && error.status === 409
    ? 'An analysis is already running for this account.'
    : "We couldn't start the analysis.";

/** Starts or joins one game's analysis, keeping a guest's token from the answer. */
export async function startGame(gameId: string, guestUsername?: string): Promise<GameAnalysisStart> {
  const started = await startGameAnalysis(gameId, guestUsername, guestUsername ? readAnalysisToken(guestUsername) : null);
  const token = started.analysis.accessToken;
  if (guestUsername && token && activeUsernameStore.getSnapshot() === guestUsername) {
    storeAnalysisToken(guestUsername, token);
  }
  return started;
}

interface Options {
  /** The session has settled, so it is known who is asking. */
  ready: boolean;
  guestUsername?: string;
  /** "Analyze" or "Continue analysis" opened the game. */
  startOnOpen?: boolean;
  /** A link's "Analyze" counts as pressing it, for a game never analysed. */
  startIfNotAnalysed?: boolean;
  /** Called each time a start is sent, however it was asked for. */
  onStart?: () => void;
}

interface Follow {
  gameId: string;
  guestUsername?: string;
  wantsStartRef: React.RefObject<boolean>;
  startRef: React.RefObject<Promise<GameAnalysisStart> | null>;
  autoStartRef: React.RefObject<boolean>;
  onStartRef: React.RefObject<(() => void) | undefined>;
  setAnalysis: (analysis: GameAnalysisResponse) => void;
  setNotReadable: (notReadable: boolean) => void;
  setBusy: (busy: { retryAfterMs: number } | null) => void;
  setStartError: (error: string | null) => void;
  setStarting: (starting: boolean) => void;
}

/** The pending start has been answered, one way or the other. */
function settle({ startRef, wantsStartRef, setStarting }: Follow) {
  startRef.current = null;
  wantsStartRef.current = false;
  setStarting(false);
}

function applyStart(game: Follow, { analysis, retryAfterMs }: GameAnalysisStart) {
  game.setAnalysis(analysis);
  game.setNotReadable(false);
  game.setStartError(null);
  game.setBusy(retryAfterMs === null ? null : { retryAfterMs });
}

/** Sends the pending start or reads the game, then keeps reading while it waits or runs. Returns the way to stop. */
function follow(game: Follow): () => void {
  const { gameId, guestUsername, wantsStartRef, startRef, autoStartRef } = game;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout>;
  const again = () => (timer = setTimeout(tick, GAME_POLL_MS));


  const begin = async () => {
    game.setStarting(true);
    if (!startRef.current) {
      game.onStartRef.current?.();
      startRef.current = startGame(gameId, guestUsername);
    }
    try {
      const answer = await startRef.current;
      if (cancelled) return;
      settle(game);
      applyStart(game, answer);
      if (isGameAnalysisRunning(answer.analysis.analysisStatus)) again();
    } catch (error: unknown) {
      if (cancelled) return;
      settle(game);
      console.error('Error starting the game analysis:', error);
      game.setStartError(startFailureMessage(error));
      await read();
    }
  };

  /** A link's "Analyze" starts a never analysed game, once. */
  const autoStart = async (neverAnalysed: boolean) => {
    const wanted = autoStartRef.current && neverAnalysed;
    autoStartRef.current = false;
    if (wanted) await begin();
    return wanted;
  };

  const read = async () => {
    try {
      const stored = await fetchGameAnalysis(gameId, guestUsername ? readAnalysisToken(guestUsername) : null);
      if (cancelled) return;
      game.setAnalysis(stored);
      game.setNotReadable(false);
      if (await autoStart(stored.analysisStatus === 'NOT_ANALYZED')) return;
      if (isGameAnalysisRunning(stored.analysisStatus)) again();
    } catch (error: unknown) {
      if (cancelled) return;
      // A guest without the account's token cannot read the game: it shows as not analysed.
      if (error instanceof AnalysisError && error.status === 404) {
        game.setNotReadable(true);
        await autoStart(true);
        return;
      }
      console.error('Error reading the game analysis:', error);
      again();
    }
  };

  function tick() {
    void (wantsStartRef.current ? begin() : read());
  }
  tick();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/**
 * One game's analysis: the stored read, re-read every few seconds while it waits or runs, and the start. Only `start`
 * (and the two options) run the engine. Mount it keyed by game and account; leaving the page ends its polling.
 */
export function useGameAnalysis(gameId: string, { ready, guestUsername, startOnOpen, startIfNotAnalysed, onStart }: Options) {
  const [analysis, setAnalysis] = useState<GameAnalysisResponse | null>(null);
  const [notReadable, setNotReadable] = useState(false);
  const [busy, setBusy] = useState<{ retryAfterMs: number } | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const [starting, setStarting] = useState(Boolean(startOnOpen));
  // A start asked for and not yet answered. Kept outside the effect, so a re-run waits for it instead of sending two.
  const wantsStartRef = useRef(Boolean(startOnOpen));
  const startRef = useRef<Promise<GameAnalysisStart> | null>(null);
  const autoStartRef = useRef(Boolean(startIfNotAnalysed));
  const onStartRef = useRef(onStart);
  useEffect(() => {
    onStartRef.current = onStart;
  });

  useEffect(() => {
    if (!ready) return;
    return follow({
      gameId,
      guestUsername,
      wantsStartRef,
      startRef,
      autoStartRef,
      onStartRef,
      setAnalysis,
      setNotReadable,
      setBusy,
      setStartError,
      setStarting,
    });
  }, [gameId, guestUsername, ready, run]);

  const start = () => {
    if (startRef.current) return;
    wantsStartRef.current = true;
    setBusy(null);
    setStartError(null);
    setRun((count) => count + 1);
  };

  return { analysis, notReadable, busy, startError, starting, start };
}
