/**
 * Reads the reported tasks of one test file (Vitest's `TestModule`) into the facts `translate.ts`
 * takes: each execution of each test (see `executionsOf`), the failures the JUnit writer reports as
 * tests (a file that failed outside its tests, a suite whose hook threw), and whether the file never
 * got to run. Types only from
 * `vitest/node`: the reporter never imports Vitest at run time.
 */
import { normalizeTestFile } from '@probara/core';
import type { TestCase, TestModule, TestSuite } from 'vitest/node';
import {
  executionsOf,
  type AttemptError,
  type ConsoleEntry,
  type EndedTest,
  type Execution,
  type UserAnnotation,
} from './attempts.js';
import type { TestSelector } from './run-selection.js';
import type { ReportedError, ReportedFailure, ReportedTest } from './translate.js';

/** What one test file of the run holds, once read. */
export interface ModuleFacts {
  /** One entry per execution of each test, in the order they ran. */
  tests: ReportedTest[];
  failures: ReportedFailure[];
  /** `true` for a file that was queued or never started: it has no test to report. */
  neverRan: boolean;
  /** The tests Vitest retried or repeated whose attempts were not recorded. */
  unrecorded: number;
  /** The files of the annotate calls left out: the attempt each belongs to cannot be told apart (V-D68). */
  droppedFiles: number;
  /** The tests whose console output is left out: their tries cannot be told apart (V-D9). */
  droppedOutput: number;
  /** The tests of the run's cases, and those `runCasesOnly` left out of the report; both zero without a selection. */
  selected: number;
  deselected: number;
}

/** The message and stack of a Vitest error, as far as they are strings. */
function errorOf(error: { message?: unknown; stack?: unknown }): ReportedError {
  return {
    ...(typeof error.message === 'string' ? { message: error.message } : {}),
    ...(typeof error.stack === 'string' ? { stack: error.stack } : {}),
  };
}

/** The describes of a test, outermost first: its parents up to the file. */
function ancestorsOf(test: TestCase): string[] {
  const names: string[] = [];
  let parent: TestSuite | TestModule = test.parent;
  while (parent.type === 'suite') {
    names.unshift(parent.name);
    parent = parent.parent;
  }
  return names;
}

/** What a test's result says it ended with: its state, its note, its errors, its time, its retries, its console output. */
function endedOf(test: TestCase, logs: readonly ConsoleEntry[]): EndedTest {
  const result = test.result();
  const diagnostic = test.diagnostic();
  const probara = test.meta().probara;
  return {
    state: result.state,
    ...(result.state === 'skipped' && result.note !== undefined ? { note: result.note } : {}),
    errors: (result.errors ?? []).map((error): AttemptError => errorOf(error)),
    ...(diagnostic === undefined
      ? {}
      : { durationMs: diagnostic.duration, startedAt: diagnostic.startTime }),
    retryCount: diagnostic?.retryCount ?? 0,
    repeatCount: diagnostic?.repeatCount ?? 0,
    ...(probara?.lines === undefined ? {} : { lines: probara.lines }),
    linesTry: probara?.linesTry,
    annotations: test.annotations().map(annotationOf),
    ...(logs.length === 0 ? {} : { logs }),
  };
}

/** A Vitest annotation as the reporter reads it: its message, and the file of its `attachment`, if any. */
type Annotation = ReturnType<TestCase['annotations']>[number];

function annotationOf(annotation: Annotation): UserAnnotation {
  const attachment: unknown = annotation.attachment;
  if (typeof attachment !== 'object' || attachment === null) return { message: annotation.message };
  const { path, body, bodyEncoding, contentType } = attachment as Record<string, unknown>;
  return {
    message: annotation.message,
    file: {
      ...(typeof path === 'string' ? { path } : {}),
      ...(typeof body === 'string' ? { body } : {}),
      ...(typeof bodyEncoding === 'string' ? { bodyEncoding } : {}),
      ...(typeof contentType === 'string' ? { contentType } : {}),
    },
  };
}

/**
 * Whether a test runs concurrently: its own `concurrent` option, or the one of a describe block it is in (Vitest keeps
 * the mark of `describe.concurrent` on the block, read here through the reported tree).
 */
function concurrentOf(test: TestCase): boolean {
  if (test.options.concurrent === true) return true;
  let node: unknown = Reflect.get(test, 'parent');
  while (typeof node === 'object' && node !== null) {
    const options: unknown = Reflect.get(node, 'options');
    if (
      typeof options === 'object' &&
      options !== null &&
      Reflect.get(options, 'concurrent') === true
    ) {
      return true;
    }
    node = Reflect.get(node, 'parent');
  }
  return false;
}

/** Where a test is declared, when Vitest collected its location. */
function locationOf(test: TestCase): { line: number; column: number } | undefined {
  const location: unknown = Reflect.get(test, 'location');
  if (typeof location !== 'object' || location === null) return undefined;
  const { line, column } = location as { line?: unknown; column?: unknown };
  return typeof line === 'number' && typeof column === 'number' ? { line, column } : undefined;
}

/** A `retry` option: a count, or (Vitest 4.1 and later) an object with its `count`. */
function retryCountOf(retry: unknown): number | undefined {
  const count: unknown =
    typeof retry === 'object' && retry !== null ? Reflect.get(retry, 'count') : retry;
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : undefined;
}

/** How many times Vitest may retry a test: its own `retry` option, else the one of its project's config, else none. */
function retriesOf(test: TestCase): number {
  const own = retryCountOf(Reflect.get(test.options, 'retry'));
  if (own !== undefined) return own;
  const project: unknown = Reflect.get(test, 'project');
  const config: unknown =
    typeof project === 'object' && project !== null ? Reflect.get(project, 'config') : undefined;
  const configured =
    typeof config === 'object' && config !== null
      ? retryCountOf(Reflect.get(config, 'retry'))
      : undefined;
  return configured ?? 0;
}

/** The annotations of a test as Probara Snap shows them: each type, its message as the description, and where it is made. */
function snapAnnotationsOf(test: TestCase): NonNullable<ReportedTest['annotations']> {
  return test.annotations().map(({ type, message, location }) => ({
    type,
    ...(typeof message === 'string' && message !== '' ? { description: message } : {}),
    ...(location === undefined ? {} : { file: location.file, line: location.line }),
  }));
}

/** The native tags of a test (Vitest 4.1 and later): none where the API has no tags. */
function tagsOf(test: TestCase): string[] {
  const tags: unknown = Reflect.get(test, 'tags');
  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : [];
}

/**
 * The facts of one file of the run. `root` is the Vitest root, which the file's name is relative
 * to. Failures follow the JUnit writer: the file's own errors (a file that failed to import, or
 * failed outside its tests) are named by the file, and every suite (nested ones too) whose hook
 * threw is named by the suite.
 */
/**
 * The failure screenshots of a test, as the files Vitest saved: its `internal:failureScreenshot` artifacts (a browser's
 * failures, Vitest 4.0.11 and later), or the path Vitest 3 keeps in the test's meta. A test that passed has none (V-D18).
 */
function screenshotsOf(test: TestCase): string[] {
  const paths: string[] = [];
  const artifacts: unknown = typeof test.artifacts === 'function' ? test.artifacts() : [];
  if (Array.isArray(artifacts)) {
    for (const artifact of artifacts) {
      if (typeof artifact !== 'object' || artifact === null) continue;
      if (Reflect.get(artifact, 'type') !== 'internal:failureScreenshot') continue;
      const attachments: unknown = Reflect.get(artifact, 'attachments');
      if (!Array.isArray(attachments)) continue;
      for (const attachment of attachments) {
        const path: unknown =
          typeof attachment === 'object' && attachment !== null
            ? Reflect.get(attachment, 'path')
            : undefined;
        if (typeof path === 'string' && path !== '') paths.push(path);
      }
    }
  }
  const meta: unknown = Reflect.get(test.meta(), 'failScreenshotPath');
  if (typeof meta === 'string' && meta !== '' && !paths.includes(meta)) paths.push(meta);
  return paths;
}

/**
 * Which execution keeps which screenshot. Vitest saves one per failed try, in order, so the nth screenshot is the nth
 * failed execution's. With another count, every screenshot goes to the last failed execution: none is dropped (V-D18).
 */
function screenshotsByExecution(
  executions: readonly Execution[],
  shots: readonly string[],
): Map<Execution, string[]> {
  const owned = new Map<Execution, string[]>();
  const failed = executions.filter((execution) => execution.state === 'failed');
  if (shots.length === 0 || failed.length === 0) return owned;
  if (shots.length === failed.length) {
    failed.forEach((execution, index) => {
      const shot = shots[index];
      if (shot !== undefined) owned.set(execution, [shot]);
    });
    return owned;
  }
  const last = failed.at(-1);
  if (last !== undefined) owned.set(last, [...shots]);
  return owned;
}

export function factsOf(
  module: TestModule,
  root: string,
  consoleOf: (taskId: string) => readonly ConsoleEntry[] = () => [],
  selects?: TestSelector,
  attachScreenshots = true,
): ModuleFacts {
  const cases = [...module.children.allTests()];
  // The Vitest project the file ran in: the same file of two projects is two results, told apart by this (V-D13).
  const project = module.project.name;
  const tests: ReportedTest[] = [];
  let unrecorded = 0;
  let droppedFiles = 0;
  let droppedOutput = 0;
  let selected = 0;
  let deselected = 0;
  for (const test of cases) {
    const file = test.module.moduleId;
    const ancestors = ancestorsOf(test);
    // runCasesOnly (V-D15, R-V8): a test outside the cases of the run is left out, whatever its state, and counted.
    if (selects !== undefined) {
      if (!selects(file, ancestors, test.name)) {
        deselected += 1;
        continue;
      }
      selected += 1;
    }
    // Vitest gives each write to the test current in its worker, which is not always the test that wrote it when
    // tests run at once: the output of a concurrent test is left out and counted (V-D9).
    const concurrent = concurrentOf(test);
    const entries = consoleOf(test.id);
    const {
      executions,
      unrecorded: missing,
      dropped,
      droppedOutput: outputLeft,
    } = executionsOf(test.meta().probara?.attempts, endedOf(test, concurrent ? [] : entries));
    if (missing) unrecorded += 1;
    droppedFiles += dropped;
    droppedOutput += outputLeft + (concurrent && entries.length > 0 ? 1 : 0);
    const todo = test.options.mode === 'todo';
    const tags = tagsOf(test);
    const location = locationOf(test);
    const retries = retriesOf(test);
    const annotations = snapAnnotationsOf(test);
    const filesDir = test.meta().probara?.filesDir;
    const owned = attachScreenshots
      ? screenshotsByExecution(executions, screenshotsOf(test))
      : new Map<Execution, string[]>();
    for (const [index, execution] of executions.entries()) {
      const screenshots = owned.get(execution);
      tests.push({
        file,
        ancestors,
        title: test.name,
        todo,
        tags,
        ...(location === undefined ? {} : { location }),
        retries,
        ...(annotations.length === 0 ? {} : { annotations }),
        project,
        taskId: test.id,
        attempt: index + 1,
        newTest: test.meta().probara?.newTest === true,
        ...(filesDir === undefined ? {} : { filesDir }),
        ...execution,
        ...(screenshots === undefined ? {} : { screenshots }),
      });
    }
  }
  const failures: ReportedFailure[] = [];
  const fileErrors = module.errors();
  if (fileErrors.length > 0) {
    failures.push({
      file: module.moduleId,
      name: normalizeTestFile(module.moduleId, root),
      errors: fileErrors.map(errorOf),
      project: module.project.name,
    });
  }
  for (const suite of module.children.allSuites()) {
    const errors = suite.errors();
    if (errors.length > 0) {
      failures.push({
        file: module.moduleId,
        name: suite.name,
        errors: errors.map(errorOf),
        project: module.project.name,
      });
    }
  }
  const state = module.state();
  return {
    tests,
    failures,
    neverRan: cases.length === 0 && (state === 'queued' || state === 'pending'),
    unrecorded,
    droppedFiles,
    droppedOutput,
    selected,
    deselected,
  };
}
