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
});
