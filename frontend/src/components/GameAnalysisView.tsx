'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccountNeeded } from './BoardCardGrid';
import { StatusBanner } from './StatusBanner';
import { MyGamesList } from './MyGamesList';
import { GameAnalysisPage, type GameAnalysisPageProps } from './GameAnalysisPage';
import { createSimilarMemory, type SimilarMemory } from '@/hooks/useSimilarPositions';
import { similarPrefsStore, type GameAnalysisReturnSnapshot } from '@/utils/browserStores';
import { readGameLink } from '@/utils/gameAnalysisFilters';
import type { GameTimeControlCategory } from '@/utils/timeControl';

export interface GameAnalysisViewProps
  extends Pick<GameAnalysisPageProps, 'onPracticeMistake' | 'onPracticeSimilarPosition' | 'onFindSimilar'> {
  sessionStatus?: 'loading' | 'authenticated' | 'unauthenticated' | 'error';
  accountStatus?: 'loading' | 'connected' | 'unconnected' | 'error';
  /** The connected account, when signed in. */
  accountId?: string;
  accountUsername?: string;
  /** The username a signed-out visitor imported. */
  guestUsername?: string;
  accountAnalysisRunning?: boolean;
  /** The game left open on an earlier visit, to come back to. */
  snapshot?: GameAnalysisReturnSnapshot | null;
  onSnapshot?: (snapshot: GameAnalysisReturnSnapshot | null) => void;
  memory?: SimilarMemory;
  active?: boolean;
  onNavigateImport?: (timeControls?: string[]) => void;
  onRetryAccountLoad?: () => void;
  /** The session just expired: its banner already offers "Sign in". */
  sessionExpired?: boolean;
}

interface OpenGame {
  gameId: string;
  restore?: Partial<GameAnalysisReturnSnapshot>;
  startOnOpen?: boolean;
  startIfNotAnalysed?: boolean;
  /** A new visit of the same game starts the page fresh. */
  visit: number;
}

let visits = 0;

/** A link in the address wins over the game left open: it is what was just asked for. */
function openFrom(hash: string, left: GameAnalysisReturnSnapshot | null | undefined, selector?: string): OpenGame | null {
  const link = readGameLink(hash);
  const snapshot = selector && left?.owner && left.owner !== selector ? null : left;
  if (link) {
    const restore = snapshot?.gameId === link.gameId ? snapshot : undefined;
    return {
      gameId: link.gameId,
      restore: { ...restore, plyNumber: link.plyNumber ?? restore?.plyNumber },
      // "Analyze" on a link counts as pressing it, for a game never analysed (flowchart 3.4). The address the page
      // wrote itself, met again after a reload, is not a press.
      startIfNotAnalysed: !restore && window.history.state?.ownGame !== link.gameId,
      visit: ++visits,
    };
  }
  return snapshot?.gameId ? { gameId: snapshot.gameId, restore: snapshot, visit: ++visits } : null;
}

/** My Games: the list of imported games, or the one open on the analysis page. */
export const GameAnalysisView: React.FC<GameAnalysisViewProps> = (props) => {
  const { sessionStatus, accountStatus, accountId, guestUsername, snapshot, onSnapshot, active = true } = props;
  const [ownMemory] = useState(createSimilarMemory);
  const memory = props.memory ?? ownMemory;
  const guest = sessionStatus === 'unauthenticated' ? guestUsername : undefined;
  const selector = accountId ?? guest;
  const [open, setOpen] = useState<OpenGame | null>(() => openFrom(window.location.hash, snapshot, selector));
  const [category, setCategory] = useState<GameTimeControlCategory>('ALL');
  const remember = useCallback(
    (left: GameAnalysisReturnSnapshot) => onSnapshot?.({ ...left, owner: selector }),
    [onSnapshot, selector]
  );

  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  useEffect(() => {
    // A link followed while the page is mounted (an "Analyze" link on another page).
    const onHashChange = () => {
      const link = readGameLink(window.location.hash);
      if (link && link.gameId !== openRef.current?.gameId) setOpen(openFrom(window.location.hash, null));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // One account's open game is never shown under another.
  const selectorRef = useRef(selector);
  useEffect(() => {
    if (!selector) return;
    if (selectorRef.current && selectorRef.current !== selector) {
      setOpen(null);
      onSnapshot?.(null);
      if (readGameLink(window.location.hash)) window.history.replaceState(window.history.state, '', '#game-analysis');
    }
    selectorRef.current = selector;
  }, [selector, onSnapshot]);

  if (sessionStatus === 'loading' || accountStatus === 'loading') return <StatusBanner variant="loading" message="Loading games…" />;
  if (accountStatus === 'error') {
    return <StatusBanner variant="error" message="We couldn't load your games." action={{ label: 'Retry', onClick: props.onRetryAccountLoad }} />;
  }
  if (!selector) {
    return (
      <AccountNeeded
        signedOut={sessionStatus === 'unauthenticated'}
        signInOffered={props.sessionExpired}
        tab="game-analysis"
        onGoToImport={() => props.onNavigateImport?.()}
      />
    );
  }

  const requestSimilar = (gameId: string) => memory.levels.set(gameId, similarPrefsStore.getSnapshot().level);

  if (!open) {
    return (
      <MyGamesList
        key={selector}
        accountId={accountId}
        guestUsername={accountId ? undefined : guest}
        username={props.accountUsername ?? guest}
        accountAnalysisRunning={props.accountAnalysisRunning}
        category={category}
        onSelectCategory={setCategory}
        onOpen={(gameId, start) => setOpen({ gameId, startOnOpen: start, visit: ++visits })}
        onAnalyzeRequested={requestSimilar}
        onNavigateImport={props.onNavigateImport}
      />
    );
  }

  return (
    <GameAnalysisPage
      key={`${selector} ${open.visit}`}
      gameId={open.gameId}
      restore={open.restore}
      startOnOpen={open.startOnOpen}
      startIfNotAnalysed={open.startIfNotAnalysed}
      accountId={accountId}
      guestUsername={accountId ? undefined : guest}
      username={props.accountUsername ?? guest}
      ready
      memory={memory}
      active={active}
      onSnapshot={remember}
      onBack={() => {
        setOpen(null);
        onSnapshot?.(null);
        window.history.replaceState(window.history.state, '', '#game-analysis');
      }}
      onPracticeMistake={props.onPracticeMistake}
      onPracticeSimilarPosition={props.onPracticeSimilarPosition}
      onFindSimilar={props.onFindSimilar}
    />
  );
};
