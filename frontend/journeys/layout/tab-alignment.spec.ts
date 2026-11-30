import { test, expect, type Page } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_PUZZLE } from '../fixtures/mockApi';

/*
 * Every tab renders inside one shared page container, placed once in app/page.tsx (findings F27, F71, F72):
 * max 1536 px wide with 32 px side padding. The container is marked data-testid="page-container". This checks
 * the container itself instead of hunting for each page's heading, so it holds whatever a page puts inside:
 *   - there is exactly one container, and it sits in the same place on every tab (2 px tolerance);
 *   - each tab's content is inside it (the practice board for Practice Puzzles, the page heading elsewhere).
 * Views must not build their own outer wrapper; src/__tests__/sharedStyleRules.test.ts blocks new ones.
 *
 * Tests marked test.fail() fail on purpose; each says what is not built yet. Playwright counts them as passing
 * while they fail and reports them as failures once they pass, which is the signal to remove the marker.
 */

const VIEWPORT = { width: 1440, height: 900 };
const SIDE_PADDING_PX = 32;
const MAX_WIDTH_PX = 1536;
// Small differences from fonts or rounding are not defects; a page that sits 10 px off is.
const TOLERANCE_PX = 2;
const TABS = ['weaknesses', 'puzzles', 'weakness-analysis', 'long-decisions', 'similar-positions', 'import', 'game-analysis', 'progress'];
// What proves a tab's content rendered: the board for the practice workspace, the page heading elsewhere.
const CONTENT_PROBE: Record<string, string> = {
  puzzles: '[data-testid="practice-board-area"]',
};
const DEFAULT_PROBE = 'main h1:visible, main h2:visible';

async function measure(page: Page, tab: string) {
  await page.goto('about:blank');
  await page.goto(`/#${tab}`, { waitUntil: 'domcontentloaded' });
  const probe = page.locator(CONTENT_PROBE[tab] ?? DEFAULT_PROBE).first();
  await expect(probe).toBeVisible();
  const containers = page.locator('[data-testid="page-container"]');
  expect(await containers.count(), `#${tab} number of page containers`).toBe(1);
  const container = await containers.boundingBox();
  const content = await probe.boundingBox();
  if (!container || !content) throw new Error(`#${tab} is not rendered`);
  return { container, content };
}

test.describe('Tabs share one page container', () => {
  test.use({ viewport: VIEWPORT });

  test('every tab renders inside one container in the same place', async ({ page }) => {
    test.fail(true, 'Not built: one shared page container in app/page.tsx (F27, F71)');
    await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE] });
    const boxes: Record<string, Awaited<ReturnType<typeof measure>>> = {};
    for (const tab of TABS) boxes[tab] = await measure(page, tab);

    const first = boxes[TABS[0]].container;
    for (const tab of TABS) {
      const { container, content } = boxes[tab];
      expect.soft(Math.abs(container.x - first.x), `#${tab} container left edge`).toBeLessThanOrEqual(TOLERANCE_PX);
      expect.soft(Math.abs(container.width - first.width), `#${tab} container width`).toBeLessThanOrEqual(TOLERANCE_PX);
      expect.soft(Math.abs(container.y - first.y), `#${tab} container top`).toBeLessThanOrEqual(TOLERANCE_PX);
      expect.soft(content.x, `#${tab} content starts inside the container`).toBeGreaterThanOrEqual(container.x - TOLERANCE_PX);
      expect.soft(content.x + content.width, `#${tab} content ends inside the container`).toBeLessThanOrEqual(container.x + container.width + TOLERANCE_PX);
    }
  });

  test('the container is at most 1536 px wide with 32 px of side padding', async ({ page }) => {
    test.fail(true, 'Not built: one shared page container in app/page.tsx (F27, F71)');
    await setupJourneyApiMocks(page, { authenticated: true });
    const { container } = await measure(page, 'weaknesses');
    const padding = await page
      .locator('[data-testid="page-container"]')
      .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));

    expect(container.width, 'container width').toBeLessThanOrEqual(MAX_WIDTH_PX + TOLERANCE_PX);
    expect(Math.abs(padding - SIDE_PADDING_PX), 'side padding').toBeLessThanOrEqual(TOLERANCE_PX);
  });

  test("a game's analysis page renders inside the same container", async ({ page }) => {
    test.fail(true, 'Not built: the analysis page inside the shared page container (F54, F100)');
    // 1. Open a game's analysis.
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Analyze/i }).first().click();

    // 2. It sits inside the one container, like the list does, and its board is inside it.
    const containers = page.locator('[data-testid="page-container"]');
    await expect(containers).toHaveCount(1);
    const container = await containers.boundingBox();
    const board = await page.locator('[data-testid="practice-board-area"]').boundingBox();
    if (!container || !board) throw new Error('the analysis page is not rendered');
    expect(board.x, 'board starts inside the container').toBeGreaterThanOrEqual(container.x - TOLERANCE_PX);
    expect(board.x + board.width, 'board ends inside the container').toBeLessThanOrEqual(container.x + container.width + TOLERANCE_PX);
  });
});
