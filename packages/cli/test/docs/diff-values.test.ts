/** Every `diff` value the docs and the changesets show is one Probara Snap takes. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSnapOptions } from '@probara/core';
import { describe, expect, it } from 'vitest';
import { REPO_DIR } from './markdown.js';

const PACKAGES = readdirSync(join(REPO_DIR, 'packages'));

function markdownUnder(...path: string[]): string[] {
  try {
    return readdirSync(join(REPO_DIR, ...path), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.md'))
      .map((file) => join(...path, file));
  } catch {
    return [];
  }
}

/** The object literal that opens at `start`, to its closing brace. */
function objectAt(text: string, start: number): string {
  let depth = 0;
  for (let end = start; end < text.length; end += 1) {
    if (text[end] === '{') depth += 1;
    if (text[end] === '}') depth -= 1;
    if (depth === 0) return text.slice(start, end + 1);
  }
  return text.slice(start);
}

function parsed(literal: string): unknown {
  return JSON.parse(literal.replace(/'/g, '"').replace(/([{,]\s*)([A-Za-z]+)(?=\s*:)/g, '$1"$2"'));
}

const values = [
  ...PACKAGES.map((name) => join('packages', name, 'README.md')),
  ...PACKAGES.flatMap((name) => markdownUnder('packages', name, 'docs')),
  ...markdownUnder('.changeset'),
].flatMap((file) => {
  let text: string;
  try {
    text = readFileSync(join(REPO_DIR, file), 'utf8');
  } catch {
    return [];
  }
  const detectors = [...text.matchAll(/\{\s*"?detectors"?\s*:/g)].map(({ index }) =>
    objectAt(text, index),
  );
  const presets = [...text.matchAll(/\bdiff"?: (['"][a-z]+['"])/g)].map(
    ([, preset = '']) => preset,
  );
  return [...detectors, ...presets].map((literal) => [file, literal] as const);
});

describe('the diff values of the docs', () => {
  it('are on the page of every tool that takes them', () => {
    const files = new Set(values.map(([file]) => file));
    for (const page of [
      'packages/cli/docs/commands.md',
      'packages/cypress-reporter/docs/snap.md',
      'packages/playwright-reporter/docs/snap.md',
      'packages/storybook/docs/stories.md',
      'packages/vitest-reporter/docs/snap.md',
    ]) {
      expect(files).toContain(page);
    }
  });

  it.each(values)('%s: %s', (_file, literal) => {
    expect(() => {
      checkSnapOptions({ diff: parsed(literal) } as Parameters<typeof checkSnapOptions>[0]);
    }).not.toThrow();
  });
});
