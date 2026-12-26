import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseCodeowners, readCodeowners } from './codeowners.js';

const owners = (text: string, file: string) => parseCodeowners(text)(file);

describe('parseCodeowners', () => {
  it('takes the last pattern that matches, whatever its precision', () => {
    const text = '*  @acme/all\n/e2e/ @acme/qa\n*.spec.ts @ana bo@example.com # the specs\n';
    expect(owners(text, 'src/cart.ts')).toEqual(['@acme/all']);
    expect(owners(text, 'e2e/helpers/login.ts')).toEqual(['@acme/qa']);
    expect(owners(text, 'e2e/cart.spec.ts')).toEqual(['@ana', 'bo@example.com']);
  });

  it('gives no owner to a file whose last pattern names none', () => {
    expect(owners('* @acme/all\n/e2e/legacy/\n', 'e2e/legacy/a.spec.ts')).toEqual([]);
  });

  it.each([
    ['/docs/', 'docs/a/b.md', true],
    ['/docs/', 'site/docs/a.md', false],
    ['apps/', 'packages/apps/a.ts', true],
    ['docs/*', 'docs/a.md', true],
    ['docs/*', 'docs/a/b.md', false],
    ['src/app', 'src/app/main.ts', true],
    ['src/app', 'lib/src/app/main.ts', false],
    ['**/logs', 'build/logs/x.txt', true],
    ['src/**/test.ts', 'src/a/b/test.ts', true],
    ['src/**/test.ts', 'src/test.ts', true],
    ['*.js', 'a/b/c.js', true],
    ['*.js', 'a/b/c.jsx', false],
    ['a\\ b/', 'a b/c.ts', true],
    ['file.ts', 'fileXts', false],
  ])('%s against %s: %s', (pattern, file, matches) => {
    expect(owners(`${pattern} @x`, file)).toEqual(matches ? ['@x'] : []);
  });

  it('adds up the owners of every GitLab section, with the default owners of a section', () => {
    const text = [
      '* @root',
      '[Frontend][2] @web-leads',
      'e2e/',
      'e2e/admin/ @admin',
      '^[Quality]',
      '*.spec.ts @qa',
    ].join('\n');
    expect(owners(text, 'e2e/cart.spec.ts')).toEqual(['@root', '@web-leads', '@qa']);
    expect(owners(text, 'e2e/admin/users.spec.ts')).toEqual(['@root', '@admin', '@qa']);
  });

  it('keeps at most 20 owners', () => {
    const many = Array.from({ length: 25 }, (_, index) => `@user${index}`);
    expect(owners(`* ${many.join(' ')}`, 'a.ts')).toEqual(many.slice(0, 20));
  });
});

describe('readCodeowners', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'probara-core-owners-'));
    mkdirSync(join(root, '.github'));
    mkdirSync(join(root, 'docs'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('looks in .github, then the root, then docs', () => {
    const warnings: string[] = [];
    const read = () => readCodeowners(root, undefined, (message) => warnings.push(message))('a.ts');
    expect(read()).toEqual([]);
    writeFileSync(join(root, 'docs', 'CODEOWNERS'), '* @docs');
    expect(read()).toEqual(['@docs']);
    writeFileSync(join(root, 'CODEOWNERS'), '* @root');
    expect(read()).toEqual(['@root']);
    writeFileSync(join(root, '.github', 'CODEOWNERS'), '* @github');
    expect(read()).toEqual(['@github']);
    expect(warnings).toEqual([]);
  });

  it('reads the file it is given, and warns when it cannot', () => {
    writeFileSync(join(root, 'CODEOWNERS'), '* @root');
    writeFileSync(join(root, 'OWNERS.txt'), '* @given');
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);
    expect(readCodeowners(root, 'OWNERS.txt', warn)('a.ts')).toEqual(['@given']);
    expect(readCodeowners(root, 'missing.txt', warn)('a.ts')).toEqual([]);
    expect(warnings).toEqual([
      'Could not read the CODEOWNERS file missing.txt: results have no owners',
    ]);
  });
});
