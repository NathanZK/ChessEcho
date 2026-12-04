import { useEffect, useState } from 'react';
import { fetchPuzzleContinuation, type ContinuationCandidate } from '@/services/api';

/** The moves still forced from a candidate's position, that candidate first; empty when the position is quiet. */
export const forcedMoves = (candidate: ContinuationCandidate | undefined): string[] =>
  candidate?.continuationSanMoves?.length ? [candidate.move, ...candidate.continuationSanMoves] : [];

/** How many of `moves` fall to the side that plays the first of them. */
export const moversOwn = (moves: number) => Math.ceil(moves / 2);

/** How many of `moves` fall to the side that answers the first of them. */
export const repliersOwn = (moves: number) => Math.floor(moves / 2);

/**
 * The engine's candidates for the position on the board; `undefined` until they answer for that very position, so a
 * late answer for an earlier one is never read. Not cached: ChessProbe's reply keeps its own request.
 */
export function useForcingLine(fen: string | null): ContinuationCandidate[] | undefined {
  const [answer, setAnswer] = useState<{ fen: string; candidates: ContinuationCandidate[] } | null>(null);
  useEffect(() => {
    if (!fen) return;
    let current = true;
    void (async () => {
      const response = await fetchPuzzleContinuation(fen, 'ENGINE');
      if (current) setAnswer({ fen, candidates: response?.candidates ?? [] });
    })();
    return () => {
      current = false;
    };
  }, [fen]);
  return fen && answer?.fen === fen ? answer.candidates : undefined;
}
