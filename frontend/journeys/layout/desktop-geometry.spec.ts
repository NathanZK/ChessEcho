import { test, expect } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_PUZZLE, DEFAULT_MOCK_WEAKNESS } from '../fixtures/mockApi';

test.describe('Desktop viewport geometry', () => {
  test('at 1440x900 desktop viewport, document root maintains zero unwanted vertical scrollbars across primary views', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    await setupJourneyApiMocks(page, {
      authenticated: true,
      weaknesses: [DEFAULT_MOCK_WEAKNESS],
      puzzles: [DEFAULT_MOCK_PUZZLE],
    });

    const routesToTest = [
      '/#weaknesses',
      '/#puzzles',
      '/#import',
      '/#long-decisions',
      '/#similar-positions',
      '/#game-analysis',
    ];

    for (const route of routesToTest) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });

      // Assert document root has no vertical overflow: scrollHeight <= clientHeight
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return {
          scrollHeight: doc.scrollHeight,
          clientHeight: doc.clientHeight,
          hasVerticalScrollbar: doc.scrollHeight > doc.clientHeight,
        };
      });

      expect(
        overflow.hasVerticalScrollbar,
        `Expected zero vertical scrollbar on route ${route}, but scrollHeight (${overflow.scrollHeight}) > clientHeight (${overflow.clientHeight})`
      ).toBe(false);
    }
  });

  test('layout geometry maintains board-to-sidebar gap <= 24px and sidebar width >= 340px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    await setupJourneyApiMocks(page, {
      authenticated: true,
      puzzles: [DEFAULT_MOCK_PUZZLE],
    });

    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });

    const boardColumn = page.locator('[data-testid="practice-board-column"]');
    const sidebarPanel = page.locator('[data-testid="practice-sidebar-panel"]');

    await expect(boardColumn).toBeVisible();
    await expect(sidebarPanel).toBeVisible();

    const boardColBox = await boardColumn.boundingBox();
    const sidebarBox = await sidebarPanel.boundingBox();

    expect(boardColBox).not.toBeNull();
    expect(sidebarBox).not.toBeNull();

    if (boardColBox && sidebarBox) {
      // Gap between right edge of board column and left edge of sidebar panel
      const gap = sidebarBox.x - (boardColBox.x + boardColBox.width);
      expect(gap).toBeLessThanOrEqual(24);

      // Sidebar panel width >= 340px
      expect(sidebarBox.width).toBeGreaterThanOrEqual(340);
    }
  });
});
