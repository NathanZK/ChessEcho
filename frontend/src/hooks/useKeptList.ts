import React, { useState } from 'react';
import { activeTabStore, type TabValue } from '@/utils/browserStores';
import { TAB_NAMES } from '@/utils/tabNames';

export type ListTab = 'weaknesses' | 'weakness-analysis' | 'long-decisions' | 'game-analysis';

/**
 * A list page stays mounted while the practice or Similar Positions visit it started is open, so its filters, loaded
 * pages and place survive. Nothing is stored: a reload starts it fresh.
 */
export function useKeptList(activeTab: TabValue, mainRef: React.RefObject<HTMLElement | null>) {
  const scrollRef = React.useRef<{ tab: ListTab; top: number } | null>(null);
  const [keptList, setKeptList] = useState<ListTab | null>(null);
  // The pages practice was started from stay mounted too, so going back finds them as they were left.
  const [practiceOpeners, setPracticeOpeners] = useState<TabValue[]>([]);
  const keepOpener = React.useCallback((tab: TabValue) => {
    setPracticeOpeners((tabs) => (tabs.includes(tab) ? tabs : [...tabs, tab]));
  }, []);
  /** The position Similar Positions was asked about, and the page that asked: its one way back. */
  const [similarLink, setSimilarLink] = useState<{ fen: string; excludeGameId?: string; from: ListTab | 'puzzles'; visit: number } | null>(null);

  // Restore the list's scroll offset when returning to it.
  React.useLayoutEffect(() => {
    if (activeTab === 'puzzles' || activeTab === 'similar-positions') return;
    const saved = scrollRef.current;
    scrollRef.current = null;
    if (saved?.tab === activeTab && mainRef.current) {
      mainRef.current.scrollTop = saved.top;
    }
  }, [activeTab, mainRef]);

  const rememberScroll = (tab: ListTab, top: number = mainRef.current?.scrollTop ?? 0) => {
    scrollRef.current = { tab, top };
  };

  const keepList = (tab: ListTab) => {
    rememberScroll(tab);
    setKeptList(tab);
  };

  const findSimilar = (from: ListTab | 'puzzles', fen: string, excludeGameId?: string) => {
    // The practice view keeps its own state, so only a list page needs holding; a list already held stays held.
    if (from !== 'puzzles') keepList(from);
    const link = { fen, excludeGameId, from, visit: Date.now() };
    setSimilarLink(link);
    // Similar Positions opens at its top, where its way back is.
    if (mainRef.current) mainRef.current.scrollTop = 0;
    activeTabStore.set('similar-positions');
    // The entry remembers who asked, so going back to it later shows that page's way back again.
    const query = new URLSearchParams({ fen, ...(excludeGameId ? { excludeGameId } : {}) });
    window.history.pushState({ similarLink: link }, '', `#similar-positions?${query}`);
  };

  React.useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const link = (event.state as { similarLink?: typeof similarLink } | null)?.similarLink;
      if (link) setSimilarLink(link);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const endSimilarVisit = React.useCallback(() => setSimilarLink(null), []);

  const release = React.useCallback(() => {
    setPracticeOpeners([]);
    setKeptList(null);
    setSimilarLink(null);
  }, []);

  const reset = React.useCallback(() => {
    release();
    scrollRef.current = null;
  }, [release]);

  const similarBackLabel = similarLink && `Back to ${TAB_NAMES[similarLink.from]}`;

  return { keptList, practiceOpeners, keepOpener, similarLink, similarBackLabel, rememberScroll, keepList, findSimilar, endSimilarVisit, release, reset };
}
