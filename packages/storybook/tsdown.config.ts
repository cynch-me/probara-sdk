import { defineConfig } from 'tsdown';

// The capture code of @probara/playwright-reporter is bundled into the test-runner entry, in both module formats: Jest
// loads `.storybook/test-runner` as CommonJS, and that package is ES modules for Playwright Test alone.
const common = {
  target: 'es2023',
  tsconfig: 'tsconfig.build.json',
  dts: true,
  outDir: 'dist',
  fixedExtension: false,
} as const;

export default defineConfig([
  {
    ...common,
    entry: {
      index: 'src/index.ts',
      vitest: 'src/vitest.ts',
      'vitest-prepare': 'src/vitest-prepare.ts',
      'vitest-capture': 'src/vitest-capture.ts',
      portable: 'src/portable.ts',
    },
    format: 'esm',
    platform: 'neutral',
    deps: { neverBundle: [/^node:/, /^storybook/, /^vitest/] },
    clean: true,
  },
  {
    ...common,
    entry: { 'test-runner': 'src/test-runner.ts' },
    format: ['esm', 'cjs'],
    platform: 'node',
    deps: { alwaysBundle: [/^@probara\/playwright-reporter/] },
    clean: false,
  },
  {
    ...common,
    entry: { 'test-runner-reporter': 'src/test-runner-reporter.ts' },
    format: 'esm',
    platform: 'node',
    clean: false,
  },
]);
