import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSimilarMemory, useSimilarPositions, type SimilarMemory } from '../hooks/useSimilarPositions';
import { fetchSimilarPositions, type SimilarPositionsResponse } from '../services/api';

vi.mock('../services/api', () => ({ fetchSimilarPositions: vi.fn() }));

const fetchSimilar = vi.mocked(fetchSimilarPositions);
const answer = (count: number) => ({ results: Array.from({ length: count }, (_, i) => ({ positionId: `p${i}` })) }) as SimilarPositionsResponse;
const prefs = { level: 'MISTAKE', structural: 10, dynamic: 5 } as const;
const flush = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});
const render = (memory: SimilarMemory, props: { gameId?: string; accountId?: string } = {}) =>
  renderHook((p: { gameId: string; accountId: string }) => useSimilarPositions({ ...p, memory, prefs }), {
    initialProps: { gameId: 'g1', accountId: 'a', ...props },
  });

beforeEach(() => {
  fetchSimilar.mockReset();
});

describe('useSimilarPositions', () => {
  it('searches one move at a time, both kinds at their own counts, and says what it found', async () => {
    const release: (() => void)[] = [];
    fetchSimilar.mockImplementation(({ mode }) => new Promise((resolve) => release.push(() => resolve(answer(mode === 'STRUCTURAL' ? 2 : 1)))));
    const { result } = render(createSimilarMemory());
    act(() => result.current.search(['fen-1', 'fen-2']));
    await flush();
    expect(fetchSimilar.mock.calls.map(([params]) => [params.fen, params.mode, params.limit, params.excludeGameId])).toEqual([
      ['fen-1', 'STRUCTURAL', 10, 'g1'],
      ['fen-1', 'DYNAMIC', 5, 'g1'],
    ]);
    expect(result.current.countsFor('fen-1')).toBeNull();
    await act(async () => release.splice(0).forEach((resolve) => resolve()));
    await flush();
    expect(result.current.countsFor('fen-1')).toBe('Structural 2 · Dynamic 1');
    expect(fetchSimilar).toHaveBeenCalledTimes(4);
  });

  it('does not search a found or failed position again, and counts nothing for a failed one', async () => {
    fetchSimilar.mockImplementation(({ mode }) => (mode === 'DYNAMIC' ? Promise.reject(new Error('busy')) : Promise.resolve(answer(1))));
    const { result } = render(createSimilarMemory());
    act(() => result.current.search(['fen-1']));
    await flush();
    act(() => result.current.search(['fen-1']));
    await flush();
    expect(fetchSimilar).toHaveBeenCalledTimes(2);
    expect(result.current.countsFor('fen-1')).toBeNull();
  });

  it('never shows one game\'s or account\'s results for another', async () => {
    fetchSimilar.mockResolvedValue(answer(3));
    const { result, rerender } = render(createSimilarMemory());
    await act(() => result.current.fetchOne('fen-1', 'STRUCTURAL'));
    expect(result.current.resultsFor('fen-1', 'STRUCTURAL')).toHaveLength(3);
    rerender({ gameId: 'g2', accountId: 'a' });
    expect(result.current.resultsFor('fen-1', 'STRUCTURAL')).toBeNull();
    rerender({ gameId: 'g1', accountId: 'b' });
    expect(result.current.resultsFor('fen-1', 'STRUCTURAL')).toBeNull();
  });
});
