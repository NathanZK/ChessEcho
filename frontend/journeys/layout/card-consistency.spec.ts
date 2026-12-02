import { test, expect, type Page } from '@playwright/test';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_WEAKNESS,
  DEFAULT_MOCK_LONG_DECISION,
  DEFAULT_MOCK_GAME,
  DEFAULT_MOCK_RECURRING_WEAKNESS,
  DEFAULT_MOCK_DYNAMIC_RECURRING_WEAKNESS,
  DEFAULT_MOCK_SIMILAR_POSITION,
} from '../fixtures/mockApi';

/*
 * Every card with a board on it is built from the one shared board card (findings F85, F109): it carries
 * data-testid="board-card", its board data-testid="board-card-board", and it sits in the shared grid. This checks
 * that each page renders its items as board cards, and that the cards look the same across pages (corner radius,
 * padding, a square board), with 2 px of tolerance. src/__tests__/sharedStyleRules.test.ts blocks new pages from
 * importing the board or writing the card's markup themselves.
 *
 * Tests marked test.fail() fail on purpose; each says what is not built yet. Playwright counts them as passing
 * while they fail and reports them as failures once they pass, which is the signal to remove the marker.
 */

const VIEWPORT = { width: 1440, height: 900 };
const TOLERANCE_PX = 2;
const CLUSTERS = [DEFAULT_MOCK_DYNAMIC_RECURRING_WEAKNESS, DEFAULT_MOCK_RECURRING_WEAKNESS];
const MOCKS = {
  authenticated: true,
  weaknesses: [DEFAULT_MOCK_WEAKNESS],
  longDecisions: [DEFAULT_MOCK_LONG_DECISION],
  games: [DEFAULT_MOCK_GAME],
  // PROVISIONAL (#886): the Library lists built clusters straight away, both types ranked together.
  recurringWeaknesses: CLUSTERS,
  recurringWeaknessResolver: () => CLUSTERS,
  similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION],
};

type CardPage = { name: string; items: number; open: (page: Page) => Promise<void> };
const visit = (tab: string) => async (page: Page) => {
  await page.goto('about:blank');
  await page.goto(`/#${tab}`, { waitUntil: 'domcontentloaded' });
};
const PAGES: CardPage[] = [
  { name: 'Weakness Library', items: CLUSTERS.length, open: visit('weaknesses') },
  { name: 'Exact-Position Analysis', items: 1, open: visit('weakness-analysis') },
  { name: 'Decision Timing', items: 1, open: visit('long-decisions') },
  { name: 'My Games', items: 1, open: visit('game-analysis') },
  {
    name: 'Similar Positions',
    items: 1,
    open: async (page) => {
      await visit('similar-positions')(page);
      // The sample chip runs the search itself, and its results are cards.
      await page.getByRole('button', { name: 'Sicilian Defense' }).click();
    },
  },
];

test.describe('Board cards are the same on every page', () => {
  test.use({ viewport: VIEWPORT });

  test('each page renders its items as shared board cards', async ({ page }) => {
    test.fail(true, 'Not built: one shared board card on every page (F85, F109)');
    await setupJourneyApiMocks(page, MOCKS);
    for (const { name, items, open } of PAGES) {
      await open(page);
      await expect.soft(page.locator('[data-testid="board-card"]'), `${name} board cards`).toHaveCount(items);
    }
  });

  test('cards look the same across pages: corners, padding and a square board', async ({ page }) => {
    test.fail(true, 'Not built: one shared board card on every page (F85, F109)');
    await setupJourneyApiMocks(page, MOCKS);
    const looks: Record<string, { radius: number; padding: number; boardRatio: number }> = {};
    for (const { name, open } of PAGES) {
      await open(page);
      const card = page.locator('[data-testid="board-card"]').first();
      await expect(card, `${name} has a board card`).toBeVisible();
      looks[name] = await card.evaluate((el) => {
        const style = getComputedStyle(el);
        const board = el.querySelector('[data-testid="board-card-board"]')?.getBoundingClientRect();
        return {
          radius: parseFloat(style.borderTopLeftRadius),
          padding: parseFloat(style.paddingLeft),
          boardRatio: board ? board.width / board.height : 0,
        };
      });
    }
    const first = looks[PAGES[0].name];
    for (const { name } of PAGES) {
      expect.soft(Math.abs(looks[name].radius - first.radius), `${name} corner radius`).toBeLessThanOrEqual(TOLERANCE_PX);
      expect.soft(Math.abs(looks[name].padding - first.padding), `${name} padding`).toBeLessThanOrEqual(TOLERANCE_PX);
      expect.soft(Math.abs(looks[name].boardRatio - 1), `${name} board is square`).toBeLessThanOrEqual(0.02);
    }
  });
});
