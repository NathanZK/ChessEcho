#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { buildLedgerIndex } from './eval-mutation-score.mjs';

/**
 * Surviving-mutant drift tracking (#822).
 * Extracts surviving mutants from Stryker JSON / PIT XML, diffs them against the
 * previous run's survivor list and the verified-equivalents ledger, and renders
 * a markdown + JSON delta report.
 */

// Unkilled = survived or never covered by a test; untested new code shows up as NoCoverage, not Survived.
const STRYKER_UNKILLED = new Set(['Survived', 'NoCoverage']);
const PITEST_UNKILLED = new Set(['SURVIVED', 'NO_COVERAGE']);

// Keys omit Stryker's per-run ids and line/column numbers, so an unrelated edit that shifts lines
// does not show up as "new" + "killed". Line is kept for display only.
export function strykerSurvivors(jsonString) {
  const survivors = [];
  for (const [file, fileObj] of Object.entries(JSON.parse(jsonString).files || {})) {
    for (const m of fileObj.mutants || []) {
      if (!STRYKER_UNKILLED.has(m.status)) continue;
      const line = m.location?.start?.line;
      survivors.push({
        stack: 'stryker',
        key: `stryker|${file}|${m.mutatorName}|${m.replacement ?? ''}`,
        status: m.status,
        file,
        line,
        mutator: m.mutatorName,
        detail: m.replacement ?? '',
      });
    }
  }
  return survivors;
}

export function pitestSurvivors(xmlString) {
  const survivors = [];
  const tag = (body, name) => (new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? '').trim();
  for (const [, attrs, body] of xmlString.matchAll(/<mutation\s+([^>]*?)>([\s\S]*?)<\/mutation>/g)) {
    const status = /status=['"]([^'"]+)['"]/.exec(attrs)?.[1];
    if (!PITEST_UNKILLED.has(status)) continue;
    const s = {
      stack: 'pitest',
      status,
      file: tag(body, 'sourceFile'),
      mutatedClass: tag(body, 'mutatedClass'),
      method: tag(body, 'mutatedMethod'),
      line: Number(tag(body, 'lineNumber')),
      mutator: tag(body, 'mutator'),
      detail: tag(body, 'description'),
    };
    s.key = `pitest|${s.mutatedClass}|${s.method}|${s.mutator}|${s.detail}`;
    survivors.push(s);
  }
  return survivors;
}

function ledgerEntryMatches(entry, s) {
  const file = entry.file || entry.mutatedClass;
  const line = Number(entry.line || entry.lineNumber);
  if (!file || !line || line !== s.line) return false;
  if (entry.mutator && entry.mutator !== s.mutator && !s.mutator.endsWith(`.${entry.mutator}`)) return false;
  if (entry.replacement && entry.replacement !== s.detail) return false;
  // Ledger paths may be repo-relative ("frontend/src/...") while Stryker reports frontend-relative paths.
  return [s.file, `frontend/${s.file}`, s.mutatedClass].includes(file);
}

/**
 * current/previous: { stacks: string[], survivors: Survivor[] } ; previous may be null (no baseline).
 * Only stacks present in both runs are diffed, so a failed stack does not look like "everything killed".
 */
export function computeDrift(current, previous, ledger = []) {
  buildLedgerIndex(ledger); // reuse the evaluator's ledger validation
  const isEquivalent = (s) => ledger.some((e) => ledgerEntryMatches(e, s));
  const comparable = previous ? current.stacks.filter((st) => previous.stacks.includes(st)) : [];
  const inScope = (list) => list.filter((s) => comparable.includes(s.stack));
  // Multiset difference: the same mutation can survive in several places of one method/file.
  const minus = (a, b) => {
    const left = new Map();
    for (const s of b) left.set(s.key, (left.get(s.key) || 0) + 1);
    return a.filter((s) => (left.get(s.key) > 0 ? (left.set(s.key, left.get(s.key) - 1), false) : true));
  };
  const prev = inScope(previous?.survivors || []);
  const cur = inScope(current.survivors);

  const newSurvivors = previous ? minus(cur, prev).filter((s) => !isEquivalent(s)) : [];
  const newlyKilled = minus(prev, cur);
  const ledgerStatus = ledger.map((e) => ({
    entry: e.mutantId || `${e.file || e.mutatedClass}:${e.line || e.lineNumber}${e.mutator ? `:${e.mutator}` : ''}`,
    type: e.type,
    status: current.survivors.some((s) => ledgerEntryMatches(e, s)) ? 'still surviving' : 'not observed',
  }));

  return {
    hasBaseline: Boolean(previous),
    comparedStacks: comparable,
    totalSurvivors: current.survivors.length,
    unauditedSurvivors: current.survivors.filter((s) => !isEquivalent(s)).length,
    newSurvivors,
    newlyKilled,
    ledgerStatus,
  };
}

export function renderMarkdown(drift) {
  // Escape backslashes before pipes, and flatten multi-line replacements, so a cell can't break the table.
  const cell = (v) => String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const row = (s) => `| ${s.stack} | \`${s.mutatedClass || s.file}\` | ${s.line} | ${s.status ?? ''} | ${s.mutator} | ${cell(s.detail)} |`;
  const table = (title, items) =>
    [`### ${title} (${items.length})`, '', ...(items.length
      ? ['| Stack | Location | Line | Status | Mutator | Detail |', '|---|---|---|---|---|---|', ...items.map(row)]
      : ['None.']), ''];
  const lines = [
    '## Surviving mutant drift',
    '',
    `Unkilled mutants this run (survived or no coverage): ${drift.totalSurvivors} (${drift.unauditedSurvivors} not in the verified-equivalents ledger). ` +
      'Persistent tracking: [#550](https://github.com/NathanZK/ChessEcho/issues/550).',
    '',
  ];
  if (!drift.hasBaseline) {
    lines.push('No previous baseline found; this run becomes the baseline for the next one.', '');
  } else {
    lines.push(`Compared stacks: ${drift.comparedStacks.join(', ') || 'none'}`, '');
    lines.push(...table('Newly introduced survivors (potential regression)', drift.newSurvivors));
    lines.push(...table('Newly killed mutants (hardening)', drift.newlyKilled));
  }
  lines.push('### Verified-equivalents ledger status', '');
  lines.push(...(drift.ledgerStatus.length
    ? ['| Entry | Type | Status |', '|---|---|---|', ...drift.ledgerStatus.map((l) => `| \`${l.entry}\` | ${l.type} | ${l.status} |`)]
    : ['Ledger is empty.']));
  return `${lines.join('\n')}\n`;
}

function main() {
  const opts = Object.fromEntries(
    process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
      const [k, ...v] = a.slice(2).split('=');
      return [k, v.join('=')];
    })
  );
  if ('help' in opts) {
    console.log(`Usage: node scripts/mutation-drift.mjs --stryker=<mutation.json> --pitest=<mutations.xml>
  --ledger=<verified-equivalents.json> --baseline=<previous survivors.json> --out-dir=<dir>
Missing report or baseline files are tolerated. Writes survivors.json, drift.json and drift.md to --out-dir.`);
    return;
  }
  const read = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const current = { stacks: [], survivors: [] };
  const stryker = read(opts.stryker);
  if (stryker) current.stacks.push('stryker'), current.survivors.push(...strykerSurvivors(stryker));
  const pitest = read(opts.pitest);
  if (pitest) current.stacks.push('pitest'), current.survivors.push(...pitestSurvivors(pitest));
  const baseline = read(opts.baseline);
  const ledger = JSON.parse(read(opts.ledger) ?? '[]');

  const drift = computeDrift(current, baseline ? JSON.parse(baseline) : null, ledger);
  const outDir = opts['out-dir'] || '.';
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'survivors.json'), `${JSON.stringify(current, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'drift.json'), `${JSON.stringify(drift, null, 2)}\n`);
  const md = renderMarkdown(drift);
  fs.writeFileSync(path.join(outDir, 'drift.md'), md);
  console.log(md);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main();
}
