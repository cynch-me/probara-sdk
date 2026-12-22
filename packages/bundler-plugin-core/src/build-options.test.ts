import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { annotationOptionsOf, buildFlagsOf } from './build-options.js';

const BROWSER = new URL('../../browser/src/', import.meta.url);

it.each([
  ['excludeDebugStatements', 'sdk.ts'],
  ['excludeReplayWorker', 'replay/compression.ts'],
])('%s defines an expression @probara/browser reads, in %s', async (option, reader) => {
  const [expression = '', ...others] = Object.keys(
    buildFlagsOf({ bundleSizeOptimizations: { [option]: true } }) ?? {},
  );
  expect(others).toEqual([]);
  expect(await readFile(new URL(reader, BROWSER), 'utf8')).toContain(`!${expression})`);
});

it('changes nothing of the build without its options, or with disable', () => {
  const given = {
    reactComponentAnnotation: { enabled: true },
    bundleSizeOptimizations: { excludeDebugStatements: true },
  };
  for (const options of [
    {},
    { reactComponentAnnotation: {}, bundleSizeOptimizations: {} },
    { ...given, disable: true },
  ]) {
    expect([annotationOptionsOf(options), buildFlagsOf(options)]).toEqual([undefined, undefined]);
  }
  expect(annotationOptionsOf(given)).toEqual({ ignoredComponents: [] });
});
