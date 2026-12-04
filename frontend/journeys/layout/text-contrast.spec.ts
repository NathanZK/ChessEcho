import { test, expect, type Page } from '@playwright/test';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_ACCOUNT,
  DEFAULT_MOCK_PUZZLE,
  DEFAULT_MOCK_WEAKNESS,
  DEFAULT_MOCK_LONG_DECISION,
  DEFAULT_MOCK_RECURRING_WEAKNESS,
  DEFAULT_MOCK_DYNAMIC_RECURRING_WEAKNESS,
  DEFAULT_MOCK_SIMILAR_POSITION,
} from '../fixtures/mockApi';
import { playSanMove } from '../support/practiceDom';

/*
 * Text on the practice and analysis pages meets WCAG AA: 4.5:1, or 3:1 for large text (issue #837).
 * Computed in the browser from what is on screen: the text colour, with its alpha and any inherited opacity,
 * over the background colours behind it. Disabled controls and decorative icons are exempt, as WCAG allows;
 * the chessboard's own coordinates are not page labels.
 */

const CLUSTERS = [DEFAULT_MOCK_DYNAMIC_RECURRING_WEAKNESS, DEFAULT_MOCK_RECURRING_WEAKNESS];
const MOCKS = {
  authenticated: true,
  accounts: [DEFAULT_MOCK_ACCOUNT],
  puzzles: [DEFAULT_MOCK_PUZZLE],
  weaknesses: [DEFAULT_MOCK_WEAKNESS],
  longDecisions: [DEFAULT_MOCK_LONG_DECISION],
  recurringWeaknesses: CLUSTERS,
  recurringWeaknessResolver: () => CLUSTERS,
  similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION],
};

type Checked = { checked: number; failures: string[] };

async function contrast(page: Page): Promise<Checked> {
  return page.evaluate(() => {
    type Rgba = [number, number, number, number];
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    // The canvas turns any CSS colour (oklab, color-mix, alpha) into sRGB numbers.
    const rgba = (color: string): Rgba => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: Rgba, bottom: Rgba): Rgba => [
      top[0] * top[3] + bottom[0] * (1 - top[3]),
      top[1] * top[3] + bottom[1] * (1 - top[3]),
      top[2] * top[3] + bottom[2] * (1 - top[3]),
      1,
    ];
    const background = (element: Element): Rgba => {
      const layers: Rgba[] = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const layer = rgba(getComputedStyle(node).backgroundColor);
        if (layer[3] > 0) layers.push(layer);
        if (layer[3] === 1) break;
      }
      return layers.reverse().reduce((below, layer) => over(layer, below), [255, 255, 255, 1] as Rgba);
    };
    const luminance = ([r, g, b]: Rgba) => {
      const [lr, lg, lb] = [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };

    const result: Checked = { checked: 0, failures: [] };
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      const input = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
      const placeholder = input && !input.value ? input.placeholder : '';
      const own = [...element.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim();
      const text = placeholder || (element.tagName === 'TEXTAREA' || element.tagName === 'OPTION' ? '' : own);
      if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
      if (element.closest(':disabled, [aria-disabled="true"], [aria-hidden="true"], .material-symbols-outlined, [data-square], script, style, svg')) continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1 || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;

      const style = getComputedStyle(element, placeholder ? '::placeholder' : null);
      let opacity = placeholder ? Number(style.opacity) : 1;
      for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      const color = rgba(style.color);
      const behind = background(element);
      const shown = over([color[0], color[1], color[2], color[3] * opacity], behind);
      const [light, dark] = [luminance(shown), luminance(behind)].sort((a, b) => b - a);
      const ratio = (light + 0.05) / (dark + 0.05);
      const size = parseFloat(getComputedStyle(element).fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(getComputedStyle(element).fontWeight) >= 700);
      result.checked += 1;
      if (ratio < (large ? 3 : 4.5)) {
        result.failures.push(`${ratio.toFixed(2)} "${text.slice(0, 40)}" <${element.tagName.toLowerCase()} class="${element.className}">`);
      }
    }
    return result;
  });
}

const visit = async (page: Page, tab: string) => {
  await page.goto('about:blank');
  await page.goto(`/#${tab}`, { waitUntil: 'domcontentloaded' });
};
const card = (page: Page) => page.locator('[data-testid="board-card"]').first();

const STATES: { name: string; open: (page: Page) => Promise<void> }[] = [
  {
    name: 'Practice',
    open: async (page) => {
      await visit(page, 'puzzles');
      await expect(page.locator('[data-testid="practice-board-area"]')).toHaveAttribute('data-puzzle-id', DEFAULT_MOCK_PUZZLE.puzzleId);
    },
  },
  {
    name: 'Practice after a solved move',
    open: async (page) => {
      await visit(page, 'puzzles');
      await expect(page.locator('[data-testid="practice-board-area"]')).toHaveAttribute('data-puzzle-id', DEFAULT_MOCK_PUZZLE.puzzleId);
      await playSanMove(page, DEFAULT_MOCK_PUZZLE.fen, DEFAULT_MOCK_PUZZLE.targetMove);
      await expect(page.getByText(/Solved in \d+/)).toBeVisible();
    },
  },
  {
    name: 'Practice in line exploration',
    open: async (page) => {
      await visit(page, 'puzzles');
      await expect(page.locator('[data-testid="practice-board-area"]')).toHaveAttribute('data-puzzle-id', DEFAULT_MOCK_PUZZLE.puzzleId);
      await playSanMove(page, DEFAULT_MOCK_PUZZLE.fen, DEFAULT_MOCK_PUZZLE.targetMove);
      await page.getByRole('button', { name: /Continue Exploration/i }).click();
      await expect(page.getByRole('button', { name: /Challenge Mode/i })).toBeVisible();
    },
  },
  {
    name: 'Practice in Challenge Mode',
    open: async (page) => {
      await visit(page, 'puzzles');
      await expect(page.locator('[data-testid="practice-board-area"]')).toHaveAttribute('data-puzzle-id', DEFAULT_MOCK_PUZZLE.puzzleId);
      await playSanMove(page, DEFAULT_MOCK_PUZZLE.fen, DEFAULT_MOCK_PUZZLE.targetMove);
      await page.getByRole('button', { name: /Continue Exploration/i }).click();
      await page.getByRole('button', { name: /Challenge Mode/i }).click();
      await expect(page.getByPlaceholder('e.g. Nf3')).toBeVisible();
    },
  },
  {
    name: 'Weakness Library',
    open: async (page) => {
      await visit(page, 'weaknesses');
      await expect(page.locator('[data-testid="weakness-cluster-card"]')).toHaveCount(CLUSTERS.length);
    },
  },
  {
    name: 'Library variations dialog',
    open: async (page) => {
      await visit(page, 'weaknesses');
      await page.getByRole('button', { name: /See variations/i }).first().click();
      await expect(page.getByRole('dialog').locator('[data-variation-id]').first()).toBeVisible();
    },
  },
  {
    name: 'Exact-Position Analysis',
    open: async (page) => {
      await visit(page, 'weakness-analysis');
      await expect(card(page)).toBeVisible();
    },
  },
  {
    name: 'Decision Timing',
    open: async (page) => {
      await visit(page, 'long-decisions');
      await expect(card(page)).toBeVisible();
    },
  },
  {
    name: 'Similar Positions',
    open: async (page) => {
      await visit(page, 'similar-positions');
      await page.getByRole('button', { name: 'Sicilian Defense' }).click();
      await expect(card(page)).toBeVisible();
    },
  },
];

test.describe('Text contrast', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const { name, open } of STATES) {
    test(`${name}: text meets 4.5:1 against its background`, async ({ page }) => {
      await setupJourneyApiMocks(page, MOCKS);
      await open(page);
      // Colour transitions settle before the colours are read.
      await page.waitForTimeout(400);
      const { checked, failures } = await contrast(page);
      expect(checked, 'text elements checked').toBeGreaterThan(5);
      expect(failures).toEqual([]);
    });
  }
});
