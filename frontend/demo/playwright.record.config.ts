import { defineConfig } from '@playwright/test';

// Records the static demo's data from the end-to-end stack (#890); see demo/record.spec.ts. Needs no frontend.
process.env.JOURNEY_BACKEND = 'real';

export default defineConfig({
  testDir: '.',
  testMatch: /record\.spec\.ts$/,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: '../test-results/demo-record',
});
