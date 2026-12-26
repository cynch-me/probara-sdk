/** The JSON schema of a `.probara.json` says the same as the parser of `probara snap upload`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fencedBlocks } from '@probara/test-support/docs/markdown';
import { describe, expect, it } from 'vitest';
import {
  SIDECAR_FIELDS,
  SIDECAR_TEST_FIELDS,
  sidecarProblems,
} from '../src/commands/snap-files.js';

const PACKAGE_DIR = join(import.meta.dirname, '..');
const SCHEMA_FILE = 'schemas/snap-screenshot.schema.json';
const read = (path: string) => readFileSync(join(PACKAGE_DIR, path), 'utf8');

interface Schema {
  [keyword: string]: unknown;
  properties?: Record<string, Schema>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const TYPES: Record<string, (value: unknown) => boolean> = {
  object: isObject,
  array: Array.isArray,
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number',
  integer: (value) => Number.isInteger(value),
};

/** The keywords the schema uses, as draft 7 defines them: each one speaks only of the values of its type. */
const KEYWORDS: Record<string, (value: unknown, rule: never, schema: Schema) => boolean> = {
  $schema: () => true,
  $id: () => true,
  title: () => true,
  description: () => true,
  type: (value, type: string) => TYPES[type]?.(value) === true,
  enum: (value, values: unknown[]) => values.includes(value),
  anyOf: (value, schemas: Schema[]) => schemas.some((schema) => allows(schema, value)),
  pattern: (value, pattern: string) => typeof value !== 'string' || new RegExp(pattern).test(value),
  minimum: (value, least: number) => typeof value !== 'number' || value >= least,
  maximum: (value, most: number) => typeof value !== 'number' || value <= most,
  minItems: (value, least: number) => !Array.isArray(value) || value.length >= least,
  maxItems: (value, most: number) => !Array.isArray(value) || value.length <= most,
  items: (value, schema: Schema) =>
    !Array.isArray(value) || value.every((item) => allows(schema, item)),
  required: (value, names: string[]) =>
    !isObject(value) || names.every((name) => Object.hasOwn(value, name)),
  properties: (value, schemas: Record<string, Schema>) =>
    !isObject(value) ||
    Object.entries(schemas).every(
      ([name, schema]) => !Object.hasOwn(value, name) || allows(schema, value[name]),
    ),
  additionalProperties: (value, _never: false, { properties = {} }) =>
    !isObject(value) || Object.keys(value).every((name) => Object.hasOwn(properties, name)),
};

function allows(schema: Schema, value: unknown): boolean {
  return Object.entries(schema).every(([keyword, rule]) => {
    const check = KEYWORDS[keyword];
    if (check === undefined) throw new Error(`the test does not know the keyword ${keyword}`);
    return check(value, rule as never, schema);
  });
}

const parserAllows = (described: Record<string, unknown>) => {
  const { problems, unknown } = sidecarProblems(described);
  return problems.length === 0 && unknown.length === 0;
};

const detector = (minDiffArea: unknown, colorThreshold: unknown = 0.2) => ({
  detectors: [{ colorThreshold, minDiffArea }],
});

const VALUES: unknown[] = [
  ...[null, true, false, -1, 0, 1, 1.5, 12, '', ' ', 'x', 'es', [], [''], ['x'], ['x', 7], {}],
  ...['strict', 'sensitive', 'standard', 'tolerant', 'relaxed', 'light', 'dark', 'screen', 'print'],
  ...['image', 'failure', 'aria', 'text', 'json'],
  ...[{ id: 'button--primary' }, { id: '' }, { id: 'a', title: 'b' }, { name: 'x', version: '1' }],
  ...[{ width: 1, height: 2 }, { width: 0, height: 2 }, { width: 1.5, height: 2 }, { width: 1 }],
  ...[[{ type: 'issue' }], [{ type: '' }], [{ description: 'x' }], [{ type: 'a', description: 7 }]],
  ...[[{ type: 'a', description: '', file: 'a.ts', line: 3 }], [{ type: 'a', other: 1 }]],
  ...[[{ type: 'a', file: '' }], [{ type: 'a', file: 7 }], [{ type: 'a', line: 0 }], [[]]],
  ...['4px', ' 4px ', '4.5px', '0.5%', '100%', '100.0%', '100.1%', '101%', '4', '-4px', 4].map(
    (area) => detector(area),
  ),
  ...['min(20px, 0.02%)', 'min(0.02%,20px)', 'min(1px, 2px)', 'min(1px)', 'min( 1px , 2% )'].map(
    (area) => detector(area),
  ),
  ...[-0.1, 0, 1, 1.1, '0.2'].map((color) => detector('4px', color)),
  ...['classic', 'subpixel', 'off', 'none', null].map((antialiasing) => ({
    ...detector('4px'),
    antialiasing,
  })),
  ...[{ detectors: [] }, { detectors: Array(9).fill(detector('4px').detectors[0]) }],
  ...[{ detectors: [{}] }, { detectors: [7] }, { antialiasing: 'off' }],
];

describe('the JSON schema of a .probara.json', () => {
  const schema = JSON.parse(read(SCHEMA_FILE)) as Schema;
  const fields = Object.keys(schema.properties ?? {});
  const testFields = Object.keys(schema.properties?.['test']?.properties ?? {});

  it('has every field the command takes, and no other', () => {
    const taken = SIDECAR_FIELDS.filter((name) => name !== 'threshold');
    expect([...fields].sort()).toEqual(['$schema', ...taken].sort());
    expect([...testFields].sort()).toEqual([...SIDECAR_TEST_FIELDS].sort());
  });

  it.each(fields.filter((name) => name !== '$schema'))(
    'takes the values of %s the command takes',
    (name) => {
      const taken = VALUES.filter((value) => parserAllows({ [name]: value }));
      expect(VALUES.filter((value) => allows(schema, { [name]: value }))).toEqual(taken);
      if (name !== 'test') expect(taken).not.toEqual([]);
    },
  );

  it.each(testFields)('takes the values of test.%s the command takes', (name) => {
    const taken = VALUES.filter((value) => parserAllows({ test: { [name]: value } }));
    expect(VALUES.filter((value) => allows(schema, { test: { [name]: value } }))).toEqual(taken);
    expect(taken).not.toEqual([]);
  });

  it('refuses the unknown fields, which the command ignores with a warning', () => {
    for (const described of [{ colour: 'red' }, { threshold: 0.5 }, { test: { title: 'x' } }]) {
      expect([allows(schema, described), parserAllows(described)]).toEqual([false, false]);
    }
  });

  it('is in the package, under the address the docs give, and takes the example of the docs', () => {
    const { files } = JSON.parse(read('package.json')) as { files: string[] };
    expect(files).toContain('schemas');
    const page = read('docs/commands.md');
    expect(schema['$id']).toBe(`https://unpkg.com/@probara/cli/${SCHEMA_FILE}`);
    const examples = fencedBlocks(page)
      .filter(({ lang, content }) => lang === 'json' && content.includes('"$schema"'))
      .map(({ content }) => JSON.parse(content) as Record<string, unknown>);
    expect(examples).not.toEqual([]);
    for (const example of examples) {
      expect(example['$schema']).toBe(schema['$id']);
      expect([allows(schema, example), parserAllows(example)]).toEqual([true, true]);
    }
    const section = /### Describe one screenshot\n([\s\S]*?)\n### /.exec(page)?.[1] ?? '';
    for (const name of [...fields, ...testFields]) {
      expect(section, name).toMatch(new RegExp(`["\`]${name.replace('$', '\\$')}["\`]`));
    }
  });
});
