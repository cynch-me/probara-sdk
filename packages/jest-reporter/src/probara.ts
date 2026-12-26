/**
 * `probara.*`: what a Jest test tells the reporter about itself, from its body or its `beforeEach`
 * and `afterEach` hooks. Every helper applies to the running attempt only, and never throws into
 * the test: a wrong argument, or a call while no test runs, is one warning the reporter logs.
 * Without the reporter, every helper does nothing, and `probara.step()` still runs its body.
 *
 * Loaded inside Jest's test sandbox: Node built-ins and `@probara/core/metadata` only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { copyFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { types } from 'node:util';
// Types from the main entry: the declarations then resolve without `exports` too (TypeScript's
// node10 resolution, the default of `"module": "commonjs"`). Nothing of it loads at run time.
import type { MetadataMessage, MetadataValues } from '@probara/core';
import { createMetadataRecorder } from '@probara/core/metadata';
import {
  appendLine,
  CHANNEL_VARIABLE,
  FILES_FOLDER,
  type AttemptRef,
  type ChannelLine,
  type StepError,
} from './channel.js';
import { currentTest, currentTestFile, runnerProblem, type CurrentTest } from './current-test.js';

/** A file for `probara.attach()`: a file on disk, or content in memory. */
export type ProbaraAttachment =
  | { name: string; path: string; contentType?: string }
  | { name: string; body: string | Uint8Array; contentType?: string };

/** Values of `probara.parameters()` and `probara.fields()`; numbers and booleans become strings. */
export type ProbaraValues = MetadataValues;

/** What a step of the case a report creates expects, and the data it uses. */
export interface ProbaraStepOptions {
  /** The expected result of the step. */
  expected?: string;
  /** The data the step uses. */
  data?: string;
}

/** The helpers; each metadata helper returns them, so calls chain. */
export interface Probara {
  /** Links the test to existing cases (`'PRB-12'`, `['PRB-12', 'PRB-13']`), with its other ids. */
  id(ids: string | readonly string[]): Probara;
  /** The title of the case the report creates. Never changes the automation key. */
  title(title: string): Probara;
  /** The suite path of the case the report creates (`'Payments'`, `['Payments', 'Cards']`). */
  suite(path: string | readonly string[]): Probara;
  /** A comment, written first in the notes of the result, before the error. */
  comment(comment: string): Probara;
  /**
   * The status the result is sent with, by its slug in the organization (`'known_issue'`), whatever
   * the test does: it wins over `statusMapping`. The last call wins.
   */
  status(slug: string): Probara;
  /** Leaves this attempt out: it is not reported. */
  ignore(): Probara;
  /**
   * The test runs once, even when Probara does not know it yet and the project repeats new tests:
   * for a test that cannot run twice.
   */
  noRepeat(): Probara;
  /** Parameters shown with the result, merged by name. Never part of the automation key. */
  parameters(parameters: ProbaraValues): Probara;
  /** Tags of the case, accumulated: a case that exists gets the ones it does not have. */
  tags(...tags: string[]): Probara;
  /**
   * Fields of the case the report creates (`description`, `severity`, `priority`, `type`, `layer`,
   * `behavior`, `preconditions`, `postconditions`, or a custom field name), merged by name.
   */
  fields(fields: ProbaraValues): Probara;
  /**
   * A link shown with the result (`'https://ci.example.com/build/12'`, named `'Build'`): an absolute
   * http(s) URL, and an optional name.
   */
  link(url: string, name?: string): Probara;
  /**
   * An issue of the result (`'SHOP-7'`): a link built with the reporter's `issueUrlTemplate`
   * (`%s` is the id, URL-encoded), named by the id. Without a template it is dropped, with a warning.
   */
  issue(id: string): Probara;
  /**
   * Attaches a file or a body to the attempt (to the running `probara.step()`, if any). The file is
   * copied when called: deleting it afterwards loses nothing. A relative path is read from the
   * working directory.
   */
  attach(attachment: ProbaraAttachment): Promise<void>;
  /**
   * A step of the attempt: runs `body` and returns what it returns, rethrowing its error; the step
   * passes, or fails with that error. For a promise (an async body) it returns a promise that
   * settles the same way once the step ended: a rejection the test never awaits is still an
   * unhandled rejection, which fails the test, exactly as without the reporter (and it is not the
   * very promise the body returned). Another thenable (a supertest request, a query builder) is
   * returned as is and never started here: its step ends when the body returns. Steps nest as they
   * run. The outermost steps are the steps of the case the report creates, with `expected` and
   * `data`. Without a body, a step that passed.
   */
  step<T = void>(title: string, body?: () => T, options?: ProbaraStepOptions): T;
}

/** Where the helpers write and which attempt runs. */
export interface ProbaraContext {
  /** The channel directory, while the reporter runs; `undefined` makes every helper a no-op. */
  channel(): string | undefined;
  /** The test attempt running now, if any. */
  currentTest(): CurrentTest | undefined;
  /** The test file running now, even outside a test, to name it in a warning. */
  testFile?(): string | undefined;
  /** Why no test can ever be found (not jest-circus), rather than that none runs now. */
  runnerProblem?(): string | undefined;
}

/** Where a call happens that belongs to no test. */
const OUTSIDE_TEST = 'only works while a test runs (in a test, or a beforeEach or afterEach hook)';

/** The running step, for its children and the files attached inside it. */
interface StepScope {
  ref: AttemptRef;
  step: string;
}

/** Real time: `performance` of Node, never the one fake timers replace on the global. */
const now = performance.now.bind(performance);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Whether `value` is a promise, of any realm (the test sandbox's too). Watching it settle has no
 * effect of its own; calling `then()` of another thenable may start it (a supertest request sends
 * itself) or break it (a second `then()`).
 */
function isPromise(value: unknown): value is Promise<unknown> {
  return types.isPromise(value);
}

/**
 * The key of the step context on Node's own `AsyncLocalStorage` class, which every test file of a
 * process shares (Jest gives each file its own copy of this module, but Node's built-ins once): one
 * storage per process, never one per test file, which Node would keep enabled for good. Every copy
 * of the helpers in the process, of any version, finds it: a change to the shape of `StepScope`
 * takes a new version in the key (`v2`), and a scope of another shape is no running step.
 */
const STEPS_KEY = Symbol.for('@probara/jest-reporter/steps/v1');

/** The step context of this process, created by the first copy of the helpers that needs it. */
function stepStorage(): AsyncLocalStorage<StepScope> {
  const holder = AsyncLocalStorage as unknown as Record<symbol, unknown>;
  const shared = holder[STEPS_KEY];
  if (shared instanceof AsyncLocalStorage) return shared as AsyncLocalStorage<StepScope>;
  const created = new AsyncLocalStorage<StepScope>();
  try {
    Object.defineProperty(holder, STEPS_KEY, { value: created });
  } catch {
    // A frozen class: this copy keeps its own.
  }
  return created;
}

function sameAttempt(a: Partial<AttemptRef>, b: AttemptRef): boolean {
  return a.file === b.file && a.test === b.test && a.attempt === b.attempt;
}

function messageOf(error: unknown): string {
  return isRecord(error) && typeof error.message === 'string' ? error.message : String(error);
}

/** An error as a step keeps it; errors of another realm (the sandbox's) included. */
function stepErrorOf(error: unknown): StepError {
  if (!isRecord(error)) return { message: String(error) };
  return {
    ...(typeof error.message === 'string' ? { message: error.message } : {}),
    ...(typeof error.stack === 'string' ? { stack: error.stack } : {}),
  };
}

/** The helpers, writing to the channel `context` names, for the test it says runs. */
export function createProbara(context: ProbaraContext): Probara {
  const steps = stepStorage();
  /** Helpers that already warned about a call outside a test: one warning each. */
  const warnedOutside = new Set<string>();

  function write(dir: string, line: ChannelLine): void {
    appendLine(dir, line);
  }

  /**
   * One warning, for the reporter to log, naming the test (or else the file) it came from; lost,
   * silently, if even that cannot be written.
   */
  function warn(message: string, test?: CurrentTest): void {
    const dir = context.channel();
    if (dir === undefined) return;
    try {
      const file = test?.file ?? context.testFile?.();
      write(dir, {
        type: 'warning',
        message,
        ...(file === undefined ? {} : { file }),
        ...(test === undefined ? {} : { test: test.test }),
      });
    } catch {
      // The channel is gone: nothing can reach the reporter any more.
    }
  }

  /** The channel and the running attempt, or `undefined` (after a warning outside a test). */
  function target(helper: string): { dir: string; ref: AttemptRef } | undefined {
    const dir = context.channel();
    if (dir === undefined) return undefined;
    const test = context.currentTest();
    if (test === undefined) {
      const problem = context.runnerProblem?.();
      // The runner's problem once for every helper; otherwise once per helper.
      const once = problem === undefined ? helper : '';
      if (!warnedOutside.has(once)) {
        warnedOutside.add(once);
        warn(problem ?? `probara.${helper}() ${OUTSIDE_TEST}`);
      }
      return undefined;
    }
    return { dir, ref: { file: test.file, test: test.test, attempt: test.attempt } };
  }

  /**
   * The step of the attempt `ref` running in this async context. A step of another attempt (left
   * running by an earlier test) is none: nothing nests under it, nor is attached to it.
   */
  function runningStep(ref: AttemptRef): string | undefined {
    // Another copy of the helpers may have stored it: trusted only in the shape this one writes.
    const scope: unknown = steps.getStore();
    if (!isRecord(scope) || !isRecord(scope.ref) || typeof scope.step !== 'string')
      return undefined;
    return sameAttempt(scope.ref, ref) ? scope.step : undefined;
  }

  const recorder = createMetadataRecorder(
    (message: MetadataMessage) => {
      const found = target(message.type);
      if (found !== undefined) write(found.dir, { ...found.ref, type: 'message', message });
    },
    (message) => {
      warn(message, context.currentTest());
    },
  );

  /** Copies the file or writes the body of `attachment` into the channel, and records it. */
  function attachNow(attachment: unknown): void {
    if (!isRecord(attachment) || typeof attachment.name !== 'string') {
      warn('probara.attach() takes { name, path } or { name, body }', context.currentTest());
      return;
    }
    const { name, path, body, contentType } = attachment;
    const found = target('attach');
    if (found === undefined) return;
    const { dir, ref } = found;
    const fail = (reason: string) => {
      warn(`probara.attach() could not attach "${name}": ${reason}`, context.currentTest());
    };
    if (contentType !== undefined && typeof contentType !== 'string') {
      fail('its contentType is not a string');
      return;
    }
    const copy = randomUUID();
    const destination = join(dir, FILES_FOLDER, copy);
    let source: Pick<Extract<ChannelLine, { type: 'attachment' }>, 'source' | 'body'>;
    try {
      if (typeof path === 'string') {
        const absolute = resolve(process.cwd(), path);
        copyFileSync(absolute, destination);
        source = { source: basename(absolute) };
      } else if (typeof body === 'string') {
        writeFileSync(destination, body);
        source = { body: 'text' };
      } else if (ArrayBuffer.isView(body)) {
        // Any view, of any realm (a Buffer is not a Uint8Array of the sandbox's).
        writeFileSync(destination, new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
        source = { body: 'bytes' };
      } else {
        fail('it has neither a path nor a body');
        return;
      }
    } catch (error) {
      fail(messageOf(error));
      return;
    }
    const step = runningStep(ref);
    write(dir, {
      ...ref,
      type: 'attachment',
      ...(step === undefined ? {} : { step }),
      name,
      ...(contentType === undefined ? {} : { contentType }),
      copy,
      ...source,
    });
  }

  /** Records the start of a step; its scope, or `undefined` when it is not recorded. */
  function startStep(title: unknown, body: unknown, options: unknown): StepScope | undefined {
    const test = context.currentTest();
    let given: { expected?: unknown; data?: unknown } = {};
    if (isRecord(options)) given = options;
    else if (options !== undefined) {
      warn('probara.step() takes its options as an object ({ expected, data })', test);
    }
    if (body !== undefined && typeof body !== 'function') {
      warn('probara.step() takes a function as its body', test);
    }
    const declared =
      recorder.caseStep(title, given.expected, given.data) ??
      (typeof title === 'string' ? { action: title } : undefined);
    if (declared === undefined) return undefined;
    const found = target('step');
    if (found === undefined) return undefined;
    const { dir, ref } = found;
    const parent = runningStep(ref);
    const step = randomUUID();
    write(dir, {
      ...ref,
      type: 'step-start',
      step,
      ...(parent === undefined ? {} : { parent }),
      ...declared,
    });
    return { ref, step };
  }

  /** Records the end of a started step; never throws. */
  function endStep(
    scope: StepScope | undefined,
    started: number,
    status: 'passed' | 'failed',
    error?: unknown,
  ): void {
    if (scope === undefined) return;
    const dir = context.channel();
    if (dir === undefined) return;
    try {
      write(dir, {
        ...scope.ref,
        type: 'step-end',
        step: scope.step,
        status,
        durationMs: now() - started,
        ...(status === 'failed' ? { error: stepErrorOf(error) } : {}),
      });
    } catch {
      // The step stays unfinished: the reporter fails it.
    }
  }

  /** Runs a helper; whatever goes wrong inside is a warning, never an error of the test. */
  function guarded(helper: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      warn(`probara.${helper}() could not be recorded: ${messageOf(error)}`, context.currentTest());
    }
  }

  const probara: Probara = {
    id(ids) {
      guarded('id', () => {
        recorder.id(ids);
      });
      return probara;
    },
    title(title) {
      guarded('title', () => {
        recorder.title(title);
      });
      return probara;
    },
    suite(path) {
      guarded('suite', () => {
        recorder.suite(path);
      });
      return probara;
    },
    comment(comment) {
      guarded('comment', () => {
        recorder.comment(comment);
      });
      return probara;
    },
    status(slug) {
      guarded('status', () => {
        recorder.status(slug);
      });
      return probara;
    },
    ignore() {
      guarded('ignore', () => {
        recorder.ignore();
      });
      return probara;
    },
    noRepeat() {
      guarded('noRepeat', () => {
        recorder.noRepeat();
      });
      return probara;
    },
    parameters(parameters) {
      guarded('parameters', () => {
        recorder.parameters(parameters);
      });
      return probara;
    },
    tags(...tags) {
      guarded('tags', () => {
        recorder.tags(...tags);
      });
      return probara;
    },
    fields(fields) {
      guarded('fields', () => {
        recorder.fields(fields);
      });
      return probara;
    },
    link(url, name) {
      guarded('link', () => {
        recorder.link(url, name);
      });
      return probara;
    },
    issue(id) {
      guarded('issue', () => {
        recorder.issue(id);
      });
      return probara;
    },
    attach(attachment) {
      guarded('attach', () => {
        attachNow(attachment);
      });
      return Promise.resolve();
    },
    step<T = void>(title: string, body?: () => T, options?: ProbaraStepOptions): T {
      let scope: StepScope | undefined;
      guarded('step', () => {
        scope = startStep(title, body, options);
      });
      const started = now();
      if (typeof body !== 'function') {
        endStep(scope, started, 'passed');
        return undefined as T;
      }
      let result: T;
      try {
        result = scope === undefined ? body() : steps.run(scope, body);
      } catch (error) {
        endStep(scope, started, 'failed', error);
        throw error;
      }
      if (scope === undefined || !isPromise(result)) {
        endStep(scope, started, 'passed');
        return result;
      }
      // The chain that ends the step and settles like the body's promise: a rejection the test
      // never handles stays an unhandled rejection, as without the reporter. A promise has no lazy
      // then() to start, so only its identity changes.
      const ended = scope;
      return result.then(
        (value: unknown) => {
          endStep(ended, started, 'passed');
          return value;
        },
        (error: unknown) => {
          endStep(ended, started, 'failed', error);
          throw error;
        },
      ) as T;
    },
  };
  return probara;
}

/**
 * The helpers of the running Jest test: `const { probara } = require('@probara/jest-reporter')`,
 * or `import { probara } from '@probara/jest-reporter'`.
 */
export const probara: Probara = createProbara({
  channel: () => {
    const dir = process.env[CHANNEL_VARIABLE];
    return dir === undefined || dir === '' ? undefined : dir;
  },
  currentTest: () => currentTest(globalThis),
  testFile: () => currentTestFile(globalThis),
  runnerProblem: () => runnerProblem(globalThis),
});
