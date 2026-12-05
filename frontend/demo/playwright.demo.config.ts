import { defineConfig, devices } from '@playwright/test';

// Walks the static demo export (#890): build it first with
//   NEXT_PUBLIC_DEMO_MODE=true NEXT_PUBLIC_BASE_PATH=/demo npm run build
// Port 3100, so it never meets the journeys' server on 3000.
const base = process.env.NEXT_PUBLIC_BASE_PATH ?? '/demo';

export default defineConfig({
  testDir: '.',
  testMatch: /walk\.spec\.ts$/,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  reporter: 'list',
  outputDir: '../test-results/demo-walk',
  use: {
    baseURL: `http://localhost:3100${base}/`,
    trace: 'retain-on-failure',
    actionTimeout: 10_000,
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: 'node serve.mjs',
    url: `http://localhost:3100${base}/`,
    reuseExistingServer: false,
    env: { NEXT_PUBLIC_BASE_PATH: base },
  },
});
