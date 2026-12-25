import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { buildWhenStale, STORYBOOK_BUILD } from '@probara/test-support/build';
import type { FakeProbara } from '@probara/test-support/fake-probara';

export const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
export const COMMIT = 'a'.repeat(40);

const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));
const INSTALLED = [
  '@storybook/addon-vitest',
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
  return realpathSync(join(PACKAGE_DIR, 'node_modules', name));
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
  const dir = realpathSync(await mkdtemp(join(tmpdir(), 'probara-storybook-')));
  await cp(join(FIXTURES_DIR, fixture), dir, { recursive: true });
  for (const name of [...INSTALLED, '@probara/storybook']) {
    const link = join(dir, 'node_modules', name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(name === '@probara/storybook' ? PACKAGE_DIR : installOf(name), link);
  }
  return {
    dir,
    node: (args, env = {}) => runNode(args, dir, env),
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}
