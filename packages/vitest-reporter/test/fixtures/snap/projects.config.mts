import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// Two projects that run the same file in the same browser, viewport and color mode.
export default defineConfig({
  test: {
    reporters: ['default', ['@probara/vitest-reporter', {}]],
    projects: ['spanish', 'english'].map((name) => ({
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
