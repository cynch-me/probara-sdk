// The project of the test context tests: API requests in two workers, and a page in Chromium,
// which only a machine with the browser installed runs (see test/test-context.test.ts).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test-context',
  testIgnore: process.env.FIXTURE_BROWSER === 'true' ? [] : ['**/page.spec.js'],
  outputDir: 'test-results-test-context',
  workers: 2,
  fullyParallel: true,
  use: {
    browserName: 'chromium',
    baseURL: process.env.ECHO_URL,
    extraHTTPHeaders: { 'x-kept': 'yes' },
  },
});
