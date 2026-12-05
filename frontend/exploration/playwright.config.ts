import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Randomized exploration (#967). Not part of `npm run test:journeys` or CI; see exploration/README.md.
const out = process.env.EXPLORATION_OUT ?? path.resolve(__dirname, '../exploration-results');

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts$/,
  // Lanes share one backend and port 3000.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // A lane waits for its stage (import, analysis, cluster build) and then for the operations it started.
  timeout: 900_000,
  reporter: 'list',
  outputDir: path.join(out, process.env.RUN_ID ?? 'adhoc', 'playwright'),
  use: { baseURL: 'http://localhost:3000', trace: 'on', actionTimeout: 10_000, screenshot: 'on' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: { command: 'npx next start -p 3000', url: 'http://localhost:3000', cwd: '..', reuseExistingServer: false, timeout: 120_000 },
});
