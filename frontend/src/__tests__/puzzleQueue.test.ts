import { describe, expect, it } from 'vitest';
import type { Puzzle, PuzzleWeakness } from '@/types/puzzle';
import { nextWeakness, previousWeakness, queueLabel, requeue, resumeIndex, runAt, slotOf } from '@/utils/puzzleQueue';

const weakness = (clusterId: string, extra: Partial<PuzzleWeakness> = {}): PuzzleWeakness => ({
  clusterId, clusterType: 'DYNAMIC', rank: 1, criticality: 'BLUNDER', puzzleCount: 2, indexInWeakness: 1, ...extra,
});
const puzzle = (puzzleId: string, clusterId?: string): Puzzle => ({
  puzzleId, fen: '', playerColor: 'WHITE', targetMove: '', openingTitle: '', acceptableMoves: [], movesPlayed: [],
  priority: 0, timesReached: 1, mistakeCount: 1, mistakeRate: 100, ...(clusterId ? { weakness: weakness(clusterId) } : {}),
});
const QUEUE = [puzzle('a', 'one'), puzzle('b', 'one'), puzzle('c', 'two'), puzzle('d', 'three')];
const ids = (items: Puzzle[]) => items.map((p) => p.puzzleId).join('');

describe('weakness runs', () => {
  it('finds the run of an item and the first items of its neighbours', () => {
    expect(runAt(QUEUE, 1)).toEqual([0, 2]);
    expect(nextWeakness(QUEUE, 1)).toBe(2);
    expect(previousWeakness(QUEUE, 3)).toBe(2);
    expect(previousWeakness(QUEUE, 2)).toBe(0);
    expect(previousWeakness(QUEUE, 1)).toBeNull();
    expect(nextWeakness(QUEUE, 3)).toBeNull();
  });

  it('treats a list without weaknesses as one run', () => {
    expect(runAt([puzzle('a'), puzzle('b')], 0)).toEqual([0, 2]);
  });
});

describe('requeue', () => {
  it('puts a missed puzzle at the end of its weakness and keeps the open one open', () => {
    const next = requeue(QUEUE, QUEUE[0], 0)!;
    expect(ids(next.items)).toBe('abacd');
    expect(next.index).toBe(0);
  });

  it('adds nothing while a copy is already waiting, and adds again when the returned copy is missed', () => {
    const once = requeue(QUEUE, QUEUE[0], 0)!;
    expect(requeue(once.items, once.items[0], 0)).toBeNull();
    const again = requeue(once.items, once.items[2], 2)!;
    expect(ids(again.items)).toBe('abaacd');
  });

  it('keeps the open item open when a late verdict is for a weakness already left', () => {
    const next = requeue(QUEUE, QUEUE[0], 2)!;
    expect(next.index).toBe(3);
    expect(next.items[next.index]).toBe(QUEUE[2]);
  });

  it('drops a verdict from a queue that has been replaced', () => {
    expect(requeue(QUEUE, puzzle('a', 'one'), 0)).toBeNull();
  });
});

describe('label and resume', () => {
  it('names the weakness, its rank and criticality, and leaves out a missing criticality', () => {
    expect(queueLabel(QUEUE, 0)).toBe('Puzzle 1 of 2 · Dynamic weakness 1 · Blunder');
    const noBand = [{ ...QUEUE[0], weakness: weakness('one', { clusterType: 'STRUCTURAL', criticality: null }) }];
    expect(queueLabel(noBand, 0)).toBe('Puzzle 1 of 2 · Structural weakness 1');
  });

  it('counts a position in the list when there is no weakness', () => {
    expect(queueLabel([puzzle('a'), puzzle('b')], 1)).toBe('Puzzle 2 of 2');
  });

  it('resumes the saved weakness slot, then the same puzzle elsewhere, then the top', () => {
    const shared = [puzzle('x', 'one'), puzzle('s', 'one'), puzzle('s', 'two')];
    expect(resumeIndex(shared, slotOf(shared[2]))).toBe(2);
    expect(resumeIndex(shared, 's rebuilt-cluster')).toBe(1);
    expect(resumeIndex(shared, 'x')).toBe(0);
    expect(resumeIndex(shared, 'gone one')).toBe(0);
    expect(resumeIndex(shared, null)).toBe(0);
  });
});
