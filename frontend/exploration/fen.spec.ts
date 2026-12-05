import path from 'node:path';
import { expect, test } from '@playwright/test';
import { REAL } from '../journeys/support/journeyEnv';
import { OUT, explore, loadRecording } from './explore';
import type { Lane } from './lanes';
import { replayRunner } from './replay';

/*
 * Criterion 7 (#967): replaying the recorded trace of the FEN defect fails the lane. The trace (fixtures/fen-junk) was
 * recorded by a scripted runner on the real backend: open Explore / Tools > Explore a position…, enter a FEN with
 * trailing junk, Continue. The UI accepts the position, the server rejects it with 400s, and "Retry counts" never
 * clears. Run it with: exploration/run.sh <run-id> fen-junk
 * When the defect is fixed this test fails; the planted equivalent in faults.spec.ts then stands in for it.
 */

const lane: Lane = { id: 'fen-junk', mode: 'route', route: '/#weaknesses', stage: 'connected', seed: 1, operations: [] };

test('fen-junk', async ({ page }) => {
  test.skip(!REAL, 'replays against the real backend (exploration/run.sh)');
  const recorded = loadRecording(path.join(__dirname, 'fixtures', lane.id));
  const runner = replayRunner(recorded.trace);
  const summary = await explore(page, lane, {
    runner,
    budget: recorded.budget,
    dir: path.join(OUT, process.env.RUN_ID ?? 'adhoc', lane.id),
    profile: 'replay',
    replay: { from: 'fixtures/fen-junk', divergences: runner.divergences, byControl: runner.byControl, originalFailures: recorded.failing },
  });
  expect(summary.replay?.ranToEnd, 'the replay ran every burst on a working stack').toBe(true);
  expect(summary.replay?.sameActions, JSON.stringify(summary.replay?.firstDivergence)).toBe(true);
  expect(summary.failureClass).toBe('application');
  expect(summary.failing).toContain('unexpected-4xx 400 GET /api/puzzles/attempt-count');
});
