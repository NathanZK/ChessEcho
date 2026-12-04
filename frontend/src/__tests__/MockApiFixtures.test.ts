import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MOCK_GAME,
  DEFAULT_MOCK_GAME_ANALYSIS,
  DEFAULT_MOCK_PUZZLE_WEAKNESS,
  DEFAULT_MOCK_RECURRING_WEAKNESS,
} from '../../journeys/fixtures/mockApi';

/*
 * Drift guard for the journey mocks (whole-app review R11, finding F176).
 *
 * The journeys run on a mocked API and, for the four happy paths, on the real backend. The happy paths only prove
 * the mock matches the real contract for the fields they read. This test checks every field of the main fixtures
 * against the backend's own DTOs, listed in docs/generated/rest-api.md (generated from the Kotlin source and already
 * gated against drift by docs.yml): a fixture field the DTO does not have fails here, unless it is listed as
 * PROVISIONAL with the backend issue that is expected to add it, or as RETIRED with the frontend issue that is
 * expected to remove it.
 *
 * A fixture field that means something different from the backend's is not caught by this test; see the happy paths.
 */

const REST_API = path.resolve(__dirname, '../../../docs/generated/rest-api.md');

function dtoProperties(name: string): Set<string> {
  const text = readFileSync(REST_API, 'utf8');
  const start = text.indexOf(`\n### ${name}\n`);
  if (start < 0) throw new Error(`${name} is not in docs/generated/rest-api.md`);
  const next = text.indexOf('\n### ', start + 5);
  const section = text.slice(start, next < 0 ? undefined : next);
  return new Set([...section.matchAll(/^\| `([A-Za-z0-9_]+)` \|/gm)].map((m) => m[1]));
}

/** Fields the fixtures carry that the backend does not send yet, each with the issue expected to add it. */
const PROVISIONAL: Record<string, Record<string, string>> = {
  AnalyzedPlyDto: {
    postMoveFen: '#889',
    hasEvaluation: '#889',
    hasTiming: '#889',
    mistakeSeverity: '#889',
  },
  GameAnalysisResponseDto: {
    analyzedMoves: '#889',
    totalMoves: '#889',
  },
  RecurringWeaknessResponse: {},
  GameDto: {},
};

/** Fields the backend no longer sends that the current screens still read, each with the issue that removes them. */
const RETIRED: Record<string, Record<string, string>> = {
};

function unexplained(dto: string, fixture: Record<string, unknown>): string[] {
  const known = dtoProperties(dto);
  const expected = { ...PROVISIONAL[dto], ...RETIRED[dto] };
  return Object.keys(fixture).filter((key) => !known.has(key) && !(key in expected));
}

describe('journey mocks match the backend DTOs', () => {
  it('a game in the games list', () => {
    expect(unexplained('GameDto', DEFAULT_MOCK_GAME)).toEqual([]);
  });

  it('a game analysis', () => {
    const { plies: _plies, ...analysis } = DEFAULT_MOCK_GAME_ANALYSIS;
    expect(unexplained('GameAnalysisResponseDto', analysis)).toEqual([]);
  });

  it('an analysed move', () => {
    expect(unexplained('AnalyzedPlyDto', DEFAULT_MOCK_GAME_ANALYSIS.plies[0])).toEqual([]);
  });

  it('a recurring weakness', () => {
    expect(unexplained('RecurringWeaknessResponse', DEFAULT_MOCK_RECURRING_WEAKNESS)).toEqual([]);
  });

  it('the weakness a queue puzzle names', () => {
    expect(unexplained('PuzzleWeakness', DEFAULT_MOCK_PUZZLE_WEAKNESS)).toEqual([]);
  });

  it('every PROVISIONAL field is still absent from the backend (remove the entry once the issue lands)', () => {
    for (const [dto, fields] of Object.entries(PROVISIONAL)) {
      const known = dtoProperties(dto);
      for (const field of Object.keys(fields)) {
        expect(known.has(field), `${dto}.${field} is now in the backend: remove it from PROVISIONAL`).toBe(false);
      }
    }
  });
});
