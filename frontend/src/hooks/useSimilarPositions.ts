import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSimilarPositions, type SimilarPositionResult } from '@/services/api';
import type { SimilarPrefs } from '@/utils/browserStores';
import type { SimilarLevel } from '@/utils/severityNames';

export type SimilarMode = 'STRUCTURAL' | 'DYNAMIC';
const MODES: SimilarMode[] = ['STRUCTURAL', 'DYNAMIC'];

/**
 * What similar-position search has done in this visit: it outlives the page, so going to practice and back does not
 * search again, and it is thrown away with the account.
 */
export interface SimilarMemory {
  /** The level "Analyze" was pressed with, per game: its moves are searched once the analysis stops. */
  levels: Map<string, SimilarLevel>;
  results: Map<string, SimilarPositionResult[]>;
  failed: Set<string>;
}

export const createSimilarMemory = (): SimilarMemory => ({ levels: new Map(), results: new Map(), failed: new Set() });

interface Options {
  gameId: string;
  accountId?: string;
  guestUsername?: string;
  memory: SimilarMemory;
  prefs: SimilarPrefs;
}

/** Works through queued positions one at a time, skipping what is already found or has failed. */
function useSearchQueue(
  memory: SimilarMemory,
  fetchOne: (fen: string, mode: SimilarMode) => Promise<void>,
  keyOf: (fen: string, mode: SimilarMode) => string,
  aliveRef: React.RefObject<boolean>
) {
  const queueRef = useRef<string[]>([]);
  const pumpingRef = useRef(false);
  // The queue reads these through a ref, so a count changed while it runs applies to what is still queued.
  const latestRef = useRef({ fetchOne, keyOf });
  useEffect(() => {
    latestRef.current = { fetchOne, keyOf };
  });

  return useCallback(
    (fens: string[]) => {
      queueRef.current.push(...fens.filter((fen) => !queueRef.current.includes(fen)));
      if (pumpingRef.current) return;
      pumpingRef.current = true;
      void (async () => {
        // A tick later, so `latestRef` holds the callbacks of the render that queued these.
        await Promise.resolve();
        while (aliveRef.current && queueRef.current.length > 0) {
          const fen = queueRef.current.shift() as string;
          const { fetchOne: fetch, keyOf: key } = latestRef.current;
          const missing = MODES.filter((mode) => !memory.results.has(key(fen, mode)) && !memory.failed.has(key(fen, mode)));
          const outcomes = await Promise.allSettled(missing.map((mode) => fetch(fen, mode)));
          outcomes.forEach((outcome) => {
            if (outcome.status === 'rejected') console.error('Similar-position search failed:', outcome.reason);
          });
        }
        pumpingRef.current = false;
      })();
    },
    [memory, aliveRef]
  );
}

/**
 * Similar positions of one game's moves. `search` queues moves and works through them one at a time (Structural and
 * Dynamic together, within the backend's two Dynamic sessions); `fetchOne` always asks again.
 */
export function useSimilarPositions({ gameId, accountId, guestUsername, memory, prefs }: Options) {
  const [, setVersion] = useState(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const { structural, dynamic } = prefs;
  const keyOf = useCallback(
    (fen: string, mode: SimilarMode) =>
      [accountId ?? guestUsername, gameId, fen, mode, mode === 'STRUCTURAL' ? structural : dynamic].join('|'),
    [accountId, guestUsername, gameId, structural, dynamic]
  );

  const fetchOne = useCallback(
    async (fen: string, mode: SimilarMode) => {
      const key = keyOf(fen, mode);
      try {
        const response = await fetchSimilarPositions({
          fen,
          mode,
          limit: mode === 'STRUCTURAL' ? structural : dynamic,
          excludeGameId: gameId,
          accountId,
          username: guestUsername,
        });
        memory.results.set(key, response.results);
        memory.failed.delete(key);
      } catch (error: unknown) {
        memory.failed.add(key);
        throw error;
      } finally {
        if (aliveRef.current) setVersion((version) => version + 1);
      }
    },
    [keyOf, structural, dynamic, gameId, accountId, guestUsername, memory]
  );

  const search = useSearchQueue(memory, fetchOne, keyOf, aliveRef);

  const resultsFor = (fen: string, mode: SimilarMode) => memory.results.get(keyOf(fen, mode)) ?? null;
  /** "Structural 5 · Dynamic 3" once both searches of a position have answered. */
  const countsFor = (fen: string) => {
    const [s, d] = MODES.map((mode) => resultsFor(fen, mode));
    return s && d ? `Structural ${s.length} · Dynamic ${d.length}` : null;
  };

  return { search, fetchOne, keyOf, resultsFor, countsFor };
}

export type SimilarPositions = ReturnType<typeof useSimilarPositions>;
