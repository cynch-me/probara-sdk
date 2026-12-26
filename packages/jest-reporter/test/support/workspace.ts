/**
 * A throwaway copy of the fixture project, laid out like a user's: `node_modules` holds a copy of
 * the built reporter (by its package name), `@probara/core` and `jest-junit`. Jest itself runs from
 * its bin, in each version the reporter supports. Commands run as child processes, without blocking
 * the event loop, so the fake Probara of the test can answer them.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const require = createRequire(__filename);
export const PACKAGE_DIR = join(__dirname, '..', '..');
const FIXTURES_DIR = join(__dirname, '..', 'fixtures');
export const CLI_BIN = join(
  dirname(require.resolve('@probara/cli/package.json')),
  'dist',
  'cli.js',
);
export const CORE_DIR = dirname(require.resolve('@probara/core/package.json'));
const JEST_JUNIT_DIR = dirname(require.resolve('jest-junit/package.json'));
const BABEL_COMMONJS = '@babel/plugin-transform-modules-commonjs';
const BABEL_COMMONJS_DIR = dirname(require.resolve(`${BABEL_COMMONJS}/package.json`));

/**
 * The Jest versions the end-to-end tests run: the oldest line of the peer range, and the latest,
 * each with its own `jest-environment-jsdom`.
 */
export const JEST_VERSIONS = [
  {
    name: 'Jest 29',
    dir: dirname(require.resolve('jest-29/package.json')),
    jsdom: dirname(require.resolve('jest-environment-jsdom-29/package.json')),
  },
  {
    name: 'Jest 30',
    dir: dirname(require.resolve('jest/package.json')),
    jsdom: dirname(require.resolve('jest-environment-jsdom/package.json')),
  },
] as const;

export type JestVersion = (typeof JEST_VERSIONS)[number];

/** A token that must never show up in any output. */
export const TOKEN = 'prb_test_T0KEN_must_never_leak_42';

export interface CommandRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** A command still running: its process, and what it printed so far on stdout and stderr. */
export interface RunningCommand {
  readonly child: ChildProcess;
  output(): string;
  /** Resolves once it exited. */
  readonly exited: Promise<void>;
}

export interface Workspace {
  readonly dir: string;
  /** `jest <args>` in the workspace, with only `env` (plus PATH and HOME) around it. */
  jest(args: readonly string[], env?: Record<string, string>): Promise<CommandRun>;
  /** The same, left running (`--watch`): the caller stops it. */
  startJest(args: readonly string[], env?: Record<string, string>): RunningCommand;
  /** The built `probara` bin in the workspace. */
  probara(args: readonly string[], env?: Record<string, string>): Promise<CommandRun>;
  remove(): Promise<void>;
}

/** The environment of a configured CI job reporting to `baseUrl`. */
export function probaraEnv(
  baseUrl: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    PROBARA_API_TOKEN: TOKEN,
    PROBARA_PROJECT: 'SHOP',
    PROBARA_BASE_URL: baseUrl,
    ...extra,
  };
}

/** Nothing of the real environment (CI variables, PROBARA_*, JEST_*) leaks in. */
function childEnv(env: Record<string, string>): Record<string, string> {
  return { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env };
}

/** `node <args>` in `cwd`, left running; its output accumulates. */
function startNode(
  args: readonly string[],
  cwd: string,
  env: Record<string, string>,
): RunningCommand {
  // A process that could not start (EMFILE) has no stdout nor stderr, and emits `error` only.
  const child: ChildProcess = spawn(process.execPath, args, { cwd, env: childEnv(env) });
  let output = '';
  const exited = new Promise<void>((resolve) => {
    child.on('error', (error) => {
      output += String(error);
      resolve();
    });
    child.on('close', () => {
      resolve();
    });
  });
  child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  return { child, output: () => output, exited };
}

/**
 * `node <args>` in `cwd`, with only `env` (plus PATH and HOME) around it. With `timeoutMs`, a
 * command still running then is killed, and the promise rejects with what it printed.
 */
export function runNode(
  args: readonly string[],
  cwd: string,
  env: Record<string, string>,
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<CommandRun> {
  return new Promise((resolve, reject) => {
    // A process that could not start (EMFILE) has no stdout nor stderr, and emits `error` only:
    // the listeners that end the promise and clear the timer come first.
    const child: ChildProcess = spawn(process.execPath, args, { cwd, env: childEnv(env) });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`node ${args.join(' ')} did not end in time, and was killed:\n${stderr}`));
      } else {
        resolve({ exitCode: code ?? -1, stdout, stderr });
      }
    });
    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    // Armed after the listeners that clear it: an `error` comes on a later tick at the soonest.
    if (timeoutMs !== undefined) {
      timer = setTimeout(
        () => {
          timedOut = true;
          child.kill('SIGKILL');
        },
        Math.max(timeoutMs, 0),
      );
    }
  });
}

/**
 * `args`, in band unless they choose how Jest runs the files (`--maxWorkers`, `--runInBand`, their
 * short forms, or a watch mode). The tests of the worker path name `--maxWorkers=2`; every other run
 * would only boot a worker per CPU, and those workers contend with the other test files for the CPUs.
 */
export function inBandUnlessChosen(args: readonly string[]): readonly string[] {
  const chosen = args.some((arg) => /^(--maxWorkers|-w|--runInBand|-i$|--watch)/.test(arg));
  return chosen ? args : ['--runInBand', ...args];
}

/** The `jest` bin of a version. */
export function jestBinOf(jest: JestVersion): string {
  return join(jest.dir, 'bin', 'jest.js');
}

/**
 * The `node_modules` of a project in `dir`, as a user's install lays it out: a copy of the built
 * reporter (by its package name), `@probara/core`, `jest-junit`, `jest-environment-jsdom` of
 * `jest`'s version and Babel's CommonJS transform.
 */
export async function installPackages(dir: string, jest: JestVersion): Promise<void> {
  await mkdir(join(dir, 'node_modules', '@probara'), { recursive: true });
  const reporterDir = join(dir, 'node_modules', '@probara', 'jest-reporter');
  await mkdir(reporterDir);
  await cp(join(PACKAGE_DIR, 'package.json'), join(reporterDir, 'package.json'));
  await cp(join(PACKAGE_DIR, 'dist'), join(reporterDir, 'dist'), { recursive: true });
  await symlink(CORE_DIR, join(dir, 'node_modules', '@probara', 'core'), 'junction');
  await symlink(JEST_JUNIT_DIR, join(dir, 'node_modules', 'jest-junit'), 'junction');
  await symlink(jest.jsdom, join(dir, 'node_modules', 'jest-environment-jsdom'), 'junction');
  await mkdir(join(dir, 'node_modules', '@babel'), { recursive: true });
  await symlink(BABEL_COMMONJS_DIR, join(dir, 'node_modules', BABEL_COMMONJS), 'junction');
}

/**
 * A copy of the fixture project `fixture` (a folder of `test/fixtures/`) for `jest`: `project`, the
 * reporter's, `helpers`, the `probara.*` one, `output`, the `captureOutput` one, `projects`, the
 * Jest `projects` one, `links`, the links and assignees one, or `selection`, the `runCasesOnly` one.
 */
export async function createWorkspace(
  jest: JestVersion,
  fixture: 'project' | 'helpers' | 'output' | 'projects' | 'links' | 'selection' = 'project',
): Promise<Workspace> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'probara-jest-workspace-')));
  await cp(join(FIXTURES_DIR, fixture), dir, { recursive: true });
  await installPackages(dir, jest);
  const jestBin = jestBinOf(jest);
  return {
    dir,
    jest: (args, env = {}) => runNode([jestBin, ...inBandUnlessChosen(args)], dir, env),
    startJest: (args, env = {}) => startNode([jestBin, ...args], dir, env),
    probara: (args, env = {}) => runNode([CLI_BIN, ...args], dir, env),
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}
