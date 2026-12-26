/**
 * Repeating the tests the project does not know, from the runner extension: a new test takes
 * Vitest's own `repeats`, whose bound is worked out once its first attempt ended. Each repeat starts
 * clean, and the test ends failed when any of them failed, as Vitest does; the reporter decides
 * whether one that also passed fails the run.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { createRepeatRules, type RepeatRules } from '@probara/core/metadata';
import type { ProbaraTaskMeta } from './attempts.js';
import { automationKeyOf, junitNameOf, vitestIdentity } from './identity.js';
import type { NewTestSettings } from './new-tests-key.js';

/** The parts of a Vitest suite or file the count reads. */
interface Block {
  readonly name: string;
  readonly type?: string;
  readonly tasks?: readonly (Block | RepeatableTask)[];
  readonly suite?: Block | undefined;
}

/** The parts of a Vitest test this module reads and sets. */
export interface RepeatableTask extends Block {
  readonly file?: (Block & { readonly filepath: string }) | undefined;
  mode?: string;
  /** `test.fails`: Vitest flips its outcome once every repeat ended. */
  readonly fails?: boolean | undefined;
  repeats?: unknown;
  result?: { state?: string; pending?: boolean | undefined } | undefined;
  meta: { probara?: ProbaraTaskMeta } & Record<string, unknown>;
}

interface RepeatState {
  startedAt: number | undefined;
  repeats: number | undefined;
  /** The repeat that runs, from 0. */
  repeat: number;
  failed: boolean;
}

export interface NewTestRunner {
  /** Before Vitest reads the options of a test: a new one gets its repeats. */
  beforeTest(test: RepeatableTask): void;
  /** Before each attempt of a test; `repeat` and `retry` count from 0. */
  beforeAttempt(test: RepeatableTask, repeat: number, retry: number): void;
  /** Once the body of an attempt ended, before its `afterEach` hooks. */
  afterBody(test: RepeatableTask): void;
  /** After the last attempt of a test. */
  afterTest(test: RepeatableTask): void;
}

function testsIn(block: Block): RepeatableTask[] {
  return (block.tasks ?? []).flatMap((task) =>
    task.type === 'suite' ? testsIn(task) : [task as RepeatableTask],
  );
}

function ancestorsOf(test: RepeatableTask): string[] {
  const names: string[] = [];
  for (let block = test.suite; block !== undefined && block !== test.file; block = block.suite) {
    names.unshift(block.name);
  }
  return names;
}

/** The settings a provided value carries; none for an empty or unreadable one. */
export function newTestSettingsOf(value: unknown): NewTestSettings | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  try {
    return JSON.parse(value) as NewTestSettings;
  } catch {
    return undefined;
  }
}

/** Adds the counts of a file to those of the other files, of every worker, and gives the totals. */
function addCounts(countsFile: string, tests: number, newTests: number): [number, number] {
  appendFileSync(countsFile, `${JSON.stringify([tests, newTests])}\n`);
  const totals: [number, number] = [0, 0];
  for (const line of readFileSync(countsFile, 'utf8').split('\n')) {
    try {
      const [all, fresh] = JSON.parse(line) as [number, number];
      totals[0] += all;
      totals[1] += fresh;
    } catch {
      // The last line is empty, or another worker is still writing it.
    }
  }
  return totals;
}

/** Notes how the attempt that ended did: one that skipped itself neither passed nor failed. */
function settle(test: RepeatableTask, passed: boolean): void {
  const attempt = test.meta.probara?.attempts?.at(-1);
  if (attempt !== undefined && attempt.skipped !== true) attempt.passed = passed;
}

export function createNewTestRunner(settings: NewTestSettings): NewTestRunner {
  const rules: RepeatRules = createRepeatRules(settings.plan);
  const repeating = new WeakMap<RepeatableTask, RepeatState>();
  /** Whether the tests of a file may be repeated: not while too many of the run look new. */
  const files = new WeakMap<object, boolean>();
  // Fake timers of a test may still be on when its next attempt starts.
  const { now } = Date;

  const isNew = (test: RepeatableTask): boolean => {
    if (test.file === undefined) return false;
    const name = junitNameOf(ancestorsOf(test), test.name);
    return rules.isNew({
      automationKey: automationKeyOf(test.file.filepath, name, settings),
      caseDisplayIds: vitestIdentity(test.file.filepath, name, settings).ids,
    });
  };

  const trusted = (file: Block): boolean => {
    let trust = files.get(file);
    if (trust === undefined) {
      const tests = testsIn(file).filter((test) => test.mode === 'run' || test.mode === 'queued');
      const [all, fresh] = addCounts(settings.countsFile, tests.length, tests.filter(isNew).length);
      trust = !rules.tooManyNew(fresh, all);
      files.set(file, trust);
    }
    return trust;
  };

  return {
    beforeTest(test) {
      if (test.mode !== 'run' && test.mode !== 'queued') return;
      if (test.file === undefined || !trusted(test.file)) return;
      if (test.repeats !== undefined || test.fails === true || rules.maxRepeats === 0) return;
      if (!isNew(test)) return;
      const state: RepeatState = {
        startedAt: undefined,
        repeats: undefined,
        repeat: 0,
        failed: false,
      };
      repeating.set(test, state);
      // Vitest compares its count with this bound before every repeat.
      test.repeats = {
        valueOf: () => {
          if (state.startedAt === undefined) return 0;
          if (state.repeats === undefined) {
            const told = (test.meta.probara?.attempts ?? []).flatMap((attempt) =>
              (attempt.lines ?? []).flatMap((line) =>
                line.type === 'message' ? [line.message] : [],
              ),
            );
            state.repeats = rules.staysNew(told) ? rules.repeatsAfter(now() - state.startedAt) : 0;
            if (state.repeats > 0) (test.meta.probara ??= {}).newTest = true;
          }
          return state.repeats;
        },
      };
    },
    beforeAttempt(test, repeat, retry) {
      const state = repeating.get(test);
      if (state === undefined) return;
      state.repeat = repeat;
      // Vitest retries a failure only, and takes its state back first.
      if (repeat + retry > 0) settle(test, retry === 0 && test.result?.state === 'pass');
      if (retry > 0) return;
      // Vitest read the bound already; what it reads of `repeats` later must be a plain option.
      test.repeats = undefined;
      state.startedAt ??= now();
      if (repeat > 0 && test.result?.state === 'fail') {
        state.failed = true;
        test.result.state = 'run';
      }
    },
    afterBody(test) {
      const state = repeating.get(test);
      if (state === undefined || state.repeat === 0 || test.result?.pending !== true) return;
      // Vitest would skip the whole test, and a failure of an earlier attempt with it.
      const attempt = test.meta.probara?.attempts?.at(-1);
      if (attempt !== undefined) attempt.skipped = true;
      test.result.pending = undefined;
      test.result.state = 'pass';
    },
    afterTest(test) {
      const state = repeating.get(test);
      if (state !== undefined) settle(test, test.result?.state === 'pass');
      if (state?.failed === true && test.result?.state === 'pass') test.result.state = 'fail';
    },
  };
}
