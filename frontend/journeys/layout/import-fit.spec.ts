import { test, expect, type Locator, type Page } from '@playwright/test';
import { setupJourneyApiMocks } from '../fixtures/mockApi';

// Desktop window sizes, from a short laptop window up to a common external display.
const VIEWPORTS = [
  { width: 1024, height: 600 },
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
];

/** True when the element is the topmost thing at its own centre, i.e. not clipped or covered. */
async function hitAtCentre(control: Locator): Promise<boolean> {
  return control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (top === el || el.contains(top));
  });
}

async function openImport(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await setupJourneyApiMocks(page, { authenticated: true });
  await page.goto('/#import');
  // Measure the settled connected layout: the account-loading state is shorter, and fallback fonts change heights.
  await expect(page.getByText(/Connected:/).first()).toBeVisible({ timeout: 10_000 });
  await page.evaluate(() => document.fonts.ready);
}

test.describe('Import view never hides content off-screen', () => {
  for (const { width, height } of VIEWPORTS) {
    test(`title and Start Import are reachable at ${width}x${height}`, async ({ page }) => {
      await openImport(page, width, height);
      const main = page.locator('main');

      // The page title must start inside main's visible box, not above it behind the header.
      const title = page.getByText('Import & Analyze Your Game History').first();
      const [titleBox, mainBox] = [await title.boundingBox(), await main.boundingBox()];
      expect(titleBox && mainBox && titleBox.y >= mainBox.y, 'title starts inside main').toBe(true);
      expect(await hitAtCentre(title), 'title is not clipped or covered').toBe(true);

      // When content overflows, main must be user-scrollable: scripts can scroll overflow:hidden, a mouse wheel cannot.
      const overflowY = await main.evaluate((m) => (m.scrollHeight > m.clientHeight ? getComputedStyle(m).overflowY : 'fits'));
      expect(['fits', 'auto', 'scroll'], 'overflowing main scrolls for the user').toContain(overflowY);

      // The primary action must be reachable: on screen already, or by scrolling main into it.
      const start = page.getByRole('button', { name: /Start Import/i });
      await start.scrollIntoViewIfNeeded();
      expect(await hitAtCentre(start), 'Start Import receives a pointer once scrolled to').toBe(true);
    });
  }

  test('fits without scrolling on a 1440x900 window', async ({ page }) => {
    await openImport(page, 1440, 900);
    const overflow = await page.locator('main').evaluate((m) => m.scrollHeight - m.clientHeight);
    expect(overflow, 'main needs no scrolling').toBeLessThanOrEqual(0);
  });

  test('stays inside the shared page container on a 1920x1080 display', async ({ page }) => {
    test.fail(true, 'Not built: shared page container, 1536 px at most and centred (F27); Import used to fill the window');
    await openImport(page, 1920, 1080);
    const container = await page.locator('[data-testid="page-container"]').boundingBox();
    // 1920 - 1536 leaves 192 px on each side.
    expect(container && container.width, 'container is at most 1536 px wide').toBeLessThanOrEqual(1538);
    expect(container && container.x, 'container is centred, not stretched to the window edge').toBeGreaterThanOrEqual(190);
  });
});
