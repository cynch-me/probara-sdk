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

/** A new test, or a new serial group: it repeats whole, or not at all. */
export interface MeasuredUnit {
  /** The id of the first of its tests, which names its answer. */
  id: string;
  /** The first copy of its tests. */
  tests: readonly { id: string; timeout: number }[];
  /** Every other copy of its tests. */
  copyIds: readonly string[];
  /** The repeats its timeouts allow, for copies whose first attempt cannot be waited for. */
  repeatsByTimeout: number;
}

/** How an attempt of a test ended. */
export interface EndedAttempt {
  retry: number;
  outcome: 'ran' | 'failed' | 'skipped';
  durationMs: number;
  /** Whether Playwright retries it before it starts another test. */
  retriesNext: boolean;
}

/** The time of the tests of a serial group in one of its tries. */
interface Try {
  retry: number;
  failed: boolean;
  /** By test; none for one that skipped itself. */
  times: Map<string, number | undefined>;
}

/** The answers of one run, written by the reporter. */
export class RepeatLimits {
  private readonly folder = mkdtempSync(join(tmpdir(), 'probara-repeats-'));
  private readonly units = new Map<string, MeasuredUnit>();
  private readonly answers = new Map<string, number>();
  private readonly tries = new Map<string, Try>();
  private readonly begun = new Set<string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    units: readonly MeasuredUnit[],
    /** The repeats after a first attempt that took `durationMs`. */
    private readonly repeatsAfter: (durationMs: number) => number,
  ) {
    for (const unit of units) {
      for (const { id } of unit.tests) this.units.set(id, unit);
      for (const id of unit.copyIds) {
        this.units.set(id, unit);
        writeJson(pathOf(this.folder, id), { first: unit.id });
      }
    }
    process.env[REPEAT_LIMITS_ENV] = this.folder;
  }

  /** The tests of this process: a shard may hold the copies of a test and not its first attempt. */
  runsHere(testIds: ReadonlySet<string>): void {
    for (const unit of new Set(this.units.values())) {
      if (!unit.tests.some(({ id }) => testIds.has(id))) this.settle(unit, unit.repeatsByTimeout);
    }
  }

  /** Whether the first attempt of a test still decides how many of its copies run. */
  asks(testId: string): boolean {
    return this.units.get(testId)?.tests.some(({ id }) => id === testId) === true;
  }

  /** Whether the copy `repeatEachIndex` of a test was one too many. */
  leavesOut(testId: string, repeatEachIndex: number): boolean {
    const answer = this.answers.get(this.units.get(testId)?.id ?? '');
    return answer !== undefined && repeatEachIndex > answer;
  }

  /**
   * A test began. Its first attempt is measured by Playwright, not by a clock here: the time of
   * `beforeAll` and of the worker is no part of it.
   */
  began(testId: string, retry: number): void {
    const unit = this.units.get(testId);
    if (unit === undefined) return;
    if (this.asks(testId)) {
      const last = this.tries.get(unit.id);
      // Playwright begins and ends the rest of a group that failed, too, without running it.
      if (last?.failed === true && last.retry === retry) return;
      this.begun.add(unit.id);
      this.clear(unit.id);
    } else if (!this.begun.has(unit.id)) this.waitFor(unit);
  }

  /**
   * An attempt ended. That of a test decides alone. A serial group decides with a try that ran whole:
   * a failure leaves the rest of it out, so the next try is waited for, and after the last one the
   * tests that did not run count as long as they may take.
   */
  ended(testId: string, attempt: EndedAttempt): void {
    const unit = this.units.get(testId);
    if (unit === undefined || !this.asks(testId)) return;
    const { retry, outcome, durationMs, retriesNext } = attempt;
    if (unit.tests.length === 1) {
      this.settle(unit, outcome === 'skipped' ? 0 : this.repeatsAfter(durationMs));
      return;
    }
    let current = this.tries.get(unit.id);
    if (current?.retry !== retry) {
      current = { retry, failed: false, times: new Map() };
      this.tries.set(unit.id, current);
    }
    if (current.failed) return;
    current.times.set(testId, outcome === 'skipped' ? undefined : durationMs);
    current.failed = outcome === 'failed';
    if (current.failed && retriesNext) {
      this.waitFor(unit);
      return;
    }
    const { times } = current;
    const missing = unit.tests.filter(({ id }) => !times.has(id));
    if (missing.length > 0 && !current.failed) return;
    const spent = [
      ...[...times.values()].filter((time) => time !== undefined),
      ...missing.map(({ timeout }) => (timeout > 0 ? timeout : Infinity)),
    ];
    const total = spent.reduce((sum, time) => sum + time, 0);
    this.settle(unit, spent.length === 0 ? 0 : this.repeatsAfter(total));
  }

  /** The first attempt of a test says that it never repeats. */
  never(testId: string): void {
    const unit = this.units.get(testId);
    if (unit !== undefined && this.asks(testId)) this.settle(unit, 0);
  }

  close(): void {
    for (const id of [...this.timers.keys()]) this.clear(id);
    if (process.env[REPEAT_LIMITS_ENV] === this.folder) {
      Reflect.deleteProperty(process.env, REPEAT_LIMITS_ENV);
    }
    rmSync(this.folder, { recursive: true, force: true });
  }

  /** Goes by the timeouts when no first attempt begins for a while. */
  private waitFor(unit: MeasuredUnit): void {
    if (this.timers.has(unit.id)) return;
    const timer = setTimeout(() => {
      try {
        this.settle(unit, unit.repeatsByTimeout);
      } catch {
        // The copies give up waiting by themselves.
      }
    }, FIRST_ATTEMPT_WAIT_MS);
    this.timers.set(unit.id, timer.unref());
  }

  private clear(unitId: string): void {
    clearTimeout(this.timers.get(unitId));
    this.timers.delete(unitId);
  }

  private settle(unit: MeasuredUnit, repeats: number): void {
    this.clear(unit.id);
    if (this.answers.has(unit.id)) return;
    this.answers.set(unit.id, repeats);
    writeJson(pathOf(this.folder, unit.id), { repeats });
  }
}

/** What this worker was told, by copy: every test of a serial group goes by one answer. */
const told = new Map<string, Promise<boolean>>();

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
  const asked = JSON.stringify([folder, copy.first, repeatEachIndex]);
  const answer = told.get(asked) ?? answerOf(pathOf(folder, copy.first), repeatEachIndex);
  told.set(asked, answer);
  return answer;
}

async function answerOf(answer: string, repeatEachIndex: number): Promise<boolean> {
  const deadline = Date.now() + ANSWER_WAIT_MS;
  while (Date.now() < deadline) {
    const limit = readJson(answer) as { repeats: number } | undefined;
    if (limit !== undefined) return repeatEachIndex <= limit.repeats;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}
