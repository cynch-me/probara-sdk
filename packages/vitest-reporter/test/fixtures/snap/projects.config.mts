import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

const names = (process.env.FIXTURE_PROJECTS ?? 'spanish,english').split(',');

// Projects that run the same file in the same browser, viewport and color mode.
export default defineConfig({
  test: {
    reporters: ['default', ['@probara/vitest-reporter', {}]],
    projects: names.map((name) => ({
      test: {
        name,
        include: ['tests/cart.test.ts'],
        browser: {
          enabled: true,
          provider: playwright(),
          headless: true,
          viewport: { width: 414, height: 600 },
          instances: [{ browser: 'chromium' as const, name }],
        },
      },
    })),
  },
});
