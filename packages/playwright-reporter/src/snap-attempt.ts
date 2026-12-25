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
  /** What `probaraSnap` and `probaraAriaSnapshot` captured. */
  captures: SnapScreenshotInput[];
  /** The screenshots Playwright took of a failure. */
  failures: SnapScreenshotInput[];
}

/** How Playwright names the file of each screenshot it takes of a failure, one per page. */
const FAILURE_FILE = /^test-failed-\d+\.png$/;
const MAX_NAME = 255;

function failureName(titlePath: readonly string[], index: number): string {
  const suffix = index === 0 ? ' (failed)' : ` (failed) #${index + 1}`;
  return `${titlePath.join(' > ').slice(0, MAX_NAME - suffix.length)}${suffix}`;
}

/** The attachments and the test facts as core reads them. A JSON report holds a body as base64. */
export function snapsOfAttempt(
  test: TestCase,
  result: TestResult,
  input: TestResultInput,
  run: Pick<SnapExecution, 'rootDir' | 'automationLibrary'>,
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
  const failures = attachments.flatMap(({ name, path }) =>
    name === 'screenshot' && path !== undefined && FAILURE_FILE.test(basename(path)) ? [path] : [],
  );
  return {
    captures: captures.map((capture) => ({ ...capture, ...attempt })),
    failures: failures.map((path, index) => ({
      name: failureName(taken.titlePath ?? [], index),
      kind: 'failure',
      path,
      test: taken,
      ...attempt,
    })),
  };
}
