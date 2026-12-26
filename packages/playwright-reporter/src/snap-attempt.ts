/** What one attempt captured for Probara Snap, read from its attachments in the reporter. */
import { basename } from 'node:path';
import type { TestCase, TestResult, TestStep } from '@playwright/test/reporter';
import {
  snapCapturesOf,
  snapTestOf,
  type SnapExecution,
  type SnapScreenshotInput,
  type TestResultInput,
} from '@probara/core';
import { CASE_ANNOTATION } from './metadata.js';
import { annotationsOf } from './translate.js';

export interface AttemptSnaps {
  /** What `probaraSnap` and `probaraAriaSnapshot` captured, and the screenshots Playwright took by itself when they are asked for. */
  captures: SnapScreenshotInput[];
  /** The screenshots Playwright took of a failure. */
  failures: SnapScreenshotInput[];
}

/** How Playwright names the file of each screenshot it takes of a failure, one per page. */
const FAILURE_FILE = /^test-failed-(\d+)\.png$/;
/** The same of a test that passed, or that failed before its page did. */
const FINISHED_FILE = /^test-finished-(\d+)\.png$/;
/** What `merge-reports` calls either of them: a digest. */
const MERGED_FILE = /^[0-9a-f]{40}\.png$/;
const MAX_NAME = 255;

/** The steps in which a test attaches files of its own, such as `testInfo.attach`. */
const OWN_STEPS: readonly string[] = ['test.attach', 'attach', 'test.step'];

function nameOf(titlePath: readonly string[], index: number, state = ''): string {
  const suffix = `${state}${index === 0 ? '' : ` #${index + 1}`}`;
  return `${titlePath.join(' > ').slice(0, MAX_NAME - suffix.length)}${suffix}`;
}

/** The names of the screenshots of `count` pages, without the ones the test gave. */
function pageNamesOf(
  titlePath: readonly string[],
  count: number,
  given: ReadonlySet<string>,
): string[] {
  const names: string[] = [];
  for (let index = 0; names.length < count; index += 1) {
    const name = nameOf(titlePath, index);
    if (!given.has(name)) names.push(name);
  }
  return names;
}

/** The files the test attached itself, where its steps say so: Playwright from 1.50. */
function attachedByTest(steps: readonly TestStep[]): Set<unknown> {
  return new Set(
    steps.flatMap((step) => [
      ...(OWN_STEPS.includes(step.category)
        ? ((step as { attachments?: readonly unknown[] }).attachments ?? [])
        : []),
      ...attachedByTest(step.steps),
    ]),
  );
}

/**
 * Whether a file whose name says nothing is one Playwright took: it attaches its own to the hook that ends the test,
 * and the ones a test pushes to `testInfo.attachments` to another step or to none. Before 1.50 no step says.
 */
function mayBeAutomatic(steps: readonly TestStep[], attachment: unknown): boolean {
  const held = steps.map((step) => ({
    category: step.category,
    attachments: (step as { attachments?: readonly unknown[] }).attachments,
  }));
  return (
    held.every(({ attachments }) => attachments === undefined) ||
    held.some(
      ({ category, attachments }) => category === 'hook' && attachments?.includes(attachment),
    )
  );
}

/** What the project says of the pages of its tests. */
function pageFactsOf(
  test: TestCase,
): Pick<SnapScreenshotInput, 'browser' | 'viewport' | 'colorMode'> {
  const { browserName, defaultBrowserType, viewport, colorScheme } =
    test.parent.project()?.use ?? {};
  const browser = browserName ?? defaultBrowserType;
  return {
    ...(browser === undefined ? {} : { browser }),
    ...(viewport == null ? {} : { viewport: { width: viewport.width, height: viewport.height } }),
    ...(colorScheme === 'light' || colorScheme === 'dark' ? { colorMode: colorScheme } : {}),
  };
}

/** The attachments and the test facts as core reads them. A JSON report holds a body as base64. */
export function snapsOfAttempt(
  test: TestCase,
  result: TestResult,
  input: TestResultInput,
  {
    automatic,
    ...run
  }: Pick<SnapExecution, 'rootDir' | 'automationLibrary' | 'project'> & {
    /** Whether the screenshots Playwright takes by itself are captures too. */
    automatic: boolean;
  },
): AttemptSnaps {
  const { line, column } = test.location;
  const execution: SnapExecution = {
    ...run,
    retry: result.retry,
    line,
    column,
    retries: test.retries,
    annotations: annotationsOf(test, result)
      .filter(({ type }) => type !== CASE_ANNOTATION)
      .map(({ type, description, location }) => ({
        type,
        description,
        file: location?.file,
        line: location?.line,
      })),
    tags: (test as { tags?: readonly string[] }).tags ?? [],
  };
  const attachments = result.attachments.map(({ name, contentType, path, body }) => ({
    name,
    contentType,
    ...(path === undefined ? {} : { path }),
    ...(body === undefined
      ? {}
      : { body: typeof body === 'string' ? Buffer.from(body, 'base64') : body }),
  }));
  const repeat = (test as { repeatEachIndex?: number }).repeatEachIndex ?? 0;
  const trace = attachments.find(({ name, path }) => name === 'trace' && path !== undefined)?.path;
  const attempt = {
    ...(repeat > 0 ? { repeat } : {}),
    ...(trace === undefined ? {} : { trace }),
  };
  const taken = snapTestOf(input, execution);
  const captures = snapCapturesOf(attachments, taken, execution);
  const theirs = attachedByTest(result.steps);
  /** Playwright attaches them in no order: the number in the name of a file is the one of its page. */
  const screenshots = (own: RegExp, isMerged: boolean) =>
    result.attachments
      .flatMap((attachment) => {
        const { name, path } = attachment;
        if (name !== 'screenshot' || path === undefined || theirs.has(attachment)) return [];
        const page = own.exec(basename(path))?.[1];
        const isUnnamed = isMerged && MERGED_FILE.test(basename(path));
        if (page === undefined && !(isUnnamed && mayBeAutomatic(result.steps, attachment))) {
          return [];
        }
        return [{ path, page: Number(page ?? 0) }];
      })
      .sort((one, other) => one.page - other.page)
      .map(({ path }) => path);
  const failed = result.status !== test.expectedStatus && result.status !== 'skipped';
  const finished = automatic ? screenshots(FINISHED_FILE, !failed) : [];
  const names = pageNamesOf(
    taken.titlePath ?? [],
    finished.length,
    new Set(captures.map(({ name }) => name)),
  );
  return {
    captures: [
      ...captures,
      ...finished.map((path, index) => ({
        name: names[index] ?? '',
        path,
        ...pageFactsOf(test),
        ...(run.automationLibrary === undefined
          ? {}
          : { automationLibrary: run.automationLibrary }),
        test: { ...taken, captureIndex: captures.length + index },
      })),
    ].map((capture) => ({ ...capture, ...attempt })),
    failures: screenshots(FAILURE_FILE, failed).map((path, index) => ({
      name: nameOf(taken.titlePath ?? [], index, ' (failed)'),
      kind: 'failure',
      path,
      test: taken,
      ...attempt,
    })),
  };
}
