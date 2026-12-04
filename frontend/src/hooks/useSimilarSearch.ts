import { useEffect, useRef, useState } from 'react';
import { fetchSimilarPositions, type SimilarPositionsResponse } from '@/services/api';
import { clearPersonalAddressState } from '@/utils/browserStores';

export type SimilarMode = 'STRUCTURAL' | 'DYNAMIC';

export interface SimilarTarget {
  fen: string;
  /** The game the position came from, left out of its own results (AC14). */
  excludeGameId?: string;
}

export interface SimilarSettings {
  mode: SimilarMode;
  alpha: number;
  limit: number;
}

interface SimilarAccount {
  accountId?: string;
  username?: string;
}

/** The searched position and its newest answer. An older, slower answer is dropped (F141). */
export function useSimilarSearch(
  { accountId, username }: SimilarAccount,
  initial?: { searched: SimilarTarget | null; response: SimilarPositionsResponse | null }
) {
  const [searched, setSearched] = useState<SimilarTarget | null>(initial?.searched ?? null);
  const [response, setResponse] = useState<SimilarPositionsResponse | null>(initial?.response ?? null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const versionRef = useRef(0);

  const run = async (target: SimilarTarget, { mode, alpha, limit }: SimilarSettings) => {
    if (!accountId && !username) return;
    const version = ++versionRef.current;
    setSearched(target);
    setLoading(true);
    setFailed(false);
    try {
      const data = await fetchSimilarPositions({
        fen: target.fen,
        excludeGameId: target.excludeGameId,
        accountId,
        username: accountId ? undefined : username,
        limit,
        mode,
        alpha: mode === 'STRUCTURAL' ? alpha : undefined,
        includeQueryPosition: true,
      });
      if (version === versionRef.current) setResponse(data);
    } catch (error: unknown) {
      console.error('Similar-position search failed:', error);
      if (version !== versionRef.current) return;
      setResponse(null);
      setFailed(true);
    } finally {
      if (version === versionRef.current) setLoading(false);
    }
  };

  const reset = () => {
    versionRef.current++;
    setSearched(null);
    setResponse(null);
    setLoading(false);
    setFailed(false);
  };

  return { searched, response, loading, failed, run, reset };
}

const LINK_TAB = 'similar-positions';

const addressOf = ({ fen, excludeGameId }: SimilarTarget) =>
  `#${LINK_TAB}?${new URLSearchParams({ fen, ...(excludeGameId ? { excludeGameId } : {}) })}`;

function addressTarget(): { fen: string | null; excludeGameId?: string } {
  const [tab, query] = window.location.hash.slice(1).split('?');
  const params = new URLSearchParams(tab === LINK_TAB ? query : '');
  return { fen: params.get('fen'), excludeGameId: params.get('excludeGameId') ?? undefined };
}

/** The position travels in the link (F140): searched once when it arrives, and written back while the page is open. */
export function useSimilarLink({
  active,
  owner,
  linked,
  searched,
  restored,
  onArrive,
}: {
  active: boolean;
  /** The account searched; `undefined` until the session has settled. */
  owner: string | undefined;
  /** A position another page asked to search; the address is read when there is none. `visit` tells visits apart. */
  linked?: SimilarTarget & { visit?: number };
  searched: SimilarTarget | null;
  /** The search the page was restored with, which must not be run again. */
  restored: SimilarTarget | null;
  /** Given the linked position as it stands, searchable or not. */
  onArrive: (target: SimilarTarget) => void;
}) {
  // Going back to a visit gives its link again and must not search it again; a new visit must.
  const linkKey = linked ? `${linked.visit ?? ''} ${linked.fen} ${linked.excludeGameId ?? ''}` : '';
  const isRestored =
    restored && (!linked || (linked.fen === restored.fen && linked.excludeGameId === restored.excludeGameId));
  const handledRef = useRef<string | null>(isRestored ? linkKey : null);
  const arriveRef = useRef(onArrive);
  useEffect(() => {
    arriveRef.current = onArrive;
  });

  useEffect(() => {
    if (!owner || handledRef.current === linkKey) return;
    handledRef.current = linkKey;
    const { fen, excludeGameId } = linked ?? addressTarget();
    if (fen) queueMicrotask(() => arriveRef.current({ fen, excludeGameId }));
  }, [owner, linked, linkKey]);

  useEffect(() => {
    if (!active || !searched || !window.location.hash.startsWith(`#${LINK_TAB}`)) return;
    const address = addressOf(searched);
    // `null`, not history.state: Next only records the new address then, and would otherwise write the old one back.
    // The entry's visit mark is kept, so going back to it shows its way back again.
    if (window.location.hash !== address) window.history.replaceState({ similarLink: window.history.state?.similarLink }, '', address);
  }, [active, searched]);
}

/** Another account's results and typed position are never shown (F143). */
export function useClearOnAccountSwitch(owner: string | undefined, previousOwner: string | undefined, clear: () => void) {
  const ownerRef = useRef(previousOwner);
  const clearRef = useRef(clear);
  useEffect(() => {
    clearRef.current = clear;
  });
  useEffect(() => {
    if (!owner) return;
    if (ownerRef.current && ownerRef.current !== owner) {
      clearPersonalAddressState();
      clearRef.current();
    }
    ownerRef.current = owner;
  }, [owner]);
}

/**
 * Runs a search again when what is shown cannot stand: the page was left before it answered, or its answer covered
 * games that have finished preparing since.
 */
export function useRefreshStaleSearch({
  owner,
  unfinished,
  partialFor,
  rerun,
}: {
  owner: string | undefined;
  unfinished: boolean;
  /** The position whose answer was partial and can now be completed, or null. */
  partialFor: string | null;
  rerun: () => void;
}) {
  const resumeRef = useRef(unfinished);
  const completedRef = useRef<string | null>(null);
  const rerunRef = useRef(rerun);
  useEffect(() => {
    rerunRef.current = rerun;
  });
  useEffect(() => {
    if (!owner || !resumeRef.current) return;
    resumeRef.current = false;
    rerunRef.current();
  }, [owner]);
  useEffect(() => {
    // Once per position, so a server and a progress read that disagree cannot loop.
    if (!partialFor || completedRef.current === partialFor) return;
    completedRef.current = partialFor;
    rerunRef.current();
  }, [partialFor]);
}
