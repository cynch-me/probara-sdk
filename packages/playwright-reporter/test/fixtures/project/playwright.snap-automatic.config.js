// The screenshots Playwright takes by itself, after each test.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './snap-automatic',
  outputDir: process.env.FIXTURE_OUTPUT_DIR ?? 'test-results-snap-automatic',
  workers: 1,
  use: {
    browserName: 'chromium',
    screenshot: 'on',
    viewport: { width: 800, height: 600 },
  },
});
