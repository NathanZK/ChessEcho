import type { Puzzle, PuzzleWeakness } from '@/types/puzzle';
import { evaluationLossName, type EvaluationLossSeverity } from '@/utils/severityNames';

/*
 * The practice queue as a flat list in practice order. A weakness is a run of neighbouring items with one cluster
 * id; a list without weaknesses is one run. Items are told apart by identity, so a verdict that arrives for a queue
 * that has since been replaced finds nothing to change.
 */

export const clusterTypeName = (type: PuzzleWeakness['clusterType']) => (type === 'DYNAMIC' ? 'Dynamic' : 'Structural');

const clusterOf = (puzzle: Puzzle | undefined) => puzzle?.weakness?.clusterId ?? '';

/** The first index and the past-the-end index of the weakness holding `index`. */
export function runAt(items: Puzzle[], index: number): [number, number] {
  const cluster = clusterOf(items[index]);
  let start = index;
  while (start > 0 && clusterOf(items[start - 1]) === cluster) start--;
  let end = index + 1;
  while (end < items.length && clusterOf(items[end]) === cluster) end++;
  return [start, end];
}

export function nextWeakness(items: Puzzle[], index: number): number | null {
  const [, end] = runAt(items, index);
  return end < items.length ? end : null;
}

export function previousWeakness(items: Puzzle[], index: number): number | null {
  const [start] = runAt(items, index);
  return start > 0 ? runAt(items, start - 1)[0] : null;
}

/**
 * `missed` again at the end of its weakness, unless it is already waiting there; null when nothing changes.
 * The returned index keeps the item at `openIndex` open.
 */
export function requeue(items: Puzzle[], missed: Puzzle, openIndex: number): { items: Puzzle[]; index: number } | null {
  const at = items.indexOf(missed);
  if (at === -1) return null;
  const [, end] = runAt(items, at);
  if (items.slice(at + 1, end).some((item) => item.puzzleId === missed.puzzleId)) return null;
  return {
    items: [...items.slice(0, end), { ...missed }, ...items.slice(end)],
    index: end <= openIndex ? openIndex + 1 : openIndex,
  };
}

export function queueLabel(items: Puzzle[], index: number): string {
  const weakness = items[index]?.weakness;
  if (!weakness) return `Puzzle ${index + 1} of ${items.length}`;
  return [
    `Puzzle ${weakness.indexInWeakness} of ${weakness.puzzleCount}`,
    `${clusterTypeName(weakness.clusterType)} weakness ${weakness.rank}`,
    evaluationLossName(weakness.criticality as EvaluationLossSeverity),
  ].filter(Boolean).join(' · ');
}

/** What is stored to come back to this item after a reload. */
export const slotOf = (puzzle: Puzzle) => [puzzle.puzzleId, clusterOf(puzzle)].filter(Boolean).join(' ');

/** The saved slot, else the same puzzle under another weakness (a rebuild renames them), else the top. */
export function resumeIndex(items: Puzzle[], saved: string | null): number {
  if (!saved) return 0;
  const exact = items.findIndex((item) => slotOf(item) === saved);
  if (exact !== -1) return exact;
  const [puzzleId] = saved.split(' ');
  return Math.max(0, items.findIndex((item) => item.puzzleId === puzzleId));
}
