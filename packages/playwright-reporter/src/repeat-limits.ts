/**
 * How the reporter tells the copies of a new test whether to run. Playwright starts the copies of
 * `repeatEach` next to the first attempt, or before it ended, and a reporter cannot stop one: the
 * reporter writes how many repeats the first attempt allows into a folder that its workers know
 * by {@link REPEAT_LIMITS_ENV}, and the copy, in its worker, waits for the answer and ends without its
 * body when it is one too many (`repeats-fixture.ts`).
 */
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The variable that names the folder, set by the reporter for its workers. */
export const REPEAT_LIMITS_ENV = 'PROBARA_REPEAT_LIMITS_DIR';
/** The fixture that asks, which the reporter looks for in a test before it plans copies for it. */
export const REPEATS_FIXTURE = 'probaraRepeats';
/** The annotation of a copy that ended without running. */
export const LEFT_OUT_ANNOTATION = 'probara_repeat_left_out';

/** How long the copies of a test wait for a first attempt that does not begin. */
const FIRST_ATTEMPT_WAIT_MS = 60_000;
/** Longer than any first attempt that still allows a repeat: the reporter is gone. */
const ANSWER_WAIT_MS = 15 * 60_000;
const POLL_MS = 25;

function pathOf(folder: string, testId: string): string {
  return join(folder, `${encodeURIComponent(testId)}.json`);
}

/** Writes at once: a worker never reads half a file. */
function writeJson(path: string, value: unknown): void {
  writeFileSync(`${path}.partial`, JSON.stringify(value));
  renameSync(`${path}.partial`, path);
}

/** The first attempt of a new test, and its copies. */
export interface MeasuredTest {
  id: string;
  copyIds: readonly string[];
  /** The repeats its timeout allows, for copies whose first attempt cannot be waited for. */
  repeatsByTimeout: number;
}

/** The answers of one run, written by the reporter. */
export class RepeatLimits {
  private readonly folder = mkdtempSync(join(tmpdir(), 'probara-repeats-'));
  private readonly firstOf = new Map<string, MeasuredTest>();
  private readonly settled = new Set<string>();
  private readonly begun = new Set<string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    tests: readonly MeasuredTest[],
    /** The repeats after a first attempt that took `durationMs`. */
    private readonly repeatsAfter: (durationMs: number) => number,
  ) {
    for (const test of tests) {
      this.firstOf.set(test.id, test);
      for (const id of test.copyIds) {
        this.firstOf.set(id, test);
        writeJson(pathOf(this.folder, id), { first: test.id });
      }
    }
    process.env[REPEAT_LIMITS_ENV] = this.folder;
  }

  /** The tests of this process: a shard may hold the copies of a test and not its first attempt. */
  runsHere(testIds: ReadonlySet<string>): void {
    for (const test of new Set(this.firstOf.values())) {
      if (!testIds.has(test.id)) this.settle(test.id, test.repeatsByTimeout);
    }
  }

  /**
   * A test began. Its first attempt is measured by Playwright, not by a clock here: the time of
   * `beforeAll` and of the worker is no part of it.
   */
  began(testId: string): void {
    const test = this.firstOf.get(testId);
    if (test === undefined || this.begun.has(test.id)) return;
    if (testId === test.id) {
      this.begun.add(test.id);
      this.clear(test.id);
    } else if (!this.timers.has(test.id)) {
      const timer = setTimeout(() => {
        try {
          this.settle(test.id, test.repeatsByTimeout);
        } catch {
          // The copies give up waiting by themselves.
        }
      }, FIRST_ATTEMPT_WAIT_MS);
      this.timers.set(test.id, timer.unref());
    }
  }

  /** An attempt ended: the first one of a test decides, when it ran. */
  ended(testId: string, durationMs: number | undefined): void {
    if (this.firstOf.get(testId)?.id !== testId) return;
    this.settle(testId, durationMs === undefined ? 0 : this.repeatsAfter(durationMs));
  }

  close(): void {
    for (const id of [...this.timers.keys()]) this.clear(id);
    if (process.env[REPEAT_LIMITS_ENV] === this.folder) {
      Reflect.deleteProperty(process.env, REPEAT_LIMITS_ENV);
    }
    rmSync(this.folder, { recursive: true, force: true });
  }

  private clear(testId: string): void {
    clearTimeout(this.timers.get(testId));
    this.timers.delete(testId);
  }

  private settle(testId: string, repeats: number): void {
    this.clear(testId);
    if (this.settled.has(testId)) return;
    this.settled.add(testId);
    writeJson(pathOf(this.folder, testId), { repeats });
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Whether the copy `repeatEachIndex` of a test runs, once the first attempt says so. A copy the
 * reporter did not plan by the first attempt runs, as Playwright was told.
 */
export async function mayRepeat(testId: string, repeatEachIndex: number): Promise<boolean> {
  const folder = process.env[REPEAT_LIMITS_ENV];
  if (folder === undefined || folder === '' || repeatEachIndex === 0) return true;
  const copy = readJson(pathOf(folder, testId)) as { first?: unknown } | undefined;
  if (typeof copy?.first !== 'string') return true;
  const answer = pathOf(folder, copy.first);
  const deadline = Date.now() + ANSWER_WAIT_MS;
  while (Date.now() < deadline) {
    const limit = readJson(answer) as { repeats: number } | undefined;
    if (limit !== undefined) return repeatEachIndex <= limit.repeats;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}
