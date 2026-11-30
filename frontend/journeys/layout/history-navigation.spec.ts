import { test, expect } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_PUZZLE, DEFAULT_MOCK_WEAKNESS } from '../fixtures/mockApi';

/*
 * The browser Back and Forward buttons (finding F171): moving between tabs adds history entries; starting
 * practice adds one of its own, so one Back returns to the page you came from; a dialog has its own entry, so
 * Back closes it. Tests marked test.fail() fail on purpose; each says what is not built yet. Playwright counts
 * them as passing while they fail and reports them as failures once they pass, which is the signal to remove
 * the marker.
 */

const MOCKS = { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE], weaknesses: [DEFAULT_MOCK_WEAKNESS] };
const heading = (page: import('@playwright/test').Page) => page.locator('main h1:visible, main h2:visible').first();

test.describe('The browser Back and Forward buttons', () => {
  test('Back and Forward step through the tabs', async ({ page }) => {
    await setupJourneyApiMocks(page, MOCKS);
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(heading(page)).toBeVisible();
    await page.getByRole('button', { name: 'Import Games' }).first().click();
    await expect(page).toHaveURL(/#import/);

    await page.goBack();
    await expect(page).toHaveURL(/#weaknesses/);
    await page.goForward();
    await expect(page).toHaveURL(/#import/);
  });

  test('one Back from a practice view returns to the page you came from', async ({ page }) => {
    test.fail(true, 'Not built: practice start adds one history entry and Back exits it (F171)');
    await setupJourneyApiMocks(page, MOCKS);
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^(Practice Position|Practice)$/ }).first().click();
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/#weakness-analysis/);
    await expect(page.locator('[data-testid="practice-board-area"]')).toHaveCount(0);
  });

  test('Back closes the Explore a position dialog and stays on the page', async ({ page }) => {
    test.fail(true, 'Not built: a history entry for dialogs (F171)');
    await setupJourneyApiMocks(page, MOCKS);
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(heading(page)).toBeVisible();
    await page.getByRole('button', { name: /Explore \/ Tools/i }).click();
    await page.getByRole('menuitem', { name: /Explore a position/i }).click();
    const dialog = page.getByRole('dialog', { name: /Explore a position/i });
    await expect(dialog).toBeVisible();

    await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#weaknesses/);
  });
});
