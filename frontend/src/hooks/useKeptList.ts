import React, { useState } from 'react';
import { activeTabStore, type TabValue } from '@/utils/browserStores';

export type ListTab = 'weaknesses' | 'weakness-analysis' | 'long-decisions';

export const LIST_TAB_NAMES: Record<ListTab, string> = {
  weaknesses: 'Weakness Library',
  'weakness-analysis': 'Exact-Position Analysis',
  'long-decisions': 'Decision Timing',
};

/**
 * A list page stays mounted while the practice or Similar Positions visit it started is open, so its filters, loaded
 * pages and place survive. Nothing is stored: a reload starts it fresh.
 */
export function useKeptList(activeTab: TabValue, mainRef: React.RefObject<HTMLElement | null>) {
  const scrollRef = React.useRef<{ tab: ListTab; top: number } | null>(null);
  const [keptList, setKeptList] = useState<ListTab | null>(null);
  const [similarLink, setSimilarLink] = useState<{ fen: string; from: ListTab } | null>(null);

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

  const findSimilar = (from: ListTab, fen: string) => {
    keepList(from);
    setSimilarLink({ fen, from });
    // Similar Positions opens at its top, where its way back is.
    if (mainRef.current) mainRef.current.scrollTop = 0;
    activeTabStore.set('similar-positions');
    window.history.pushState(null, '', `#similar-positions?${new URLSearchParams({ fen })}`);
  };

  const endSimilarVisit = React.useCallback(() => setSimilarLink(null), []);

  const release = React.useCallback(() => {
    setKeptList(null);
    setSimilarLink(null);
  }, []);

  const reset = React.useCallback(() => {
    release();
    scrollRef.current = null;
  }, [release]);

  return { keptList, similarLink, rememberScroll, keepList, findSimilar, endSimilarVisit, release, reset };
}
