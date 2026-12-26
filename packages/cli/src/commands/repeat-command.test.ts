import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRepeatCommand, placeholderValuesOf, repeatArguments } from './repeat-command.js';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'probara-repeat-words-'));
  mkdirSync(join(dir, 'tests'));
  writeFileSync(join(dir, 'tests', 'test_cart.py'), '');
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the words of a repeat command', () => {
  it('keeps what is quoted whole, and Windows paths', () => {
    expect(
      parseRepeatCommand(String.raw`"C:\Program Files\tool.exe" -k "{name} x"  'a "b"' \"c\" ""`),
    ).toEqual([String.raw`C:\Program Files\tool.exe`, '-k', '{name} x', 'a "b"', '"c"', '']);
  });

  it('escapes a value for a regular expression with :regex', () => {
    expect(repeatArguments(['tool', '^{name:regex}$', '{name}'], { name: 'a.b (c)|d/e' })).toEqual({
      argv: ['tool', String.raw`^a\.b \(c\)\|d\/e$`, 'a.b (c)|d/e'],
    });
  });

  it('does not run without a value it needs, or with a line break', () => {
    expect(repeatArguments(['tool', '{file}'], { name: 'x' })).toEqual({
      problem: 'the report does not give its {file}',
    });
    expect(repeatArguments(['tool', 'x{name}'], { name: 'a\nb' })).toHaveProperty('problem');
  });
});

describe('{id}', () => {
  it.each([
    [
      'pytest',
      { name: 'test_pays[a-b]', classname: 'tests.test_cart.TestCart' },
      'tests/test_cart.py::TestCart::test_pays[a-b]',
    ],
    ['pytest', { name: 'test_pays', classname: 'gone.test_x' }, undefined],
    [
      'gotestsum',
      { name: 'TestLogin/a.b', classname: 'acme/auth' },
      String.raw`^TestLogin$/^a\.b$`,
    ],
    ['surefire', { name: 'pays()', classname: 'acme.CartTest' }, 'acme.CartTest#pays'],
    ['generic', { name: 'pays()', classname: 'acme.CartTest' }, 'acme.CartTest.pays'],
    ['generic', { name: 'pays by card' }, 'pays by card'],
  ] as const)('of %s is what the tool selects a test by: %j', (dialect, source, id) => {
    expect(placeholderValuesOf(source, dialect, dir).id).toBe(id);
  });
});
