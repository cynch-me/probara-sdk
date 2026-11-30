/**
 * How the reporter hands the run of the test context to the worker processes. Playwright forks
 * its workers with the environment of the runner, after `onBegin` returned, but `onBegin` cannot
 * wait for the run to be created: the reporter names a file in {@link TEST_CONTEXT_FILE_ENV}
 * there, and writes the run into it once it is open. A worker waits for the file, a bounded time.
 */
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** The variable that names the file of the run, set by the reporter for its workers. */
export const TEST_CONTEXT_FILE_ENV = 'PROBARA_TEST_CONTEXT_FILE';

/** What the reporter writes: the run, and what the worker needs to build the reporter's keys. */
export interface TestContextRun {
  runUlid: string;
  rootDir: string;
  projectCodes: string[];
}

/** Set when `@probara/playwright-reporter/test-context` is loaded: Playwright loads test files in the runner before `onBegin`. */
const REQUESTED = Symbol.for('@probara/playwright-reporter/test-context');

/** Marks the test context as used by the tests of this process. */
export function requestTestContext(): void {
  (globalThis as Record<symbol, unknown>)[REQUESTED] = true;
}

/** Whether a test file of this run loaded the test context. */
export function testContextRequested(): boolean {
  return (globalThis as Record<symbol, unknown>)[REQUESTED] === true;
}

/** A new file for the run of the test context, in a directory of its own. */
export function createTestContextFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'probara-test-context-')), 'run.json');
}

/** Writes the run (or that there is none) at once: a worker never reads half a file. */
export function writeTestContextRun(file: string, run: TestContextRun | undefined): void {
  const partial = `${file}.partial`;
  writeFileSync(partial, JSON.stringify(run ?? {}));
  renameSync(partial, file);
}

/** Removes the file and its directory. */
export function removeTestContextFile(file: string): void {
  rmSync(dirname(file), { recursive: true, force: true });
}

function parseRun(text: string): TestContextRun | undefined {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null) return undefined;
  const { runUlid, rootDir, projectCodes } = value as Record<string, unknown>;
  if (typeof runUlid !== 'string' || typeof rootDir !== 'string' || !Array.isArray(projectCodes))
    return undefined;
  return {
    runUlid,
    rootDir,
    projectCodes: projectCodes.filter((code): code is string => typeof code === 'string'),
  };
}

/** How long a worker waits for the reporter to open the run, and how often it looks. */
export const TEST_CONTEXT_WAIT_MS = 30_000;
const POLL_MS = 25;

/**
 * The run the reporter wrote into `file`, waiting for it at most `waitMs`; `undefined` when the
 * reporter opened none, or the wait ran out. Never rejects.
 */
export async function readTestContextRun(
  file: string,
  waitMs = TEST_CONTEXT_WAIT_MS,
): Promise<TestContextRun | undefined> {
  const deadline = Date.now() + waitMs;
  try {
    while (!existsSync(file)) {
      if (Date.now() >= deadline) return undefined;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    return parseRun(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
