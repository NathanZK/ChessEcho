import { test, expect } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_PUZZLE, DEFAULT_MOCK_WEAKNESS, DEFAULT_MOCK_LONG_DECISION } from '../fixtures/mockApi';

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

  test('coordinate labels follow the size of the board they are on (#810)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupJourneyApiMocks(page, { authenticated: true, longDecisions: [DEFAULT_MOCK_LONG_DECISION] });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    const board = page.getByTestId('board-card-board').first();
    await expect(board.locator('[data-square]')).toHaveCount(64);

    // The library wraps a label in a colour span; the innermost span carries its size.
    const label = board.locator('[data-square] span[style*="position: absolute"]').first();
    const size = await label.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    const square = (await board.locator('[data-square="a1"]').boundingBox())!.width;
    expect(size).toBeLessThanOrEqual(square / 3);
    expect(size).toBeGreaterThanOrEqual(6);
  });
});
