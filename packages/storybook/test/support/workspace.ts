import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { buildWhenStale, STORYBOOK_BUILD } from '@probara/test-support/build';
import type { FakeProbara } from '@probara/test-support/fake-probara';

export const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
export const COMMIT = 'a'.repeat(40);

const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));
/**
 * A folder whose `node_modules` holds another version of Storybook, to run these tests with it instead of the one of
 * this package: see "Another version of Storybook" in CONTRIBUTING.md.
 */
const OTHER_INSTALL = process.env.PROBARA_TEST_STORYBOOK_INSTALL;
const ADDON = '@storybook/addon-vitest';
const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));
const INSTALLED = [
  ADDON,
  '@probara/vitest-reporter',
  '@storybook/html-vite',
  '@storybook/test-runner',
  '@vitest/browser-playwright',
  'playwright',
  'storybook',
  'vite',
  'vitest',
];

export interface CommandRun {
  exitCode: number;
  output: string;
}

export interface Workspace {
  readonly dir: string;
  /** `node <args>` in the workspace, with only `env` (plus PATH and HOME) around it. */
  node(args: readonly string[], env?: Record<string, string>): Promise<CommandRun>;
  remove(): Promise<void>;
}

/** The real directory of a package installed for this one. */
export function installOf(name: string): string {
  return realpathSync(join(OTHER_INSTALL ?? PACKAGE_DIR, 'node_modules', name));
}

function isInstalled(name: string): boolean {
  return existsSync(join(OTHER_INSTALL ?? PACKAGE_DIR, 'node_modules', name));
}

/** Before Storybook 10 the project gives the addon its annotations in a setup file, as the guide of the addon says. */
async function setAnnotations(dir: string): Promise<void> {
  await writeFile(
    join(dir, '.storybook/vitest.setup.js'),
    [
      "import { setProjectAnnotations } from '@storybook/html-vite';",
      "import * as preview from './preview.js';",
      'setProjectAnnotations([preview]);',
      '',
    ].join('\n'),
  );
  const config = join(dir, 'vitest.config.js');
  const given = await readFile(config, 'utf8');
  await writeFile(
    config,
    given.replace(
      "name: 'storybook',",
      "name: 'storybook',\n    setupFiles: ['.storybook/vitest.setup.js'],",
    ),
  );
}

/** Puts the built packages in the other install: a link would resolve Storybook from this repository. */
async function installBuilt(target: string): Promise<void> {
  for (const [name, folder] of [
    ['core', '../core'],
    ['vitest-reporter', '../vitest-reporter'],
    ['storybook', '.'],
  ] as const) {
    const to = join(target, 'node_modules/@probara', name);
    await rm(to, { recursive: true, force: true });
    await cp(join(PACKAGE_DIR, folder, 'dist'), join(to, 'dist'), { recursive: true });
    await cp(join(PACKAGE_DIR, folder, 'package.json'), join(to, 'package.json'));
  }
}

/** The environment of a CI job that reports to `fake`. */
export function probaraEnv(fake: FakeProbara): Record<string, string> {
  return {
    PROBARA_API_TOKEN: TOKEN,
    PROBARA_PROJECT: 'SHOP',
    PROBARA_BASE_URL: fake.baseUrl,
    PROBARA_COMMIT: COMMIT,
    PROBARA_BRANCH: 'feat/button',
    STORYBOOK_DISABLE_TELEMETRY: '1',
    PROBARA_DEBUG: '1',
  };
}

function runNode(
  args: readonly string[],
  cwd: string,
  env: Record<string, string>,
): Promise<CommandRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ exitCode: code ?? -1, output: stripVTControlCharacters(output) });
    });
  });
}

/** A copy of a project of `test/fixtures/`, with the built package and the installs of this one in its `node_modules`. */
export async function createWorkspace(fixture: string): Promise<Workspace> {
  await buildWhenStale(STORYBOOK_BUILD);
  const dir = realpathSync(await mkdtemp(join(OTHER_INSTALL ?? tmpdir(), 'probara-storybook-')));
  await cp(join(FIXTURES_DIR, fixture), dir, { recursive: true });
  if (OTHER_INSTALL !== undefined) await installBuilt(OTHER_INSTALL);
  if (!isInstalled(ADDON)) {
    const main = join(dir, '.storybook/main.js');
    await writeFile(main, (await readFile(main, 'utf8')).replace(`'${ADDON}'`, ''));
  }
  if (OTHER_INSTALL !== undefined && isInstalled(ADDON)) await setAnnotations(dir);
  for (const name of [...INSTALLED.filter(isInstalled), '@probara/storybook']) {
    const link = join(dir, 'node_modules', name);
    await mkdir(dirname(link), { recursive: true });
    const isOwn = name === '@probara/storybook' && OTHER_INSTALL === undefined;
    await symlink(isOwn ? PACKAGE_DIR : installOf(name), link);
  }
  return {
    dir,
    node: (args, env = {}) => runNode(args, dir, env),
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}
