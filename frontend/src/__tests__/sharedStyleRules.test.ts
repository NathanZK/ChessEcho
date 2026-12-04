import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/*
 * Shared-style ratchet (findings F27, F28, F70, F71). Pages must take their width, type sizes and the data font
 * from the shared place, so a page may not set its own page width (max-w-[1536px], max-w-5xl to max-w-7xl),
 * an arbitrary text size (text-[10px]), the monospace font (font-mono) or a severity name (Blunder, Significant,
 * Critical and so on, which come from one shared definition), its own board import or its own card markup
 * (both come from the shared board card) or a new branch on a practice position's source (the practice view is one
 * view for every entry) itself. The shared page container
 * (app/page.tsx, components/PageContainer.tsx) is the one place allowed to set the width.
 * Today's violations are recorded per file in sharedStyleRules.baseline.json and may only go down: a new
 * violation fails this test. Fixing one never fails it, so cleaning up a file does not need a baseline edit in
 * the same change. When the migration is finished, the baseline is emptied and the rule becomes a plain "no
 * violations" check.
 *
 * To lower the baseline after fixing violations:
 *   UPDATE_STYLE_BASELINE=1 npx vitest run src/__tests__/sharedStyleRules.test.ts
 */

const SRC = path.resolve(__dirname, '..');
const BASELINE = path.join(__dirname, 'sharedStyleRules.baseline.json');
const RULES: Record<string, RegExp> = {
  'font-mono': /\bfont-mono\b/g,
  'arbitrary text size': /\btext-\[\d+(?:\.\d+)?px\]/g,
  // Severity names come from the one shared definition (utils/severityNames.ts), never spelled in a page.
  'severity name': /\b(?:Inaccuracy|Blunder|Moderate|Significant|Severe|Critical|Minor)\b/g,
  // Board cards come from the one shared card (findings F85, F109): a page may not import the board itself or write
  // the card's markup (rounded-2xl border border-outline-variant).
  'own board import': /import\s*\{[^}]*\bChessBoardView\b[^}]*\}\s*from/g,
  'own card markup': /\brounded-2xl border border-outline-variant\b/g,
  // The practice view is one view for every entry (findings F122, F123): a branch on where the position came from
  // (`source === 'long-decision'`, isSimilarPosition and so on) is how entries drifted apart, so none may be added.
  'source branch': /\.source\s*[!=]==\s*'[a-z-]+'|\bis(?:LongDecision|SimilarPosition|SuppliedPosition|WeaknessPlaylist)\b/g,
  // A position typed or pasted goes through the one shared position input (findings F144, F149): a page may not write its
  // own FEN or PGN box.
  'own position input': /\bid=["'](?:position-fen|position-pgn|fen-input)["']/g,
  'own page width': /\bmax-w-(?:\[\d{4,}px\]|[5-7]xl)(?![\w-])/g,
  // A tab's heading is the shared SectionHeader (flowchart 2, #956): a page may not write its own page-sized heading.
  'own page heading': /\b(?:sm|md):text-page\b/g,
};
// The rules that also apply to plain .ts files.
const TS_RULES = new Set(['severity name', 'source branch']);
// Where the page width may be set: the one shared container.
const WIDTH_ALLOWED_IN = new Set(['app/page.tsx', 'components/PageContainer.tsx']);
// Where the board and the card markup may be written: the shared board card and the practice board.
const CARD_ALLOWED_IN = new Set(['components/BoardCard.tsx', 'components/ChessBoardArea.tsx', 'components/ChessBoardView.tsx', 'components/PositionInput.tsx']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [full] : [];
  });
}

function currentCounts(): Record<string, Record<string, number>> {
  const counts: Record<string, Record<string, number>> = {};
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const [rule, pattern] of Object.entries(RULES)) {
      // Plain .ts files hold no markup: only the naming and branching rules apply to them (F79, F82, F122), and the
      // one shared definition of the severity names is exempt.
      if (file.endsWith('.ts') && !TS_RULES.has(rule)) continue;
      if (rule === 'severity name' && path.relative(SRC, file) === 'utils/severityNames.ts') continue;
      if (rule === 'own position input' && file.endsWith('components/PositionInput.tsx')) continue;
      if (rule === 'own page heading' && file.endsWith('components/SectionHeader.tsx')) continue;
      if ((rule === 'own board import' || rule === 'own card markup') && CARD_ALLOWED_IN.has(path.relative(SRC, file))) continue;
      // Dialogs size themselves; only page wrappers are held to the shared container.
      if (rule === 'own page width' && (WIDTH_ALLOWED_IN.has(path.relative(SRC, file)) || /Modal\.tsx$/.test(file))) continue;
      const n = (text.match(pattern) ?? []).length;
      if (n > 0) (counts[path.relative(SRC, file)] ??= {})[rule] = n;
    }
  }
  return counts;
}

describe('pages take type sizes and the data font from the shared place', () => {
  it('has no more violations than the baseline', () => {
    const now = currentCounts();
    if (process.env.UPDATE_STYLE_BASELINE) {
      writeFileSync(BASELINE, JSON.stringify(now, null, 2) + '\n');
    }
    const baseline: Record<string, Record<string, number>> = existsSync(BASELINE)
      ? JSON.parse(readFileSync(BASELINE, 'utf8'))
      : {};
    const problems: string[] = [];
    for (const file of new Set([...Object.keys(now), ...Object.keys(baseline)])) {
      for (const rule of Object.keys(RULES)) {
        const have = now[file]?.[rule] ?? 0;
        const allowed = baseline[file]?.[rule] ?? 0;
        if (have > allowed) problems.push(`${file}: ${have} uses of ${rule}, ${allowed} allowed (use the shared style instead)`);
      }
    }
    expect(problems).toEqual([]);
  });
});
