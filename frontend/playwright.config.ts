import { defineConfig, devices } from '@playwright/test';

const isCI = !!process.env.CI;
// JOURNEY_BACKEND=real runs the same journeys against the real backend (see journeys/support/journeyEnv.ts).
const isE2E = process.env.JOURNEY_BACKEND === 'real';

export default defineConfig({
  testDir: './journeys',
  testMatch: /.*\.spec\.ts$/,
  // Real mode runs only the happy paths, one at a time: they share one database.
  grep: isE2E ? /@real/ : undefined,
  fullyParallel: !isE2E,
  forbidOnly: isCI,
  retries: 0,
  // Real mode waits for imports, analysis and cluster builds that run in the backend.
  timeout: isE2E ? 420_000 : 30_000,
  // The mocked journeys are isolated (each installs its own mocks), so CI runs four at a time: about 370 tests,
  // many of them expected failures that wait for unbuilt UI, take about 8 minutes on four workers and far longer on
  // one. Real mode shares one database, so it runs one at a time.
  workers: isE2E ? 1 : isCI ? 4 : undefined,
  reporter: 'list',
  outputDir: './test-results',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
    // Waits fail with an error before the test timeout, so a test.fail() test that waits for unbuilt UI counts as expected.
    // Mocked journeys answer in milliseconds, so an expected failure (unbuilt UI) need not wait 10 s to fail.
    actionTimeout: isE2E ? 10_000 : 5_000,
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: isCI || isE2E ? 'npx next start -p 3000' : 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !isCI && !isE2E,
    timeout: 120_000,
  },
});
