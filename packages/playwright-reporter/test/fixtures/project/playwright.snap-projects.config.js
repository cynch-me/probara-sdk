// Two projects that run the same tests with the same browser, viewport and color mode.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './snap',
  outputDir: process.env.FIXTURE_OUTPUT_DIR ?? 'test-results-snap-projects',
  workers: 1,
  grep: /home/,
  projects: [{ name: 'spanish' }, { name: 'english' }],
});
