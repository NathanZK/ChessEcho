import { test, expect, type Page } from '@playwright/test';
import { Chess } from 'chess.js';
import {
  setupJourneyApiMocks,
  DEFAULT_MOCK_PUZZLE,
  DEFAULT_MOCK_GAME,
  DEFAULT_MOCK_WEAKNESS,
  DEFAULT_MOCK_LONG_DECISION,
  DEFAULT_MOCK_RECURRING_WEAKNESS,
  DEFAULT_MOCK_CLUSTER_POSITION,
  DEFAULT_MOCK_SIMILAR_POSITION,
  type MockOptions,
} from '../fixtures/mockApi';

/*
 * The shared practice view must look the same whichever page opened it (#851 failure mode "inconsistent
 * shared behavior across entry points"; #781). Content differences between sources are documented in
 * user-journey-flowcharts.md section 4; geometry is not one of them. Each entry is compared with practice
 * opened directly from Practice Puzzles (J02) at a 1440x900 desktop window.
 *
 * An entry with expectedFailure is marked test.fail(): it fails on purpose until the named change lands, and
 * Playwright then reports it as an unexpected pass, which is the signal to remove expectedFailure.
 */

const VIEWPORT = { width: 1440, height: 900 };
const TOLERANCE_PX = 2;

const BASE_MOCKS: MockOptions = {
  authenticated: true,
  puzzles: [DEFAULT_MOCK_PUZZLE],
  weaknesses: [DEFAULT_MOCK_WEAKNESS],
  longDecisions: [DEFAULT_MOCK_LONG_DECISION],
  recurringWeaknesses: [DEFAULT_MOCK_RECURRING_WEAKNESS],
  clusterPositions: [DEFAULT_MOCK_CLUSTER_POSITION],
};

type Entry = { name: string; open: (page: Page) => Promise<void>; expectedFailure?: string };

const ENTRIES: Entry[] = [
  {
    name: 'J01 Weakness Library Practice',
    open: async (page) => {
      await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
      await page.locator('[data-testid="weakness-cluster-card"]').first().getByRole('button', { name: /^Practice$/ }).click();
    },
    expectedFailure: 'Not built: "Practice" on a J01 card opening the J02 queue (#851, flowchart 2.1)',
  },
  {
    name: 'J06 Decision Timing',
    open: async (page) => {
      await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /Practice this decision/i }).first().click();
    },
  },
  {
    name: 'J07 Similar Positions',
    open: async (page) => {
      await page.goto('/#similar-positions', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Sicilian Defense' }).click();
      await page.getByRole('button', { name: /Explore this position/i }).click();
    },
  },
  {
    name: 'J08 Explore a position',
    open: async (page) => {
      await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /Explore \/ Tools/i }).click();
      await page.getByRole('menuitem', { name: /Explore a position/i }).click();
      await page.locator('#position-fen').fill(DEFAULT_MOCK_PUZZLE.fen);
      await page.getByRole('button', { name: /Continue from FEN/i }).click();
    },
  },
  {
    name: 'Weakness Analysis',
    open: async (page) => {
      await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Practice', exact: true }).first().click();
    },
  },
  {
    name: 'J04 Practice this mistake',
    open: async (page) => {
      await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /Analyze/i }).first().click();
      await page.getByRole('button', { name: /Practice this mistake/i }).click();
    },
  },
  {
    name: 'J04 similar position',
    open: async (page) => {
      await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /Analyze/i }).first().click();
      await page.getByRole('button', { name: /Structural Similarities/i }).click();
      await page.getByRole('button', { name: /^Practice$/ }).first().click();
    },
  },
];

async function practiceGeometry(page: Page) {
  await expect(page).toHaveURL(/#puzzles/);
  const board = page.locator('[data-testid="practice-board-area"]');
  const sidebar = page.locator('[data-testid="practice-sidebar-panel"]');
  await expect(board.locator('[data-square]')).toHaveCount(64);
  await expect(sidebar).toBeVisible();
  // Let fonts and the board settle before measuring.
  await page.evaluate(() => document.fonts.ready);
  const boardBox = await board.boundingBox();
  const sidebarBox = await sidebar.boundingBox();
  const pageScrolls = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  );
  if (!boardBox || !sidebarBox) throw new Error('practice board or sidebar is not rendered');
  return { boardBox, sidebarBox, pageScrolls };
}

async function openDirectly(page: Page) {
  await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
}

test.describe('Practice view layout is the same from every entry point', () => {
  test.use({ viewport: VIEWPORT });

  for (const entry of ENTRIES) {
    test(`${entry.name} matches Practice Puzzles`, async ({ page }) => {
      test.fail(Boolean(entry.expectedFailure), entry.expectedFailure);
      await setupJourneyApiMocks(page, BASE_MOCKS);
      await openDirectly(page);
      const reference = await practiceGeometry(page);

      await setupJourneyApiMocks(page, BASE_MOCKS);
      await entry.open(page);
      const actual = await practiceGeometry(page);

      expect(actual.pageScrolls, 'no horizontal page scroll').toBe(false);
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(actual.boardBox[key] - reference.boardBox[key]), `board ${key}`).toBeLessThanOrEqual(TOLERANCE_PX);
      }
      // The sidebar's height follows its source-specific content (flowchart section 4); its placement does not.
      for (const key of ['x', 'y', 'width'] as const) {
        expect(Math.abs(actual.sidebarBox[key] - reference.sidebarBox[key]), `sidebar ${key}`).toBeLessThanOrEqual(TOLERANCE_PX);
      }
    });
  }

});

/*
 * The practice view is the same from every entry point (flowchart 2.3, "Common practice actions"): the same
 * actions before and after solving and after a wrong move, the same exploration path, and the same single way
 * back. Source-specific information is extra, never a replacement. An entry with expectedActionsFailure is marked
 * test.fail() with the reason.
 */
const CANDIDATE_MOVES = ['Bb5', 'O-O', 'Bc5', 'Nc6', 'Nf3', 'Nf6', 'd4', 'e5', 'c5', 'd5', 'Bc4', 'Nc3', 'e4', 'e6', 'g6'];
// The best move of each entry's position, which the practice view checks locally.
const BEST_MOVE: Record<string, string[]> = {
  'J02 Practice Puzzles': ['d4'],
  'J01 Weakness Library Practice': ['d4'],
  'J06 Decision Timing': ['Nc6'],
  'J07 Similar Positions': ['d4'],
  'J08 Explore a position': ['d4'],
  'Weakness Analysis': ['Nc6'],
  'J04 Practice this mistake': ['Bb5'],
  'J04 similar position': ['Bb5'],
};
const WRONG_MOVES = ['a3', 'h3', 'a6', 'h6', 'b3', 'Na3', 'a4', 'h4'];
const ACTION_MOCKS: MockOptions = {
  ...BASE_MOCKS,
  similarPositions: [DEFAULT_MOCK_SIMILAR_POSITION],
  extraBestMoves: CANDIDATE_MOVES,
};

const actionNames = (page: Page) =>
  page.locator('main').locator('button, a').evaluateAll((els) =>
    els
      .filter((el) => (el as HTMLElement).getBoundingClientRect().width > 0)
      .map((el) => ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().replace(/\s+/g, ' '))
      .filter(Boolean)
  );
const WAYS_BACK = /^(Back to|Return to|Exit$)/;

async function waitForBoard(page: Page) {
  const area = page.locator('[data-testid="practice-board-area"]');
  await expect(page).toHaveURL(/#puzzles/);
  await expect(area.locator('[data-square]')).toHaveCount(64);
  return area;
}

/** Plays the first legal move of the pool on the practice board. */
async function playFrom(page: Page, pool: string[]) {
  const area = await waitForBoard(page);
  // Wait for the board to settle before moving; a move made while it settles is ignored.
  await expect(area).toHaveAttribute('data-feedback-status', 'IDLE');
  const fen = await area.getAttribute('data-board-fen');
  const legal = new Chess(fen!).moves({ verbose: true });
  const move = pool.map((san) => legal.find((m) => m.san === san)).find(Boolean) ?? legal[0];
  await area.locator(`[data-square="${move.from}"]`).click();
  await area.locator(`[data-square="${move.to}"]`).click();
}

/** Every way back is a single "Back to ..." button; nothing else leaves the practice view. */
function expectOneWayBack(ways: string[], stage: string, opensFromAnotherPage: boolean) {
  expect.soft(ways.filter((name) => name.startsWith('Back to')), `${stage}: "Back to ..." only when another page opened practice`).toHaveLength(opensFromAnotherPage ? 1 : 0);
  expect.soft(ways.filter((name) => !name.startsWith('Back to')), `${stage}: no other way back`).toEqual([]);
}

const ACTION_ENTRIES: Entry[] = [
  { name: 'J02 Practice Puzzles', open: openDirectly },
  ...ENTRIES,
];


// What each entry still lacks, so its tests are marked test.fail() with the reason until it is built.
const LACKS_SETTINGS_REMOVAL = 'Not built: practice without Puzzle Settings or Browse Puzzles, with Find similar positions (F22, F132)';
const LACKS_COMMON_ACTIONS = 'Not built: Hint, Find similar positions, Train Blindfold, answer counts, no Puzzle Settings or Browse Puzzles, and one way back (F22, F122, F132)';
const NOT_BUILT = 'Not built: "Practice" on a J01 card opening the J02 queue (#851, flowchart 2.1)';
const LEAVES_PRACTICE = 'Not built: exiting exploration returns to the solved position, not to the opening page (F123)';
const GAPS: Record<string, { actions: string; exploration?: string }> = {
  'J01 Weakness Library Practice': { actions: NOT_BUILT, exploration: NOT_BUILT },
  'J02 Practice Puzzles': { actions: LACKS_SETTINGS_REMOVAL },
  'J06 Decision Timing': { actions: LACKS_COMMON_ACTIONS, exploration: LEAVES_PRACTICE },
  'J07 Similar Positions': { actions: LACKS_COMMON_ACTIONS, exploration: LEAVES_PRACTICE },
  'J08 Explore a position': { actions: LACKS_COMMON_ACTIONS, exploration: LEAVES_PRACTICE },
  'Weakness Analysis': { actions: LACKS_SETTINGS_REMOVAL },
  'J04 Practice this mistake': { actions: LACKS_SETTINGS_REMOVAL },
  'J04 similar position': { actions: LACKS_SETTINGS_REMOVAL },
};

test.describe('Practice is the same from every entry point', () => {
  test.use({ viewport: VIEWPORT });

  for (const entry of ACTION_ENTRIES) {
    test(`${entry.name}: before and after solving`, async ({ page }) => {
      test.fail(Boolean(GAPS[entry.name]?.actions), GAPS[entry.name]?.actions);
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await entry.open(page);
      await waitForBoard(page);
      const before = await actionNames(page);
      await playFrom(page, BEST_MOVE[entry.name]);
      await expect(page.getByText(/Puzzle Solved/)).toBeVisible();
      const after = await actionNames(page);
      const text = await page.locator('main').innerText();

      expect.soft(before, 'Hint before solving').toContain('Hint');
      expect.soft(before, 'Find similar positions before solving').toContain('Find similar positions');
      expect.soft(after, 'Continue Exploration after solving').toContain('Continue Exploration →');
      expect.soft(after, 'Find similar positions after solving').toContain('Find similar positions');
      expect.soft(after, 'Train Blindfold after solving').toContain('Train Blindfold');
      expect.soft(text, 'Failed and Solved counts, for every position, a typed-in one too').toMatch(/Failed:\s*\d+\s*Solved:\s*\d+/);
      // Practice Puzzles has no settings section (F22) and no catalog (J02 "No catalog").
      for (const gone of ['Puzzle Settings', 'Browse Puzzles']) {
        expect.soft(after.filter((name) => name.startsWith(gone)), `no ${gone}`).toEqual([]);
      }
      expectOneWayBack(after.filter((name) => WAYS_BACK.test(name)), 'after solving', entry !== ACTION_ENTRIES[0]);
    });

    test(`${entry.name}: after a wrong move`, async ({ page }) => {
      test.fail(Boolean(GAPS[entry.name]?.actions), GAPS[entry.name]?.actions);
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await entry.open(page);
      await playFrom(page, WRONG_MOVES);
      await expect(page.getByRole('button', { name: /Try again/i }).first()).toBeVisible();
      const names = await actionNames(page);

      expect.soft(names, 'Try again').toContain('Try again');
      expect.soft(names, 'Train Blindfold after a miss').toContain('Train Blindfold');
      expect.soft(names, 'Hint').toContain('Hint');
      expect.soft(names, 'Find similar positions after a miss').toContain('Find similar positions');
      expect.soft(names.filter((name) => name.startsWith('Puzzle Settings')), 'no Puzzle Settings').toEqual([]);
      expectOneWayBack(names.filter((name) => WAYS_BACK.test(name)), 'after a wrong move', entry !== ACTION_ENTRIES[0]);
    });

    test(`${entry.name}: exploring and exiting returns to the solved position`, async ({ page }) => {
      test.fail(Boolean(GAPS[entry.name]?.exploration), GAPS[entry.name]?.exploration);
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await entry.open(page);
      await playFrom(page, BEST_MOVE[entry.name]);
      await expect(page.getByText(/Puzzle Solved/)).toBeVisible();
      await page.getByRole('button', { name: /Continue Exploration/i }).click();

      // The same three modes from every entry.
      for (const mode of ['vs ChessProbe', 'Play Both Sides', 'Challenge Mode']) {
        await expect.soft(page.getByRole('button', { name: new RegExp(mode, 'i') }).first(), mode).toBeVisible();
      }
      await page.getByRole('button', { name: /Play Both Sides/i }).first().click();
      await page.getByTitle(/Exit Exploration/i).first().click();

      // Exiting exploration returns to the solved position, not to the page that opened practice (J03).
      await expect.soft(page).toHaveURL(/#puzzles/);
      await expect.soft(page.getByText(/Puzzle Solved/)).toBeVisible();
    });
  }

});

/*
 * The stopwatch runs from every entry except Explore a position, its time is recorded with each attempt, and the
 * panel shows "Solved in 20 s" and, once solved more than once, "Best 12 s" (flowchart 2.3, "One practice view for
 * every entry"). The time format is one decimal under 10 s, whole seconds to a minute, then m:ss. The recorded
 * `elapsedMs` and the best time are PROVISIONAL until backend #906 defines them. A typed-in position has no timer.
 */
const TYPED_IN = 'J08 Explore a position';
// Which entries already pass each timer test today; every other entry is marked test.fail().
const TIMER_PASSES_TODAY: Record<string, string[]> = {
  'runs by default': [TYPED_IN, 'J06 Decision Timing'],
  'solved time': [TYPED_IN],
  'recorded with the attempt': [],
  'faster becomes best': [TYPED_IN],
  'slower keeps best': [TYPED_IN],
};
const TIMER_REASON = (what: string) => `Not built: ${what} from every entry except Explore a position (F126; backend #906)`;
const timerText = (page: Page) => page.locator('[data-testid="practice-sidebar-panel"]').innerText();

test.describe('The practice timer is the same from every entry point', () => {
  test.use({ viewport: VIEWPORT });

  for (const entry of ACTION_ENTRIES) {
    const typedIn = entry.name === TYPED_IN;
    const gap = (test_: string, what: string) => (TIMER_PASSES_TODAY[test_].includes(entry.name) ? undefined : TIMER_REASON(what));

    test(`${entry.name}: the stopwatch ${typedIn ? 'is not shown' : 'runs by default'}`, async ({ page }) => {
      const reason = gap('runs by default', 'the stopwatch on by default');
      test.fail(Boolean(reason), reason);
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await entry.open(page);
      await waitForBoard(page);
      if (typedIn) {
        expect(await timerText(page)).not.toMatch(/\b\d+:\d\d\b/);
        return;
      }
      // The clock is on the panel and ticks.
      await expect.poll(() => timerText(page), { timeout: 8_000 }).toMatch(/\b0:0[1-9]\b/);
    });

    test(`${entry.name}: solving shows how long it took`, async ({ page }) => {
      const reason = gap('solved time', 'a "Solved in 20 s" line');
      test.fail(Boolean(reason), reason);
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await entry.open(page);
      await playFrom(page, BEST_MOVE[entry.name]);
      await expect(page.getByText(/Puzzle Solved/)).toBeVisible();
      const text = await page.locator('main').innerText();
      if (typedIn) expect(text).not.toMatch(/Solved in/);
      else expect(text).toMatch(/Solved in (\d+\.\d|\d+|\d+:\d\d) s?/);
    });

    test(`${entry.name}: the time is recorded with the attempt`, async ({ page }) => {
      const reason = typedIn ? undefined : gap('recorded with the attempt', 'the time recorded with each attempt');
      test.fail(Boolean(reason), reason);
      const bodies: Array<Record<string, unknown>> = [];
      page.on('request', (request) => {
        if (request.method() === 'POST' && /\/api\/puzzles\/(attempt|events)/.test(request.url())) {
          try {
            bodies.push(request.postDataJSON());
          } catch {
            /* not JSON */
          }
        }
      });
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await entry.open(page);
      await playFrom(page, BEST_MOVE[entry.name]);
      await expect(page.getByText(/Puzzle Solved/)).toBeVisible();
      const timed = bodies.filter((body) => typeof body.elapsedMs === 'number');
      if (typedIn) expect(timed, 'a typed-in position records no time').toHaveLength(0);
      else expect(timed.length, 'an attempt with elapsedMs').toBeGreaterThan(0);
    });

    const counts = (best: number) => (route: import('@playwright/test').Route) =>
      // PROVISIONAL (#906): the counts also carry solveCount, bestSolvedMs and lastSolvedMs from before this solve.
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ solvedCount: 3, failedCount: 1, solveCount: 3, bestSolvedMs: best, lastSolvedMs: 20_000 }) });
    const seconds = (text: string, label: RegExp) => Number(label.exec(text)?.[1]);

    test(`${entry.name}: a faster solve becomes the best time`, async ({ page }) => {
      const reason = gap('faster becomes best', 'the best time, a faster solve replacing it');
      test.fail(Boolean(reason), reason);
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await page.route('**/api/puzzles/*/attempt-count*', counts(60_000)); // solved before, best a minute
      await entry.open(page);
      await playFrom(page, BEST_MOVE[entry.name]);
      await expect(page.getByText(/Puzzle Solved/)).toBeVisible();
      const text = await page.locator('main').innerText();
      if (typedIn) {
        expect(text).not.toMatch(/Best \d/);
        return;
      }
      // This solve took a few seconds at most, so it is the new best, and the count includes it.
      const solved = seconds(text, /Solved in (\d+(?:\.\d)?) s/);
      const best = seconds(text, /Best (\d+(?:\.\d)?) s/);
      expect(best, 'Best equals this solve').toBe(solved);
      expect(text).toMatch(/solved 4 times/);
    });

    test(`${entry.name}: a slower solve keeps the earlier best time`, async ({ page }) => {
      const reason = gap('slower keeps best', 'the best time kept when a solve is slower');
      test.fail(Boolean(reason), reason);
      await setupJourneyApiMocks(page, ACTION_MOCKS);
      await page.route('**/api/puzzles/*/attempt-count*', counts(100)); // solved before, best 0.1 s
      await entry.open(page);
      await playFrom(page, BEST_MOVE[entry.name]);
      await expect(page.getByText(/Puzzle Solved/)).toBeVisible();
      const text = await page.locator('main').innerText();
      if (typedIn) {
        expect(text).not.toMatch(/Best \d/);
        return;
      }
      expect(text).toMatch(/Best 0\.1 s/);
      expect(text).toMatch(/solved 4 times/);
    });
  }
});

// Added by the delivery audit (G13): the extracted workspace layout (F108) had no check.
test.describe('The game analysis page shares the practice workspace layout (G13)', () => {
  test.use({ viewport: VIEWPORT });

  test('the analysis board and sidebar sit where the practice ones do, within 2 px', async ({ page }) => {
    test.fail(true, 'Not built: one extracted workspace layout shared by practice and game analysis (F108; G13)');
    await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE], games: [DEFAULT_MOCK_GAME] });
    const boxes = async (name: string) => {
      const board = await page.locator('[data-testid="practice-board-area"]').boundingBox();
      const sidebar = await page.locator('[data-testid="practice-sidebar-panel"]').boundingBox();
      if (!board || !sidebar) throw new Error(`${name} is not rendered`);
      return { board, sidebar };
    };
    await page.goto('/#puzzles', { waitUntil: 'domcontentloaded' });
    await waitForBoard(page);
    const practice = await boxes('practice');

    await page.goto('about:blank');
    await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Analyze/i }).first().click();
    // The analysis page is not a practice page, so wait for its board directly, not through the practice helper.
    await expect(page.locator('[data-testid="practice-board-area"]')).toBeVisible();
    const analysis = await boxes('analysis');

    for (const part of ['board', 'sidebar'] as const) {
      for (const edge of ['x', 'y', 'width', 'height'] as const) {
        expect.soft(Math.abs(analysis[part][edge] - practice[part][edge]), `${part} ${edge}`).toBeLessThanOrEqual(2);
      }
    }
  });
});
