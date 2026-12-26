/** The options tables of `docs/snap.md` name every option of the capture, and no other. */
import { join } from 'node:path';
import { read, tableAfter } from '@probara/test-support/docs/markdown';
import { optionsOf } from '@probara/test-support/docs/options';
import { describe, expect, it } from 'vitest';
import { PACKAGE_DIR } from './markdown.js';

const CORE = join(PACKAGE_DIR, '..', 'core');

function documented(marker: string): string[] {
  return tableAfter(read(join(PACKAGE_DIR, 'docs', 'snap.md')), marker)
    .map(([name = '']) => name.replaceAll('`', ''))
    .sort();
}

describe('docs/snap.md options tables', () => {
  it('have one row per option of probaraSnap', () => {
    const names = optionsOf(PACKAGE_DIR, 'ProbaraSnapOptions', 'snap-capture.ts').map(
      ({ name }) => name,
    );
    expect(documented('snap-options-table')).toEqual(names.sort());
  });

  it('have one row per stabilization step', () => {
    const names = optionsOf(CORE, 'SnapStabilizeSteps', 'snap-options.ts').map(({ name }) => name);
    expect(documented('snap-steps-table')).toEqual(names.sort());
  });
});
