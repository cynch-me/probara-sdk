import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@probara\/core\/browser$/, replacement: source('core/src/browser.ts') },
      { find: /^@probara\/core$/, replacement: source('core/src/index.ts') },
      {
        find: /^@probara\/playwright-reporter\/capture$/,
        replacement: source('playwright-reporter/src/snap-capture.ts'),
      },
    ],
  },
  test: {
    // external: git refuses every remote but a local one, so no test fetches from the origin of this checkout.
    env: { GIT_ALLOW_PROTOCOL: 'file' },
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'test/fixtures/**'],
  },
});
