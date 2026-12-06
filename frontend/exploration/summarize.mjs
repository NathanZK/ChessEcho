// Prints one line per lane of each run, then replay rates when replay runs are given (#967).
//   node exploration/summarize.mjs <run-id>...
//   node exploration/summarize.mjs --replays <original-run-id> <replay-run-id>...
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const out = process.env.EXPLORATION_OUT ?? path.resolve(import.meta.dirname, '../exploration-results');
const lanes = (run) =>
  existsSync(path.join(out, run))
    ? readdirSync(path.join(out, run)).filter((lane) => existsSync(path.join(out, run, lane, 'summary.json')))
    : [];
const read = (run, lane) => JSON.parse(readFileSync(path.join(out, run, lane, 'summary.json'), 'utf8'));
const sum = (record) => Object.values(record ?? {}).reduce((a, b) => a + b, 0);

function line(s) {
  const ops = Object.entries(s.operations ?? {})
    .filter(([, o]) => o.attempted || o.started)
    .map(([op, o]) => `${op} ${o.attempted}/${o.started}/${o.completed}${o.failed ? ` failed ${o.failed}` : ''}`);
  return [
    `${s.lane} [${s.runner}] ${s.verdict}${s.failureClass ? ` (${s.failureClass})` : ''}`,
    `attempted ${s.attempted} acted ${s.acted} domain ${s.domainActions} writes ${sum(s.writes)} views ${s.views.length} dialogs ${s.dialogs.length} controls ${s.controls.length}`,
    `operations attempted/started/completed: ${ops.join(', ') || 'none'}`,
    ...(s.failing.length ? [`failing: ${s.failing.join(' | ')}`] : []),
    ...(s.reason ? [`reason: ${s.reason}`] : []),
    ...(s.flags.length ? [`flags: ${s.flags.join(' | ')}`] : []),
    ...(s.unrecorded ? [`unrecorded attempts: ${s.unrecorded}`] : []),
    ...(s.replay ? [`replay of ${s.replay.from}: ran to end ${s.replay.ranToEnd ?? 'unknown'}, same actions ${s.replay.sameActions}, same failures ${s.replay.sameFailures}${s.replay.firstDivergence ? `, first divergence at ${s.replay.firstDivergence.index}: ${s.replay.firstDivergence.reason}` : ''}`] : []),
  ].join('\n    ');
}

const args = process.argv.slice(2);
if (args[0] === '--replays') {
  const [original, ...replays] = args.slice(1);
  for (const lane of lanes(original)) {
    const done = replays.filter((r) => existsSync(path.join(out, r, lane, 'summary.json'))).map((r) => read(r, lane));
    const n = done.length;
    // Summaries written before `ranToEnd` existed (revisions up to 5f523d1b) did not check it: shown as unknown.
    const ran = done.every((s) => 'ranToEnd' in (s.replay ?? {})) ? `${done.filter((s) => s.replay.ranToEnd).length}/${n}` : 'unknown';
    const actions = done.filter((s) => s.replay?.sameActions).length;
    const failures = done.filter((s) => s.replay?.sameFailures).length;
    const complete = done.filter((s) => s.replay?.sameActions && s.replay?.sameFailures).length;
    const infra = done.filter((s) => s.failureClass === 'infrastructure').length;
    console.log(
      `${lane}: ran to end ${ran}, same actions ${actions}/${n}, same failures ${failures}/${n}, complete ${complete}/${n}` +
        `${infra ? `, infrastructure ${infra}` : ''}; original ${read(original, lane).failing.join(' | ') || 'no failure'}`
    );
  }
} else {
  for (const run of args) for (const lane of lanes(run)) console.log(`${run}/${line(read(run, lane))}`);
}
