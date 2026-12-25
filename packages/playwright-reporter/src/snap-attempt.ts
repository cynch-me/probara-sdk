/** What one attempt captured for Probara Snap, read from its attachments in the reporter. */
import { basename } from 'node:path';
import type { TestCase, TestResult } from '@playwright/test/reporter';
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
const FAILURE_FILE = /^test-failed-\d+\.png$/;
/** The same of a test that passed, or that failed before its page did. */
const FINISHED_FILE = /^test-finished-\d+\.png$/;
/** What `merge-reports` calls either of them: a digest. */
const MERGED_FILE = /^[0-9a-f]{40}\.png$/;
const MAX_NAME = 255;

function nameOf(titlePath: readonly string[], index: number, state = ''): string {
  const suffix = `${state}${index === 0 ? '' : ` #${index + 1}`}`;
  return `${titlePath.join(' > ').slice(0, MAX_NAME - suffix.length)}${suffix}`;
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
    annotations: annotationsOf(test, result).filter(({ type }) => type !== CASE_ANNOTATION),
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
  const taken = snapTestOf(input, execution);
  const repeat = (test as { repeatEachIndex?: number }).repeatEachIndex ?? 0;
  const trace = attachments.find(({ name, path }) => name === 'trace' && path !== undefined)?.path;
  const attempt = {
    ...(repeat > 0 ? { repeat } : {}),
    ...(trace === undefined ? {} : { trace }),
  };
  const captures = snapCapturesOf(attachments, taken, execution);
  const screenshots = (own: RegExp, isMerged: boolean) =>
    attachments.flatMap(({ name, path }) => {
      const file = name === 'screenshot' && path !== undefined ? basename(path) : '';
      return path !== undefined && (own.test(file) || (isMerged && MERGED_FILE.test(file)))
        ? [path]
        : [];
    });
  const failed = result.status !== test.expectedStatus && result.status !== 'skipped';
  const finished = automatic ? screenshots(FINISHED_FILE, !failed) : [];
  return {
    captures: [
      ...captures,
      ...finished.map((path, index) => ({
        name: nameOf(taken.titlePath ?? [], index),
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
