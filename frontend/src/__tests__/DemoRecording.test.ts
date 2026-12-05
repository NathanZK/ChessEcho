import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';

import { recording } from '@/demo/data/recording';
import { demoKey } from '@/demo/routes';
import { SAMPLE_POSITIONS } from '@/utils/positionImport';

/*
 * Checks the committed demo recording (#890) against what the demo's pages can ask for: every position a page can
 * open in practice has a verdict for every legal first move, and every position a page offers "Find similar positions"
 * on has an answer for both search types.
 */

const keyOf = (path: string, params: Record<string, string>) =>
  demoKey(`/api${path}?${new URLSearchParams(params)}`)?.key ?? '';

/** Each position a page can open in practice, with the game its board's similar search leaves out. */
const practice: Array<[string, string?]> = [
  ...recording.puzzles.bodies.flat().map((puzzle): [string] => [puzzle.fen]),
  ...recording.clusterPositions.bodies.flatMap((page) => page.positions.filter((p) => p.targetMove).map((p): [string] => [p.fen])),
  ...recording.weaknesses.bodies.flat().map((row): [string] => [row.fen]),
  ...recording.longDecisions.bodies.flatMap((page) => page.content.map((entry): [string, string?] => [entry.fen, entry.gameId])),
  ...recording.similar.bodies.flatMap((answer) => answer.results.map((result): [string] => [result.fen])),
  ...recording.gameAnalysis.bodies.flatMap((analysis) => analysis.plies.map((ply): [string, string] => [ply.preMoveFen, analysis.gameId])),
  ...recording.practicedPositions.bodies.flatMap((page) => page.positions.map((position): [string] => [position.fen])),
];

/** Every position a page offers "Find similar positions" on before a move is played, with the game it leaves out. */
const offered: Array<[string, string?]> = [
  ...practice,
  ...SAMPLE_POSITIONS.map((sample): [string] => [sample.fen]),
  ...recording.clusterPositions.bodies.flatMap((page) => page.positions.map((p): [string] => [p.fen])),
];

describe('the demo recording', () => {
  it('fills every in-scope page', () => {
    const types = recording.recurringWeaknesses.bodies.flat().map((cluster) => cluster.clusterType);
    expect(types.filter((type) => type === 'STRUCTURAL').length).toBeGreaterThanOrEqual(2);
    expect(types.filter((type) => type === 'DYNAMIC').length).toBeGreaterThanOrEqual(2);
    expect(recording.puzzles.bodies.flat().length).toBeGreaterThan(0);
    expect(recording.gameAnalysis.bodies.length).toBeGreaterThan(0);
    const timed = new Set(recording.longDecisions.bodies.flatMap((page) => page.content.map((entry) => entry.id)));
    expect(timed.size).toBeGreaterThanOrEqual(2);
    expect(recording.similar.bodies.flatMap((answer) => answer.results).length).toBeGreaterThan(0);
    expect(recording.practicedPositions.bodies.flatMap((page) => page.positions).length).toBeGreaterThan(0);
  });

  it('has a verdict for every legal first move of every position a page can open in practice', () => {
    const recorded = new Set(recording.evaluateMove.keys);
    const missing = [...new Set(practice.map(([fen]) => fen))].flatMap((fen) =>
      new Chess(fen).moves()
        .map((move) => keyOf('/puzzles/evaluate-move', { fen, move }))
        .filter((key) => !recorded.has(key))
    );
    expect(missing).toEqual([]);
  });

  it('answers Similar Positions by both search types on every position a page offers it on', () => {
    const recorded = new Set(recording.similar.keys);
    const missing = offered.flatMap(([fen, excludeGameId]) => {
      const left: Record<string, string> = excludeGameId ? { excludeGameId } : {};
      return [
        keyOf('/positions/similar', { fen, mode: 'STRUCTURAL', includeQueryPosition: 'true', ...left }),
        keyOf('/positions/similar', { fen, mode: 'STRUCTURAL', ...left }),
        keyOf('/positions/similar', { fen, mode: 'DYNAMIC', includeQueryPosition: 'true', ...left }),
        keyOf('/positions/similar', { fen, mode: 'DYNAMIC', ...left }),
      ].filter((key) => !recorded.has(key));
    });
    expect(missing).toEqual([]);
  });

  it('carries no Chess.com link, local address, cookie or local path', () => {
    const text = JSON.stringify(recording);
    expect(text).not.toMatch(/chess\.com\//i);
    expect(text).not.toMatch(/localhost|127\.0\.0\.1|host\.docker\.internal/);
    expect(text).not.toMatch(/XSRF|CHESSPROBE_SESSION|set-cookie/i);
    expect(text).not.toMatch(/\/Users\//);
  });
});
