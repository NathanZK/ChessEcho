import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Issue 834 — Material Symbols render their ligature text (e.g. "rocket_launch"),
 * which leaks into button names unless the icon span is hidden from assistive tech.
 * Scanning source covers icons in every render state (errors, job states, results),
 * not only those visible in a default render.
 */

const COMPONENTS_ROOT = path.resolve(process.cwd(), 'src', 'components');
const ICON_SPAN = /<span\b[^>]*material-symbols-outlined[^>]*>/g;

function collectTsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectTsxFiles(absolute);
    return entry.isFile() && entry.name.endsWith('.tsx') ? [absolute] : [];
  });
}

describe('Material Symbols accessibility', () => {
  it('hides every Material Symbols icon span in components from assistive technology', () => {
    const offenders = collectTsxFiles(COMPONENTS_ROOT).flatMap((file) => {
      const source = fs.readFileSync(file, 'utf8');
      return [...source.matchAll(ICON_SPAN)]
        .filter((match) => !match[0].includes('aria-hidden="true"'))
        .map((match) => {
          const line = source.slice(0, match.index).split('\n').length;
          return `${path.relative(process.cwd(), file)}:${line}`;
        });
    });

    expect(offenders).toEqual([]);
  });
});
