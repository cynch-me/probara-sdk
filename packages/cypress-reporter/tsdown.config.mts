import { defineConfig } from 'tsdown';

// Cypress 12 and 13 bundle a support file with webpack 4, which reads no `exports` and parses nothing after ES2019:
// `support/package.json` and `test-context/package.json` lead it to these files.
export default defineConfig({
  entry: { support: 'src/support.ts', 'test-context': 'src/test-context.ts' },
  outDir: 'dist/webpack4',
  format: 'cjs',
  target: 'es2018',
  platform: 'neutral',
  tsconfig: 'tsconfig.build.json',
  deps: { alwaysBundle: [/^@probara\/core/] },
  dts: false,
  clean: true,
  fixedExtension: false,
});
