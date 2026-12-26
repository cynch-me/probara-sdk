import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Unit tests import core from its source, so they never need core's build.
    alias: { '@probara/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)) },
  },
  test: {
    // external: git refuses every remote but a local one, so no test fetches from the origin of this checkout.
    env: { GIT_ALLOW_PROTOCOL: 'file' },
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // The end-to-end tests run the real `playwright test` with the built reporter: build core, the
    // CLI and the reporter, once.
    globalSetup: ['test/support/global-setup.ts'],
  },
});
