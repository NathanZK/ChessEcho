import { expect, test, type Page } from '@playwright/test';

import { recording } from '@/demo/data/recording';
import { DEMO_MESSAGE } from '@/demo/demoMode';
import { deriveMoveSquares } from '../journeys/support/practiceDom';

/*
 * Walks the built static demo (#890) through every in-scope journey and every kind of practice entry. Each test fails
 * on a request outside the demo's own origin, a page error, a console error, or a request the recording cannot answer
 * (the demo names those in a console warning), except where a test checks a refusal on purpose.
 */

/** The recorded verdicts by position: moves the engine accepts and moves it does not (promotions left out). */
const verdicts = new Map<string, { right: string[]; wrong: string[] }>();
recording.evaluateMove.keys.forEach((key, i) => {
  const params = new URLSearchParams(key.slice(key.indexOf('?') + 1));
  const fen = params.get('fen') ?? '';
  const move = params.get('move') ?? '';
  if (move.includes('=')) return;
  const body = recording.evaluateMove.bodies[recording.evaluateMove.at[i]];
  const entry = verdicts.get(fen) ?? { right: [], wrong: [] };
  if (body.acceptable && body.evalCp !== null) entry.right.push(move);
  else if (!body.acceptable) entry.wrong.push(move);
  verdicts.set(fen, entry);
});

let allowRefusals = false;
const problems: string[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  allowRefusals = false;
  problems.length = 0;
  const origin = new URL(baseURL ?? '').origin;
  page.on('request', (request) => {
    if (!request.url().startsWith('data:') && new URL(request.url()).origin !== origin) problems.push(`request to ${request.url()}`);
  });
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => {
    // A refused action may log its own failure; those tests check what the visitor sees instead.
    if (message.type() === 'error' && !allowRefusals) problems.push(`console error: ${message.text()}`);
    if (message.text().startsWith('[demo] no recorded answer') && !allowRefusals) problems.push(message.text());
  });
});

test.afterEach(() => {
  expect(problems).toEqual([]);
});

const board = (page: Page) => page.getByTestId('practice-board-area');

/** Plays a recorded right or wrong first move on the open practice board and waits for its verdict. */
async function practise(page: Page, kind: 'right' | 'wrong'): Promise<void> {
  await expect(board(page)).toBeVisible();
  await expect(board(page)).toHaveAttribute('data-feedback-status', 'IDLE');
  const fen = (await board(page).getAttribute('data-board-fen')) ?? '';
  const known = verdicts.get(fen);
  expect(known, `recorded verdicts for ${fen}`).toBeTruthy();
  const move = kind === 'right' ? known!.right[0] : known!.wrong[0];
  expect(move, `a ${kind} move in ${fen}`).toBeTruthy();
  // Other boards (cards behind the practice view) share square names, so clicks stay on the practice board.
  const { from, to } = deriveMoveSquares(fen, move);
  await board(page).locator(`[data-square="${from}"]`).click();
  await board(page).locator(`[data-square="${to}"]`).click();
  const settled = kind === 'right' ? /^CORRECT$/ : /^(INCORRECT|HISTORICAL_MISTAKE)$/;
  await expect(board(page)).toHaveAttribute('data-feedback-status', settled);
}

async function back(page: Page, to: RegExp): Promise<void> {
  await page.getByRole('button', { name: /^Back to / }).first().click();
  await expect(page).toHaveURL(to);
}

test('starts signed in to the sample account, with the sample-data notice', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('note')).toContainText('sample data');
  await expect(page.getByText(recording.accounts.bodies[0][0].username).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /^Sign in$/i })).toHaveCount(0);
});

test('J01: a weakness and one of its variations open in practice, and Back returns to the library', async ({ page }) => {
  await page.goto('./#weaknesses');
  await page.getByRole('button', { name: /^Practice$/ }).first().click();
  await practise(page, 'right');
  await back(page, /#weaknesses/);
  await page.getByRole('button', { name: /See variations/i }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: /Practice position/i }).first().click();
  await practise(page, 'wrong');
  await back(page, /#weaknesses/);
});

test('J02: the queue judges a right and a wrong move, and the counts follow this visit', async ({ page, baseURL }) => {
  const sound = page.waitForResponse((r) => r.url().startsWith(`${baseURL}sounds/`) && r.url().endsWith('.wav'));
  await page.goto('./#puzzles');
  const failed = page.getByText(/^Failed: \d+$/);
  await expect(failed).toBeVisible();
  const before = Number((await failed.textContent())?.match(/\d+/)?.[0]);
  await practise(page, 'wrong');
  expect((await sound).ok(), 'a sound the page asked for under the base path').toBe(true);
  await expect(failed).toHaveText(`Failed: ${before + 1}`);
  await page.reload();
  await expect(page.getByText(/^Failed: \d+$/)).toHaveText(`Failed: ${before}`);
  await page.getByRole('button', { name: /^Next Puzzle/i }).click();
  await practise(page, 'right');
});

test('J04: a game mistake and a similar position from the game open in practice, and a reload keeps the game', async ({ page }) => {
  await page.goto('./#game-analysis');
  await page.getByRole('button', { name: /View analysis/i }).first().click();
  await expect(page).toHaveURL(/#game-analysis\?/);
  await page.reload();
  await expect(page.getByText('Qualifying Mistake Moves')).toBeVisible();
  await page.getByRole('button', { name: /Practice this mistake/i }).first().click();
  await practise(page, 'wrong');
  await back(page, /#game-analysis/);
  await page.getByRole('tab', { name: 'Similar' }).click();
  await page.getByRole('button', { name: /Structural Similarities/i }).click();
  await page.getByRole('button', { name: /^Practice$/ }).first().click();
  await practise(page, 'right');
  await back(page, /#game-analysis/);
});

test('J06: a timing entry opens in practice and Back returns to Decision Timing', async ({ page }) => {
  await page.goto('./#long-decisions');
  await page.getByRole('button', { name: /Practice this decision/i }).first().click();
  await practise(page, 'right');
  await back(page, /#long-decisions/);
});

test('J07: both search types answer a position from the games, a result opens in practice, and the slider is hidden', async ({ page }) => {
  await page.goto('./#weakness-analysis');
  await page.getByRole('button', { name: 'Find similar positions' }).first().click();
  await expect(page).toHaveURL(/#similar-positions/);
  await expect(page.locator('#alpha-slider')).toHaveCount(0);
  await page.getByRole('button', { name: 'Dynamic', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Practice$/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Structural', exact: true }).click();
  await page.getByRole('button', { name: /^Practice$/ }).first().click();
  await practise(page, 'wrong');
  await back(page, /#similar-positions/);
});

test('J07: a sample position is answered from the recording', async ({ page }) => {
  await page.goto('./#similar-positions');
  await page.getByRole('button', { name: 'Sicilian Defense' }).click();
  await expect(page.getByText(/similar positions found|Practice/i).first()).toBeVisible();
});

test('J09: an exact position opens in practice and offers its similar positions', async ({ page }) => {
  await page.goto('./#weakness-analysis');
  await page.getByRole('button', { name: /^Practice$/ }).first().click();
  await practise(page, 'right');
  await back(page, /#weakness-analysis/);
  await page.getByRole('button', { name: 'Find similar positions' }).first().click();
  await expect(page).toHaveURL(/#similar-positions/);
  await expect(page.getByRole('button', { name: /^Practice$/ }).first()).toBeVisible();
});

test('J13: Progress shows a history and a row opens in practice', async ({ page }) => {
  await page.goto('./#progress');
  await page.getByRole('button', { name: /weakness \d/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Latest measured interval' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  // A weakness row whose queue has puzzles (one with none says so, as the full app does), then an exact position.
  const row = recording.clusterProgressRows.bodies[0].find((candidate) => {
    const at = recording.puzzles.keys.indexOf(`/puzzles?playerColor=BOTH&clusterId=${candidate.clusterId}&minMistakeCount=0`);
    return at >= 0 && recording.puzzles.bodies[recording.puzzles.at[at]].length > 0;
  });
  expect(row, 'a practised weakness with puzzles').toBeTruthy();
  const label = `${row!.clusterType === 'DYNAMIC' ? 'Dynamic' : 'Structural'} weakness ${row!.rank}`;
  await page.getByRole('listitem').filter({ hasText: label }).getByRole('button', { name: 'Practise' }).click();
  await practise(page, 'right');
  await back(page, /#progress/);
  await page.getByRole('region', { name: 'Exact positions' }).getByRole('button', { name: 'Practise' }).first().click();
  await practise(page, 'wrong');
  await back(page, /#progress/);
});

test('actions that need the full app say so and leave the visitor where they were', async ({ page }) => {
  allowRefusals = true;
  await page.goto('./#weaknesses');
  await page.getByRole('button', { name: /Explore \/ Tools/i }).click();
  await page.getByRole('menuitem', { name: /Explore a position/i }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sicilian Defense' }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Not in the demo' })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('dialog', { name: 'Not in the demo' })).toHaveCount(0);
});

test('sign out, import and disconnect say the full app is needed, and the visitor stays signed in', async ({ page }) => {
  allowRefusals = true;
  const refused = page.getByRole('dialog', { name: 'Not in the demo' });
  const username = recording.accounts.bodies[0][0].username;
  await page.goto('./#import');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(refused).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: /Start Import/i }).click();
  await expect(refused).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: /^Disconnect$/ }).first().click();
  await expect(refused).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByText(DEMO_MESSAGE).first()).toBeVisible();
  await expect(page.getByText(username).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('a typed-in position says the full app is needed, with no Retry', async ({ page }) => {
  allowRefusals = true;
  await page.goto('./#similar-positions');
  await page.getByLabel('FEN Position').fill('4k3/8/8/8/8/8/8/R3K3 w - - 0 1');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('dialog', { name: 'Not in the demo' }).getByRole('button', { name: 'Back' }).click();
  await expect(page.getByText(DEMO_MESSAGE)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
});

test('sounds load under the base path', async ({ page }) => {
  for (const sound of ['correct', 'incorrect', 'completion', 'move']) {
    expect((await page.request.get(`sounds/${sound}.wav`)).status(), sound).toBe(200);
  }
});
