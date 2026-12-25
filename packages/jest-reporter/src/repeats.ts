/**
 * Repeating the tests the project does not know (`repeatNewTests`), from the setup file: before the
 * first test of a file runs, each new test gets its copies in jest-circus's own state, right after
 * it; once the first of them ran, the copies its duration does not allow are taken out again. Jest
 * then runs and reports each copy as a test. Loaded inside the test sandbox:
 * `@probara/core/metadata` only.
 */
import { readFileSync } from 'node:fs';
import { createRepeatRules, type MetadataMessage } from '@probara/core/metadata';
import {
  appendRepeats,
  linesFileOf,
  readRepeats,
  type ChannelLine,
  type RepeatSettings,
} from './channel.js';
import { currentTest } from './current-test.js';
import { automationKeyOf, jestTestIdentity, namesProject } from './identity.js';
import { circusStateOf, rootBlockOf, testsOf, type CircusNode } from './selection.js';

/** What jest-circus keeps of a test, beyond what the selection reads. */
interface CircusTest extends CircusNode {
  parent?: CircusNode & { parent?: CircusNode };
  fn?: unknown;
  concurrent?: unknown;
  invocations?: number;
  startedAt?: number | null;
}

/** A new test and its copies: every one of them, and those that ran. */
interface Repeated {
  members: CircusTest[];
  decided: boolean;
}

/** The root hooks of a file that repeats its new tests. */
export interface RepeatHooks {
  beforeAll(): void;
  beforeEach(): void;
  afterEach(): void;
}

const EXPECT_STATE = Symbol.for('$$jest-matchers-object');
const RETRY_TIMES = Symbol.for('RETRY_TIMES');

/** How many snapshots the file compared or wrote so far. */
function snapshotsOf(global: typeof globalThis): number {
  const matchers = (global as unknown as Record<symbol, unknown>)[EXPECT_STATE] as
    { state?: { snapshotState?: Record<string, unknown> } } | undefined;
  const state = matchers?.state?.snapshotState;
  if (state === undefined) return 0;
  return ['matched', 'unmatched', 'added', 'updated'].reduce((sum, name) => {
    const count = state[name];
    return sum + (typeof count === 'number' ? count : 0);
  }, 0);
}

/** Whether the block of `node`, or one around it, is skipped. */
function inSkippedBlock(node: CircusTest): boolean {
  for (let block = node.parent; block !== undefined; block = block.parent as typeof block) {
    if (block.mode === 'skip') return true;
  }
  return false;
}

/** A test like `node` that did not run yet, whose attempts count from `invocations` on. */
function copyOf(node: CircusTest, invocations: number): CircusTest {
  return {
    ...node,
    invocations,
    ...{
      errors: [],
      retryReasons: [],
      unhandledRejectionErrorByPromise: new Map(),
      numPassingAsserts: 0,
      duration: null,
      startedAt: null,
      status: null,
      seenDone: false,
    },
  };
}

/** What the running test said of itself with `probara.id()` and `probara.noRepeat()`. */
function messagesOf(global: typeof globalThis, dir: string): MetadataMessage[] {
  const current = currentTest(global);
  if (current === undefined) return [];
  return readFileSync(linesFileOf(dir), 'utf8')
    .split('\n')
    .flatMap((text) => {
      if (!text.includes('"id"') && !text.includes('"noRepeat"')) return [];
      const line = JSON.parse(text) as ChannelLine;
      return line.type === 'message' && line.file === current.file && line.test === current.test
        ? [line.message]
        : [];
    });
}

/**
 * The hooks that repeat the new tests of the file at `file`. A test that uses snapshots is not
 * repeated (Jest counts the snapshots of one name on, so a copy would look for others), nor a
 * `test.concurrent`. None of the hooks throws.
 */
export function createRepeats(
  global: typeof globalThis,
  settings: RepeatSettings,
  file: string,
  dir: string,
): RepeatHooks {
  const rules = createRepeatRules(settings.plan);
  const groups = new Map<unknown, Repeated>();
  // Fake timers of a test may still be on in the hooks after it.
  const { now } = Date;
  let snapshots = 0;

  const isNew = (names: { ancestorTitles: readonly string[]; title: string }): boolean => {
    if (namesProject(names)) return false;
    return rules.isNew({
      automationKey: automationKeyOf(file, names, settings),
      caseDisplayIds: jestTestIdentity(file, names, settings).ids,
    });
  };

  const guarded = (action: () => void) => () => {
    try {
      action();
    } catch {
      // Never into Jest: the tests run as they were written.
    }
  };

  return {
    beforeAll: guarded(() => {
      const root = rootBlockOf(global);
      const state = circusStateOf(global);
      if (root === undefined || state === undefined || rules.maxRepeats === 0) return;
      const pattern = state.testNamePattern as RegExp | null | undefined;
      const runs = (node: CircusTest, name: string) =>
        node.mode !== 'skip' &&
        node.mode !== 'todo' &&
        !(state.hasFocusedTests === true && node.mode === undefined) &&
        !(pattern instanceof Object && !pattern.test(name)) &&
        !inSkippedBlock(node);
      const tests = testsOf(root, []).filter(({ node, names }) =>
        runs(node, [...names.ancestorTitles, names.title].join(' ')),
      );
      const fresh = tests.filter(({ names }) => isNew(names));
      appendRepeats(dir, { tests: tests.length, newTests: fresh.length });
      let [all, allNew] = [0, 0];
      for (const record of readRepeats(dir)) {
        if (!('tests' in record)) continue;
        all += record.tests;
        allNew += record.newTests;
      }
      if (rules.tooManyNew(allNew, all)) return;
      // A describe that Jest runs again as a whole keeps its own list of tests.
      const retried = state.describeRetryOptions as { size?: number } | undefined;
      if ((retried?.size ?? 0) > 0) return;
      const retries = (global as unknown as Record<symbol, unknown>)[RETRY_TIMES];
      const retryTimes = typeof retries === 'number' ? retries : 0;
      for (const { node: found } of fresh) {
        const node: CircusTest = found;
        const siblings = node.parent?.children;
        if (!Array.isArray(siblings) || node.concurrent === true) continue;
        const copies = Array.from({ length: rules.maxRepeats }, (_, index) =>
          copyOf(node, (index + 1) * (retryTimes + 1)),
        );
        siblings.splice(siblings.indexOf(node) + 1, 0, ...copies);
        const group = { members: [node, ...copies], decided: false };
        for (const member of group.members) groups.set(member, group);
      }
    }),
    beforeEach: guarded(() => {
      snapshots = snapshotsOf(global);
    }),
    afterEach: guarded(() => {
      const node = circusStateOf(global)?.currentlyRunningTest as CircusTest | null | undefined;
      const group = groups.get(node);
      if (node === null || node === undefined || group === undefined || group.decided) return;
      group.decided = true;
      const waiting = group.members.filter((member) => member !== node);
      let repeats = 0;
      try {
        const usesSnapshots = snapshotsOf(global) !== snapshots;
        if (
          !usesSnapshots &&
          typeof node.startedAt === 'number' &&
          rules.staysNew(messagesOf(global, dir))
        ) {
          repeats = rules.repeatsAfter(now() - node.startedAt);
        }
        if (repeats > 0) {
          const names = [node.name];
          for (let block = node.parent; block?.parent !== undefined;) {
            names.unshift(block.name);
            block = block.parent;
          }
          appendRepeats(dir, { repeated: [file, ...names.map(String)] });
        }
      } finally {
        const siblings = node.parent?.children;
        for (const copy of waiting.slice(repeats)) {
          // Jest 30 may have listed the tests of the block already: the mode keeps the copy from
          // running, and out of the block it is in no report.
          copy.mode = 'skip';
          if (Array.isArray(siblings)) siblings.splice(siblings.indexOf(copy), 1);
        }
      }
    }),
  };
}
