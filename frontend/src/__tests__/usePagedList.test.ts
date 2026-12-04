import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { usePagedList, type PageResult } from '../hooks/usePagedList';

const idOf = (row: string) => row;

describe('usePagedList', () => {
  it('drops a later page of an old query that arrives after the query changed', async () => {
    let resolveLate!: (result: PageResult<string>) => void;
    const oldQuery = (page: number) =>
      page === 0
        ? Promise.resolve({ rows: ['old'], hasMore: true })
        : new Promise<PageResult<string>>((resolve) => {
            resolveLate = resolve;
          });
    const newQuery = () => Promise.resolve({ rows: ['new'], hasMore: false });

    const { result, rerender } = renderHook(({ fetchPage }) => usePagedList<string>(fetchPage, idOf), {
      initialProps: { fetchPage: oldQuery as (page: number) => Promise<PageResult<string>> },
    });
    await waitFor(() => expect(result.current.rows).toEqual(['old']));
    act(() => result.current.loadMore());

    rerender({ fetchPage: newQuery });
    await waitFor(() => expect(result.current.rows).toEqual(['new']));
    await act(async () => resolveLate({ rows: ['late'], hasMore: true }));

    expect(result.current.rows).toEqual(['new']);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.isLoadingMore).toBe(false);
  });

  it('refreshes every loaded page in place, without going back to loading', async () => {
    let version = 1;
    const fetchPage = (page: number) => Promise.resolve({ rows: [`v${version}-p${page}`], hasMore: page === 0 });
    const { result } = renderHook(() => usePagedList<string>(fetchPage, idOf));
    await waitFor(() => expect(result.current.rows).toEqual(['v1-p0']));
    await act(async () => result.current.loadMore());
    expect(result.current.rows).toEqual(['v1-p0', 'v1-p1']);

    version = 2;
    act(() => result.current.refresh());
    expect(result.current.isLoading).toBe(false);
    await waitFor(() => expect(result.current.rows).toEqual(['v2-p0', 'v2-p1']));
  });

  it('says when a refresh could not be taken, so the caller can ask again', async () => {
    let release!: () => void;
    let slow = false;
    const fetchPage = () =>
      new Promise<PageResult<string>>((resolve) => {
        const answer = () => resolve({ rows: ['row'], hasMore: false });
        if (slow) release = answer;
        else answer();
      });
    const { result } = renderHook(() => usePagedList<string>(fetchPage, idOf));
    await waitFor(() => expect(result.current.rows).toEqual(['row']));
    slow = true;
    let first = false;
    let second = true;
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
    });
    expect([first, second]).toEqual([true, false]);
    await act(async () => release());
  });
});
