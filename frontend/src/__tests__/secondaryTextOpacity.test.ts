import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// A fraction of the secondary text colour falls under WCAG AA on the dark surfaces (issue #837).
describe('secondary text keeps its full colour', () => {
  it('has no fractional-opacity text-on-surface-variant', () => {
    const src = path.resolve(__dirname, '..');
    const offending = ['app', 'components']
      .flatMap((dir) => readdirSync(path.join(src, dir), { recursive: true, encoding: 'utf8' }).map((name) => path.join(src, dir, name)))
      .filter((file) => file.endsWith('.tsx') && /text-on-surface-variant\//.test(readFileSync(file, 'utf8')));
    expect(offending).toEqual([]);
  });
});
