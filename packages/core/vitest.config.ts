import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // external: git refuses every remote but a local one, so no test fetches from the origin of this checkout.
    env: { GIT_ALLOW_PROTOCOL: 'file' },
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', 'test/**/*.test.ts'],
  },
});
