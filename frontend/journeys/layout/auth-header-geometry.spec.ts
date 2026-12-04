import { test, expect, type Locator, type Page } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_ACCOUNT } from '../fixtures/mockApi';

// ChessProbe is a desktop app; the header must be fully usable from 1024px up.
const WIDTHS = [1024, 1280, 1440];

type HeaderState =
  | 'signed-out'
  | 'signed-out-with-guest-username'
  | 'signed-in-max-length-username'
  | 'backend-unreachable'
  | 'signed-in'
  | 'signed-in-no-chess-account';

const STATES: Record<HeaderState, { setup: (page: Page) => Promise<unknown>; controls: (page: Page) => Locator[] }> = {
  'signed-out': {
    setup: (page) => setupJourneyApiMocks(page, { authenticated: false }),
    controls: (page) => [page.getByRole('banner').getByRole('link', { name: 'Sign In' }), page.getByRole('link', { name: 'Register' })],
  },
  'signed-out-with-guest-username': {
    setup: async (page) => {
      await page.addInitScript(() => localStorage.setItem('chessecho_username', 'abcdefghijklmnopqrstuvwxy'));
      return setupJourneyApiMocks(page, { authenticated: false });
    },
    controls: (page) => [page.getByRole('banner').getByRole('link', { name: 'Sign In' }), page.getByRole('link', { name: 'Register' })],
  },
  'backend-unreachable': {
    setup: (page) => page.route('**/api/**', (route) => route.abort('connectionrefused')),
    controls: (page) => [page.getByRole('banner').getByRole('link', { name: 'Sign In' }), page.getByRole('link', { name: 'Register' })],
  },
  'signed-in': {
    setup: (page) => setupJourneyApiMocks(page, { authenticated: true }),
    controls: (page) => [page.getByRole('button', { name: 'Sign out' })],
  },
  'signed-in-max-length-username': {
    // Chess.com usernames run to 25 characters.
    setup: (page) =>
      setupJourneyApiMocks(page, {
        authenticated: true,
        accounts: [{ ...DEFAULT_MOCK_ACCOUNT, username: 'abcdefghijklmnopqrstuvwxy' }],
      }),
    controls: (page) => [page.getByRole('button', { name: 'Sign out' })],
  },
  'signed-in-no-chess-account': {
    setup: (page) => setupJourneyApiMocks(page, { authenticated: true, accounts: [] }),
    controls: (page) => [page.getByRole('button', { name: 'Sign out' })],
  },
};

/** The primary navigation the user can see: the full nav row, or the compact menu trigger when collapsed. */
async function visibleNavigation(page: Page): Promise<Locator[]> {
  const navButtons = page.locator('header nav > *');
  if (await page.locator('header nav').isVisible()) return navButtons.all();
  return [page.getByRole('button', { name: 'Navigation menu' })];
}

/**
 * DOM presence and toBeVisible() both ignore overflow clipping and covering elements, so require
 * that each control lies inside the viewport and is the element actually hit at its own centre.
 */
async function expectReachable(page: Page, control: Locator, label: string) {
  await expect(control, label).toBeVisible();
  const box = await control.boundingBox();
  const viewport = page.viewportSize();
  expect(box, `${label} has a layout box`).not.toBeNull();
  if (!box || !viewport) return;
  expect(box.x, `${label} left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label} right edge`).toBeLessThanOrEqual(viewport.width);
  const hit = await control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (top === el || el.contains(top));
  });
  expect(hit, `${label} receives a pointer at its centre`).toBe(true);
}

// Groups that merely avoid overlapping can still sit flush and read as one control.
const MIN_GAP = 8;

function tooClose(a: { x: number; y: number; width: number; height: number }, b: typeof a, gap: number): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height && b.y < a.y + a.height;
}

test.describe('Header authentication controls stay reachable at desktop widths', () => {
  for (const [state, { setup, controls }] of Object.entries(STATES)) {
    for (const width of WIDTHS) {
      test(`${state} at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await setup(page);
        await page.goto('/');
        const auth = controls(page);
        await expect(auth[0]).toBeVisible({ timeout: 10_000 });

        const brand = page.locator('header').getByText('ChessProbe', { exact: true });
        await expect(brand).toBeVisible();
        const nav = await visibleNavigation(page);
        // The whole right-hand account area (status pill plus auth controls), not just its buttons.
        const accountArea = page.locator('header > div > div').nth(1).locator(':scope > div:visible').last();

        const targets: Array<[string, Locator]> = [
          ...nav.map((n, i): [string, Locator] => [`nav[${i}]`, n]),
          ...auth.map((c, i): [string, Locator] => [`auth[${i}]`, c]),
        ];
        for (const [label, control] of targets) await expectReachable(page, control, `${state}@${width} ${label}`);

        const expectSeparated = async (pairs: Array<[string, Locator, string, Locator]>, gap: number) => {
          for (const [la, a, lb, b] of pairs) {
            const [ba, bb] = [await a.boundingBox(), await b.boundingBox()];
            if (ba && bb) expect(tooClose(ba, bb, gap), `${la} vs ${lb} closer than ${gap}px`).toBe(false);
          }
        };
        // Left group (brand, nav) must stay clear of the account area by MIN_GAP.
        const left: Array<[string, Locator]> = [['brand', brand], ...targets.filter(([l]) => l.startsWith('nav'))];
        await expectSeparated(left.map(([l, loc]): [string, Locator, string, Locator] => [l, loc, 'account area', accountArea]), MIN_GAP);
        // Every pair of interactive controls must not overlap.
        const all: Array<[string, Locator]> = [['brand', brand], ...targets];
        const pairs: Array<[string, Locator, string, Locator]> = [];
        for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) pairs.push([...all[i], ...all[j]]);
        await expectSeparated(pairs, 0);
      });
    }
  }
});
