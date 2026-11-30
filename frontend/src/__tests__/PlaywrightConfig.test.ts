import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The real-backend run is exactly the happy path of the four header tabs (issue #911, finding F176, whole-app
 * review E5). Real mode runs whatever is tagged "@real" (frontend/playwright.config.ts), so the scope is only a
 * tag. This pins it: one "@real" describe in each of j01, j02, j04 and j05, each with one test, and none anywhere
 * else. A fifth tagged test, or a failure path in the real run, must be a deliberate change to this file.
 */

const JOURNEYS = path.resolve(__dirname, '../../journeys');

function specFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return specFiles(full);
    return name.endsWith('.spec.ts') ? [full] : [];
  });
}

describe('the real-backend run is the four-tab happy path and nothing else', () => {
  const tagged = specFiles(JOURNEYS)
    .map((file) => ({ file: path.relative(JOURNEYS, file), text: readFileSync(file, 'utf8') }))
    .filter(({ text }) => text.includes('@real'));

  it('is tagged in exactly j01, j02, j04 and j05', () => {
    expect(tagged.map((t) => t.file.split('-')[0]).sort()).toEqual(['j01', 'j02', 'j04', 'j05']);
  });

  it('has one @real describe and one test in each', () => {
    for (const { file, text } of tagged) {
      const describes = [...text.matchAll(/test\.describe\('[^']*@real'/g)];
      expect(describes, `${file} @real describes`).toHaveLength(1);
      const from = describes[0].index!;
      const next = text.indexOf('\ntest.describe(', from + 1);
      const block = text.slice(from, next < 0 ? undefined : next);
      expect([...block.matchAll(/\n  test\(/g)], `${file} @real tests`).toHaveLength(1);
    }
  });
});
