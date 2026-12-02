import { test, expect, type Page } from '@playwright/test';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_PUZZLE,
  DEFAULT_MOCK_WEAKNESS,
  DEFAULT_MOCK_LONG_DECISION,
  DEFAULT_MOCK_RECURRING_WEAKNESS,
  DEFAULT_MOCK_CLUSTER_POSITION,
} from '../fixtures/mockApi';

/*
 * Rules that hold on every tab, checked from one list of tabs (findings F28, F29, F58):
 *   - no page names the engine (Stockfish);
 *   - text uses only the five sizes of the type scale (11, 13, 14, 18, 24 px);
 *   - fonts are bundled with the app, with no request to Google Fonts.
 *   - monospace appears only on data (moves, evaluations, FENs, timers); everything else is the sans font.
 *     Data values carry the shared data style, which marks them with data-mono (attribute name proposed).
 *
 * Tests marked test.fail() fail on purpose; each says what is not built yet. Playwright counts them as passing
 * while they fail and reports them as failures once they pass, which is the signal to remove the marker.
 */

const VIEWPORT = { width: 1440, height: 900 };
const TABS = ['weaknesses', 'puzzles', 'game-analysis', 'import', 'weakness-analysis', 'long-decisions', 'similar-positions', 'progress'];
const TYPE_SCALE_PX = [11, 13, 14, 18, 24];
const MOCKS = {
  authenticated: true,
  puzzles: [DEFAULT_MOCK_PUZZLE],
  weaknesses: [DEFAULT_MOCK_WEAKNESS],
  longDecisions: [DEFAULT_MOCK_LONG_DECISION],
  recurringWeaknesses: [DEFAULT_MOCK_RECURRING_WEAKNESS],
  clusterPositions: [DEFAULT_MOCK_CLUSTER_POSITION],
};

async function openTab(page: Page, tab: string) {
  await page.goto('about:blank');
  await page.goto(`/#${tab}`, { waitUntil: 'domcontentloaded' });
  // Wait for the page's own heading rather than for the network to go quiet, which Google Fonts can delay.
  await expect(page.locator('main').locator('h1:visible, h2:visible').first()).toBeVisible();
}

test.describe('Every tab follows the shared copy and type rules', () => {
  test.use({ viewport: VIEWPORT });

  test('no tab names the engine', async ({ page }) => {
    test.fail(true, 'Not built: engine name removed from every page (F58)');
    await setupJourneyApiMocks(page, MOCKS);
    for (const tab of TABS) {
      await openTab(page, tab);
      expect.soft(await page.locator('body').innerText(), `#${tab}`).not.toMatch(/Stockfish/i);
    }
  });

  test('no tab uses the old evaluation-loss names', async ({ page }) => {
    test.fail(true, 'Not built: Inaccuracy / Mistake / Blunder names everywhere (F78, F79)');
    await setupJourneyApiMocks(page, MOCKS);
    for (const tab of TABS) {
      await openTab(page, tab);
      // The loss bands are Inaccuracy, Mistake and Blunder everywhere (F78, F79); these names are retired.
      expect.soft(await page.locator('body').innerText(), `#${tab}`).not.toMatch(/\b(Strict|Moderate|Standard|Severe)\b/);
    }
  });

  test('text on every tab uses only the five sizes of the type scale', async ({ page }) => {
    test.fail(true, 'Not built: five-step type scale on every tab (F28)');
    await setupJourneyApiMocks(page, MOCKS);
    for (const tab of TABS) {
      await openTab(page, tab);
      const sizes = await page.evaluate(() => {
        const found = new Set<number>();
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *'))) {
          if (el.classList.contains('material-symbols-outlined') || el.closest('svg, canvas, [data-square]')) continue;
          const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim());
          const box = el.getBoundingClientRect();
          if (!ownText || box.width === 0 || box.height === 0) continue;
          found.add(parseFloat(getComputedStyle(el).fontSize));
        }
        return Array.from(found).sort((a, b) => a - b);
      });
      // Half a pixel of rounding is allowed.
      const outside = sizes.filter((s) => !TYPE_SCALE_PX.some((allowed) => Math.abs(allowed - s) <= 0.5));
      expect.soft(outside, `#${tab} sizes outside the scale`).toEqual([]);
    }
  });

  test('monospace appears only on data values', async ({ page }) => {
    test.fail(true, 'Not built: sans font for normal text and a shared "data" style for monospace (F70, F71)');
    await setupJourneyApiMocks(page, MOCKS);
    for (const tab of TABS) {
      await openTab(page, tab);
      const strays = await page.evaluate(() => {
        const found: string[] = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *'))) {
          if (el.classList.contains('material-symbols-outlined')) continue;
          const ownText = Array.from(el.childNodes)
            .filter((n) => n.nodeType === 3)
            .map((n) => (n.textContent ?? '').trim())
            .join(' ')
            .trim();
          if (!ownText || el.getBoundingClientRect().width === 0) continue;
          if (/mono/i.test(getComputedStyle(el).fontFamily) && !el.closest('[data-mono]')) found.push(ownText.slice(0, 40));
        }
        return found;
      });
      expect.soft(strays, `#${tab} text in monospace that is not data`).toEqual([]);
    }
  });

  test('fonts load from the app, not from Google Fonts', async ({ page }) => {
    test.fail(true, 'Not built: fonts bundled with next/font (F29)');
    const external: string[] = [];
    page.on('request', (request) => {
      if (/fonts\.(googleapis|gstatic)\.com/.test(request.url())) external.push(request.url());
    });
    await setupJourneyApiMocks(page, MOCKS);
    for (const tab of TABS) await openTab(page, tab);
    expect(external, 'requests to Google Fonts').toEqual([]);
  });
});
