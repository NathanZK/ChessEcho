import { test, expect } from '@playwright/test';
import { setupJourneyApiMocks } from './fixtures/mockApi';

test.describe('Journeys J10-J12: Authentication and Session Lifecycle', () => {
  test('J10: guest bootstrap displays sign in and register navigation without errors', async ({ page }) => {
    // 1. Setup unauthenticated guest mocks
    await setupJourneyApiMocks(page, { authenticated: false });

    // 2. Visit root
    await page.goto('/');

    // 3. Verify unauthenticated header links are present
    const signInLink = page.getByRole('link', { name: /Sign In/i });
    const registerLink = page.getByRole('link', { name: /Register/i });
    await expect(signInLink).toBeVisible();
    await expect(registerLink).toBeVisible();
    const viewportWidth = page.viewportSize()?.width ?? 0;
    for (const link of [signInLink, registerLink]) {
      const box = await link.boundingBox();
      expect(box && box.x + box.width).toBeLessThanOrEqual(viewportWidth);
    }

    // 4. Verify no error banners exist
    await expect(page.locator('main [role="alert"]')).toHaveCount(0);
  });

  test('J10: a backend that never answers still leaves a visible way to sign in or register', async ({ page }) => {
    // A blackholed backend: the session probe hangs instead of being refused.
    await page.route('**/api/me', () => undefined);
    await page.route(/\/api\/(?!me$)/, (route) => route.abort('connectionrefused'));

    await page.goto('/');

    await expect(page.getByRole('link', { name: /Sign In/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('link', { name: /Register/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign out/i })).toHaveCount(0);
  });

  test('J10: an unreachable backend still leaves a visible way to sign in or register', async ({ page }) => {
    // The whole API refuses connections, as when the backend container has exited.
    await page.route('**/api/**', (route) => route.abort('connectionrefused'));

    await page.goto('/');

    await expect(page.getByRole('link', { name: /Register/i })).toHaveAttribute('href', '/register');
    await expect(page.getByRole('button', { name: /Sign out/i })).toHaveCount(0);
    // toBeVisible() ignores overflow clipping, so also require both links to sit inside the viewport.
    const viewportWidth = page.viewportSize()?.width ?? 0;
    for (const name of [/Sign In/i, /Register/i]) {
      const box = await page.getByRole('link', { name }).boundingBox();
      expect(box && box.x + box.width).toBeLessThanOrEqual(viewportWidth);
    }

    await page.getByRole('link', { name: /Sign In/i }).click();
    await expect(page).toHaveURL(/\/login$/);
    // /login bootstraps CSRF on load, so the outage is reported before the user submits anything.
    await expect(page.locator('main [role="alert"]')).toContainText(/Unable to initialize secure session/i);
    await page.getByLabel(/Email/i).fill('player@example.com');
    await expect(page.getByLabel(/Email/i)).toHaveValue('player@example.com');
  });

  test('J11 & J12: registration flow with password visibility toggle redirects to authenticated session', async ({ page }) => {
    // 1. Setup unauthenticated mocks
    await setupJourneyApiMocks(page, { authenticated: false });

    // 2. Navigate to registration
    await page.goto('/register');

    // 3. Test password visibility toggle
    const passwordInput = page.getByLabel(/^Password/i);
    const toggleButton = page.getByRole('button', { name: 'Show password' });
    await expect(passwordInput).toHaveAttribute('type', 'password');
    await expect(toggleButton).toBeVisible();

    await toggleButton.click();
    await expect(passwordInput).toHaveAttribute('type', 'text');
    await expect(page.getByRole('button', { name: 'Hide password' })).toBeVisible();

    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'password');

    // 4. Fill credentials and submit
    await page.getByLabel(/Email/i).fill('newuser@example.com');
    await passwordInput.fill('securepass123');

    await page.getByRole('button', { name: /Create account/i }).click();

    // 5. Verify redirection to home and authenticated status
    await page.waitForURL('/');
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();
  });

  test('J12: login error handling, successful sign in, and logout lifecycle', async ({ page }) => {
    // 1. Setup unauthenticated mocks
    await setupJourneyApiMocks(page, { authenticated: false });

    // 2. Navigate to login
    await page.goto('/login');

    // 3. Submit invalid credentials and verify error alert
    await page.getByLabel(/Email/i).fill('invalid@example.com');
    await page.getByLabel(/^Password/i).fill('wrongpass');
    await page.getByRole('button', { name: /Sign in/i }).click();

    await expect(page.locator('p[role="alert"]')).toContainText('Invalid email or password');

    // 4. Submit valid credentials and verify authenticated redirect
    await page.getByLabel(/Email/i).fill('player@example.com');
    await page.getByLabel(/^Password/i).fill('password123');
    await page.getByRole('button', { name: /Sign in/i }).click();

    await page.waitForURL('/');
    const signOutButton = page.getByRole('button', { name: /Sign out/i });
    await expect(signOutButton).toBeVisible();

    // 5. Perform logout
    await signOutButton.click();

    // 6. Verify session cleared and guest controls restored
    await expect(page.getByRole('link', { name: /Sign In/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /Register/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign out/i })).toHaveCount(0);
  });

  test('J10/J12: simulated session expiration transitions cleanly to guest state', async ({ page }) => {
    // 1. Start with authenticated session
    const mockHandle = await setupJourneyApiMocks(page, { authenticated: true });

    await page.goto('/');
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();

    // 2. Simulate 401 session expiration
    mockHandle.setAuthenticated(false);

    // 3. Reload page to trigger fresh session bootstrap
    await page.reload();

    // 4. Verify clean transition to unauthenticated guest mode
    await expect(page.getByRole('link', { name: /Sign In/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /Register/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign out/i })).toHaveCount(0);
  });

  // Decisions walked in F159-F165. Routes registered after setupJourneyApiMocks take precedence over its defaults.
  const submitLogin = async (page: import('@playwright/test').Page) => {
    await page.getByLabel(/Email/i).fill('player@example.com');
    await page.getByLabel(/^Password/i).fill('password123');
    await page.getByRole('button', { name: /^Sign in$/ }).click();
  };
  const refuse = (page: import('@playwright/test').Page, path: string, status: number, error: string, details: string[]) =>
    page.route(`**/api/${path}`, (route) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error, details }) })
    );

  test('F159: the sign-in and registration pages use the sans font for normal text', async ({ page }) => {
    test.fail(true, 'Not built: shared type scale and sans font on /login and /register (F159)');
    await setupJourneyApiMocks(page, { authenticated: false });
    for (const path of ['/login', '/register']) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      const strays = await page.evaluate(() =>
        [...document.querySelectorAll('main *')]
          .filter((el) => /mono/i.test(getComputedStyle(el).fontFamily) && !el.closest('[data-mono]') && (el.textContent ?? '').trim())
          .map((el) => (el.textContent ?? '').trim().slice(0, 30))
      );
      expect.soft(strays, `${path} text in monospace that is not data`).toEqual([]);
    }
  });

  test('F160: signing in returns to the tab you came from', async ({ page }) => {
    test.fail(true, 'Not built: the return tab carried through sign-in (F160)');
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/#long-decisions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: /Sign In/i }).click();
    await page.waitForURL(/\/login/);
    await submitLogin(page);
    await expect(page).toHaveURL(/#long-decisions/);
  });

  test('F160: a direct sign-in lands on the Weakness Library and a new account on Import', async ({ page }) => {
    test.fail(true, 'Not built: default landing tabs after sign-in and registration (F160)');
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/login');
    await submitLogin(page);
    await expect(page).toHaveURL(/#weaknesses/);

    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/register');
    await page.getByLabel(/Email/i).fill('newuser@example.com');
    await page.getByLabel(/^Password/i).fill('password123');
    await page.getByRole('button', { name: /Create account/i }).click();
    await expect(page).toHaveURL(/#import/);
  });

  test('F160: a next link to another site is ignored', async ({ page }) => {
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/login?next=https://evil.example/steal');
    await submitLogin(page);
    await expect(page).not.toHaveURL(/evil\.example/);
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();
  });

  test('F161: a rejected password, a used email and too many attempts read in plain words', async ({ page }) => {
    test.fail(true, 'Not built: plain messages in one style (F161)');
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/register');
    await expect(page.locator('form')).toHaveAttribute('novalidate', '');
    await page.getByLabel(/Email/i).fill('player@example.com');
    await page.getByLabel(/^Password/i).fill('password123');

    await refuse(page, 'register', 400, 'VALIDATION_ERROR', ['password: size must be between 8 and 200']);
    await page.getByRole('button', { name: /Create account/i }).click();
    await expect.soft(page.getByRole('alert'), 'short password').toHaveText('Use at least 8 characters.');

    await refuse(page, 'register', 409, 'REGISTRATION_CONFLICT', ['Email is already registered']);
    await page.getByRole('button', { name: /Create account/i }).click();
    await expect.soft(page.getByRole('alert'), 'used email').toContainText('That email is already registered. Sign in instead.');
    await expect.soft(page.getByRole('alert').getByRole('link', { name: 'Sign in' }), 'sign in link').toBeVisible();

    await refuse(page, 'register', 429, 'TOO_MANY_AUTH_ATTEMPTS', ['Too many attempts; try again later']);
    await page.getByRole('button', { name: /Create account/i }).click();
    await expect.soft(page.getByRole('alert'), 'rate limit').toHaveText('Too many attempts. Wait a few minutes and try again.');
  });

  test('F162: a signed-in user opening /login or /register is sent into the app', async ({ page }) => {
    test.fail(true, 'Not built: signed-in redirect from /login and /register (F162)');
    await setupJourneyApiMocks(page, { authenticated: true });
    for (const path of ['/login', '/register']) {
      await page.goto(path);
      await expect.soft(page, `${path} leaves the form`).not.toHaveURL(new RegExp(`${path}$`));
    }
  });

  test('F163: the header shows who is signed in', async ({ page }) => {
    test.fail(true, 'Not built: the email beside Sign out (F163; backend #909)');
    await setupJourneyApiMocks(page, { authenticated: true, accounts: [] });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('header')).toContainText('player@example.com');
  });

  test('F164: an expired session says so and drops to guest mode', async ({ page }) => {
    test.fail(true, 'Not built: the signed-out notice (F164)');
    const mocks = await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();
    mocks.setAuthenticated(false);
    await page.getByRole('button', { name: 'My Games' }).click();
    await expect(page.getByText('You were signed out. Sign in to continue.')).toBeVisible();
    await expect(page.getByRole('link', { name: /Sign In/i })).toBeVisible();
  });

  test('F165: an unreachable backend says so, and Sign In and Register stay', async ({ page }) => {
    test.fail(true, 'Not built: the quiet unreachable-backend line (F165)');
    await page.route('**/api/**', (route) => route.abort('connectionrefused'));
    await page.goto('/');
    await expect(page.getByText("Can't reach ChessProbe right now.")).toBeVisible();
    await expect(page.getByRole('link', { name: /Sign In/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /Register/i })).toBeVisible();
  });

  // F168: nothing that identifies a person or their data survives sign-out or a change of user.
  const PERSONAL_KEYS = ['chessecho_username', 'chessecho_active_account', 'chessecho_active_job', 'chessecho_puzzle_id'];
  const personalKeysLeft = (page: import('@playwright/test').Page) =>
    page.evaluate((keys) => keys.filter((k) => localStorage.getItem(k) !== null), PERSONAL_KEYS);

  test('F168, F181: signing out clears personal browser data and keeps only sound', async ({ page }) => {
    test.fail(true, 'Not built: the practice position id cleared, and filters and the last tab not stored (F168, F181)');
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();
    await page.evaluate(() => {
      localStorage.setItem('chessecho_puzzle_id', 'some-position');
      localStorage.setItem('chessecho_min_mistake_count', '5');
      localStorage.setItem('chessprobe_sound_enabled', 'false');
      localStorage.setItem('chessprobe_active_tab', 'puzzles');
    });
    await page.getByRole('button', { name: /Sign out/i }).click();
    await expect(page.getByRole('link', { name: /Sign In/i })).toBeVisible();

    expect(await personalKeysLeft(page), 'personal keys left after sign-out').toEqual([]);
    // Only a preference that is not personal stays (F181): sound. Filters and the last tab are not kept at all.
    expect(await page.evaluate(() => localStorage.getItem('chessprobe_sound_enabled'))).toBe('false');
    expect(await page.evaluate(() => localStorage.getItem('chessecho_min_mistake_count'))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('chessprobe_active_tab'))).toBeNull();
  });

  test('F168: a different user signing in on the same browser inherits nothing', async ({ page }) => {
    test.fail(true, 'Not built: the practice position id cleared with the rest of the personal data (F168)');
    await page.addInitScript(() => {
      localStorage.setItem('chessecho_session_user', 'someone-else');
      localStorage.setItem('chessecho_username', 'someone-else-name');
      localStorage.setItem('chessecho_puzzle_id', 'their-position');
    });
    await setupJourneyApiMocks(page, { authenticated: true });
    await page.goto('/#weaknesses', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();

    expect(await page.evaluate(() => localStorage.getItem('chessecho_username'))).not.toContain('someone-else-name');
    expect(await page.evaluate(() => localStorage.getItem('chessecho_puzzle_id'))).toBeNull();
  });

  test('F168: a guest\'s stored username is cleared when they sign in', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('chessecho_username', 'carlsen'));
    await setupJourneyApiMocks(page, { authenticated: false });
    await page.goto('/login');
    await submitLogin(page);
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();
    expect((await page.evaluate(() => localStorage.getItem('chessecho_username'))) ?? '').not.toContain('carlsen');
  });
});
