// Run with: node --test scripts/mutation-drift.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { strykerSurvivors, pitestSurvivors, computeDrift, renderMarkdown } from './mutation-drift.mjs';

const stryker = (mutants) => JSON.stringify({ files: { 'src/utils/urlUtils.ts': { mutants } } });
const sm = (id, status, line, replacement) => ({
  id, status, mutatorName: 'EqualityOperator', replacement, location: { start: { line, column: 3 } },
});
const pit = (status, line) => `<mutation detected='false' status='${status}'><sourceFile>Policy.kt</sourceFile>
<mutatedClass>com.chessprobe.service.Policy</mutatedClass><mutatedMethod>score</mutatedMethod>
<lineNumber>${line}</lineNumber><mutator>org.pitest.mutationtest.engine.gregor.mutators.MathMutator</mutator>
<description>Replaced multiplication</description></mutation>`;

const ledger = [{
  type: 'EQUIVALENT', file: 'frontend/src/utils/urlUtils.ts', line: 42, mutator: 'EqualityOperator', semanticProof: 'proof',
}];

test('extracts only survivors from both report formats', () => {
  assert.equal(strykerSurvivors(stryker([sm('1', 'Killed', 1, 'a'), sm('2', 'Survived', 2, 'b')])).length, 1);
  const p = pitestSurvivors(`<mutations>${pit('KILLED', 1)}${pit('SURVIVED', 7)}</mutations>`);
  assert.equal(p.length, 1);
  assert.equal(p[0].line, 7);
});

test('diffs against the baseline and the ledger', () => {
  const previous = {
    stacks: ['stryker', 'pitest'],
    survivors: [...strykerSurvivors(stryker([sm('9', 'Survived', 10, 'x')])), ...pitestSurvivors(pit('SURVIVED', 5))],
  };
  // Ids differ between runs on purpose: keys must not depend on Stryker's per-run ids.
  const current = {
    stacks: ['stryker', 'pitest'],
    survivors: [
      ...strykerSurvivors(stryker([sm('1', 'Survived', 10, 'x'), sm('2', 'Survived', 20, 'y'), sm('3', 'Survived', 42, '!=')])),
      ...pitestSurvivors(pit('KILLED', 5)),
    ],
  };
  const drift = computeDrift(current, previous, ledger);
  assert.deepEqual(drift.newSurvivors.map((s) => s.line), [20]); // line 42 is a verified equivalent, line 10 is old
  assert.deepEqual(drift.newlyKilled.map((s) => s.line), [5]);
  assert.equal(drift.ledgerStatus[0].status, 'still surviving');
  assert.equal(drift.unauditedSurvivors, 2);
  assert.match(renderMarkdown(drift), /Newly introduced survivors .*\(1\)/);
});

test('first run without baseline reports no drift', () => {
  const current = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 3, 'z')])) };
  const drift = computeDrift(current, null, ledger);
  assert.equal(drift.hasBaseline, false);
  assert.equal(drift.newSurvivors.length, 0);
  assert.equal(drift.ledgerStatus[0].status, 'not observed');
  assert.match(renderMarkdown(drift), /No previous baseline/);
});

test('a stack missing from the current run is not reported as newly killed', () => {
  const previous = { stacks: ['pitest'], survivors: pitestSurvivors(pit('SURVIVED', 5)) };
  const drift = computeDrift({ stacks: ['stryker'], survivors: [] }, previous, []);
  assert.equal(drift.newlyKilled.length, 0);
});

test('no-coverage mutants count as unkilled, so untested new code is flagged', () => {
  const s = strykerSurvivors(stryker([sm('1', 'NoCoverage', 4, 'a')]));
  const p = pitestSurvivors(`<mutations>${pit('NO_COVERAGE', 8)}${pit('TIMED_OUT', 9)}</mutations>`);
  assert.deepEqual([...s, ...p].map((m) => m.status), ['NoCoverage', 'NO_COVERAGE']);
  const drift = computeDrift({ stacks: ['stryker', 'pitest'], survivors: [...s, ...p] }, { stacks: ['stryker', 'pitest'], survivors: [] }, []);
  assert.equal(drift.newSurvivors.length, 2);
});

test('a line shift alone is not drift, but a duplicated mutation is', () => {
  const previous = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 10, 'x')])) };
  const shifted = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('7', 'Survived', 25, 'x')])) };
  let drift = computeDrift(shifted, previous, []);
  assert.equal(drift.newSurvivors.length + drift.newlyKilled.length, 0);
  const doubled = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('7', 'Survived', 25, 'x'), sm('8', 'Survived', 40, 'x')])) };
  drift = computeDrift(doubled, previous, []);
  assert.equal(drift.newSurvivors.length, 1);
});

test('a ledger entry with a replacement only hides that exact mutation', () => {
  const entry = { ...ledger[0], replacement: '!=' };
  const current = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 42, '!='), sm('2', 'Survived', 42, '<')])) };
  const drift = computeDrift(current, { stacks: ['stryker'], survivors: [] }, [entry]);
  assert.deepEqual(drift.newSurvivors.map((s) => s.detail), ['<']);
});

test('markdown cells escape backslashes and pipes and stay on one line', () => {
  const current = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 3, 'a\\|b\nc')])) };
  const md = renderMarkdown(computeDrift(current, { stacks: ['stryker'], survivors: [] }, []));
  assert.ok(md.includes('| a\\\\\\|b c |'));
});
