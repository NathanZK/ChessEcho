import path from 'node:path';
import { expect, test } from '@playwright/test';
import { OUT, explore, loadRecording, type Options } from './explore';
import { gremlinsRunner } from './gremlins';
import { LANES } from './lanes';
import { replayRunner } from './replay';

// One test per lane. Run through exploration/run.sh, which gives every lane a fresh stack (see README.md).
const RUN = process.env.RUN_ID ?? 'adhoc';
const PROFILE = process.env.PROFILE ?? 'controls';
const BUDGET = Number(process.env.ACTIONS ?? 150);
/** A run id: replay that run's recorded trace of the lane instead of exploring. */
const REPLAY_FROM = process.env.REPLAY_FROM;

for (const lane of LANES) {
  test(lane.id, async ({ page }) => {
    const dir = path.join(OUT, RUN, lane.id);
    let options: Options = { runner: gremlinsRunner(PROFILE), budget: BUDGET, dir, profile: PROFILE };
    if (REPLAY_FROM) {
      const recorded = loadRecording(path.join(OUT, REPLAY_FROM, lane.id));
      const runner = replayRunner(recorded.trace);
      options = { runner, budget: recorded.budget, dir, profile: PROFILE, replay: { from: REPLAY_FROM, divergences: runner.divergences, byControl: runner.byControl, originalFailures: recorded.failing } };
    }
    const summary = await explore(page, lane, options);
    test.info().annotations.push({ type: 'summary', description: path.join(dir, 'summary.json') });
    expect(summary.failureClass, `${summary.failureClass} failure: ${summary.reason ?? summary.failing.join('\n')}`).toBeUndefined();
  });
}
