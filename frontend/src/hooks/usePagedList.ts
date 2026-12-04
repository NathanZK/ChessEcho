import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface PageResult<T> {
  rows: T[];
  hasMore: boolean;
}

interface State<T> {
  key: object | null;
  rows: T[];
  nextPage: number;
  hasMore: boolean;
  failed: boolean;
  more: 'idle' | 'loading' | 'failed';
}

const EMPTY = { key: null, rows: [], nextPage: 1, hasMore: false, failed: false, more: 'idle' as const };

type Query<T> = { fetchPage: ((page: number) => Promise<PageResult<T>>) | null };

/**
 * Re-reads every loaded page and swaps the rows in place, for figures that change while the list is on screen.
 * `false` when the list is busy or not loaded, so nothing was asked.
 */
function useRefresh<T>(
  query: Query<T> | null,
  loadedPages: number,
  idOf: (row: T) => string,
  { queryRef, busyRef, setState }: {
    queryRef: React.RefObject<object>;
    busyRef: React.RefObject<object | null>;
    setState: React.Dispatch<React.SetStateAction<State<T>>>;
  }
) {
  return useCallback(() => {
    const fetch = query?.fetchPage;
    if (!query || !fetch || busyRef.current === query) return false;
    busyRef.current = query;
    Promise.all(Array.from({ length: loadedPages }, (_, page) => fetch(page))).then(
      (results) => {
        if (busyRef.current === query) busyRef.current = null;
        if (queryRef.current !== query) return;
        const rows = [...new Map(results.flatMap((result) => result.rows).map((row) => [idOf(row), row])).values()];
        setState((previous) => ({ ...previous, rows, hasMore: results[results.length - 1].hasMore, failed: false }));
      },
      (error: unknown) => {
        console.error('Failed to refresh the list:', error);
        if (busyRef.current === query) busyRef.current = null;
      }
    );
    return true;
  }, [query, loadedPages, idOf, queryRef, busyRef, setState]);
}

/**
 * Pages of one query. A new `fetchPage` identity is a new query: its rows replace the old ones, and a page of an old
 * query that arrives late is dropped. `null` means there is nothing to ask for. Memoize `fetchPage`.
 */
export function usePagedList<T>(fetchPage: ((page: number) => Promise<PageResult<T>>) | null, idOf: (row: T) => string) {
  const [token, setToken] = useState(0);
  const [state, setState] = useState<State<T>>(EMPTY);
  const query = useMemo(() => ({ fetchPage, token }), [fetchPage, token]);
  const queryRef = useRef(query);
  const busyRef = useRef<object | null>(null);

  useEffect(() => {
    queryRef.current = query;
    if (!query.fetchPage) return;
    query.fetchPage(0).then(
      (result) => {
        if (queryRef.current === query) setState({ ...EMPTY, key: query, rows: result.rows, hasMore: result.hasMore });
      },
      (error: unknown) => {
        console.error('Failed to load the first page:', error);
        if (queryRef.current === query) setState({ ...EMPTY, key: query, failed: true });
      }
    );
  }, [query]);

  const current = state.key === query;
  const { nextPage, hasMore } = state;

  const loadMore = useCallback(() => {
    if (!current || !hasMore || !query.fetchPage || busyRef.current === query) return;
    busyRef.current = query;
    setState((previous) => ({ ...previous, more: 'loading' }));
    query.fetchPage(nextPage).then(
      (result) => {
        if (busyRef.current === query) busyRef.current = null;
        if (queryRef.current !== query) return;
        setState((previous) => {
          const seen = new Set(previous.rows.map(idOf));
          const added = result.rows.filter((row) => !seen.has(idOf(row)));
          return { ...previous, rows: [...previous.rows, ...added], nextPage: nextPage + 1, hasMore: result.hasMore, more: 'idle' };
        });
      },
      (error: unknown) => {
        console.error('Failed to load more:', error);
        if (busyRef.current === query) busyRef.current = null;
        if (queryRef.current === query) setState((previous) => ({ ...previous, more: 'failed' }));
      }
    );
  }, [current, hasMore, nextPage, query, idOf]);

  const refresh = useRefresh(current ? query : null, nextPage, idOf, { queryRef, busyRef, setState });

  return {
    rows: current ? state.rows : [],
    isLoading: !!fetchPage && !current,
    failed: current && state.failed,
    hasMore: current && state.hasMore,
    isLoadingMore: current && state.more === 'loading',
    loadMoreFailed: current && state.more === 'failed',
    loadMore,
    refresh,
    reload: useCallback(() => setToken((value) => value + 1), []),
  };
}
