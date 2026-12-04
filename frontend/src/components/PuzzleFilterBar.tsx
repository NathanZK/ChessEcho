import React from 'react';
import { FilterSelect, SideButtons } from '@/components/ExactPositionFilterBar';
import type { PuzzleFilters } from '@/services/api';
import type { ColorFilter, PuzzleTag, PuzzleWeakness } from '@/types/puzzle';

/** The Practice Puzzles page's filters. Page state only: they survive tabs and reset on reload. */
export interface QueueFilters {
  color: ColorFilter;
  type: '' | PuzzleWeakness['clusterType'];
  tag: '' | PuzzleTag | 'BOTH';
  speed: '' | 'RAPID' | 'BLITZ' | 'BULLET';
  minMistakes: number;
}

export const DEFAULT_QUEUE_FILTERS: QueueFilters = { color: 'BOTH', type: '', tag: '', speed: '', minMistakes: 0 };

export const sameFilters = (a: QueueFilters, b: QueueFilters) =>
  (Object.keys(a) as (keyof QueueFilters)[]).every((key) => a[key] === b[key]);

export const isFiltered = (filters: QueueFilters) => !sameFilters(filters, DEFAULT_QUEUE_FILTERS);

export const queryOf = ({ color, type, tag, speed, minMistakes }: QueueFilters): PuzzleFilters => ({
  playerColor: color,
  clusterType: type || undefined,
  tags: tag === 'BOTH' ? ['LOSS', 'DECISION_TIME'] : tag ? [tag] : [],
  timeControl: speed || undefined,
  minMistakeCount: minMistakes,
});

export function PuzzleFilterBar({ value, onChange }: { value: QueueFilters; onChange: (next: QueueFilters) => void }) {
  const change = (part: Partial<QueueFilters>) => onChange({ ...value, ...part });
  return (
    <section role="region" aria-label="Filter puzzles" className="flex flex-wrap items-center gap-2">
      <SideButtons value={value.color} onChange={(color) => change({ color })} />
      <FilterSelect label="Filter by Type" value={value.type} onChange={(type) => change({ type: type as QueueFilters['type'] })}>
        <option value="">Type: All</option>
        <option value="STRUCTURAL">Structural</option>
        <option value="DYNAMIC">Dynamic</option>
      </FilterSelect>
      <FilterSelect label="Filter by Weakness" value={value.tag} onChange={(tag) => change({ tag: tag as QueueFilters['tag'] })}>
        <option value="">Weakness: All</option>
        <option value="LOSS">Loss</option>
        <option value="DECISION_TIME">Decision timing</option>
        <option value="BOTH">Loss and decision timing</option>
      </FilterSelect>
      <FilterSelect label="Filter by Speed" value={value.speed} onChange={(speed) => change({ speed: speed as QueueFilters['speed'] })}>
        <option value="">Speed: All</option>
        <option value="RAPID">Rapid</option>
        <option value="BLITZ">Blitz</option>
        <option value="BULLET">Bullet</option>
      </FilterSelect>
      <FilterSelect label="Filter by Min Mistakes" value={value.minMistakes} onChange={(next) => change({ minMistakes: Number(next) })}>
        <option value={0}>Min mistakes: Any</option>
        <option value={1}>Min mistakes: 1</option>
        <option value={3}>Min mistakes: 3</option>
        <option value={5}>Min mistakes: 5+</option>
      </FilterSelect>
    </section>
  );
}
