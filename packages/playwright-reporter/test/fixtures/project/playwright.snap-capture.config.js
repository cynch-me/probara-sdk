// The project of the options of probaraSnap: real Chromium pages, which only a machine with the browser installed
// runs (see test/snap-browser.test.ts).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './snap-capture',
  outputDir: process.env.FIXTURE_OUTPUT_DIR ?? 'test-results-snap-capture',
  workers: 1,
  use: { browserName: 'chromium', viewport: { width: 800, height: 600 }, colorScheme: 'light' },
});
