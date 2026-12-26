/** One Playwright attempt as a `@probara/core` result, keyed like the CLI's Playwright JUnit import. */
import { basename, extname } from 'node:path';
import type { TestCase, TestResult } from '@playwright/test/reporter';
import {
  endOfOutput,
  extractTitlePathCaseIds,
  hasFileExtension,
  isStatusSlug,
  linkedCaseIds,
  metadataResultFields,
  nativeStatusField,
  nativeTagsOf,
  type AttachmentInput,
  type RepeatableTest,
  type ResultStatus,
  type TestError,
  type TestIdentity,
  type TestResultInput,
} from '@probara/core';
import {
  CASE_ANNOTATION,
  isMetadataAttachment,
  NO_REPEAT_ANNOTATION,
  readMetadata,
  STATUS_ANNOTATION,
} from './metadata.js';
import { isSnapAttachment } from './snap.js';
import { translateSteps } from './steps.js';

export interface TranslationContext {
  /**
   * The projects whose case ids are read from titles: the configured one, then those of
   * `projects`; none are read without them.
   */
  projectCodes: readonly string[];
  /** Attach the stdout and stderr of each attempt as `stdout.log` and `stderr.log`. */
  captureOutput: boolean;
}

/** How the JUnit reporter joins the describes and the title, and how the JUnit import splits them. */
const JUNIT_SEPARATOR = ' › ';

type Annotations = TestCase['annotations'];

function nonBlank(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

/**
 * What the attempt did, as Playwright judges it: a `test.fail()` test that fails as expected
 * passes, one that passes fails; a skipped one stays skipped, and so counts one that the end of the
 * run interrupted.
 */
function statusOf(test: TestCase, result: TestResult): ResultStatus {
  if (result.status === 'interrupted' || result.status === 'skipped') return 'skipped';
  return result.status === test.expectedStatus ? 'passed' : 'failed';
}

const INTERRUPTED = 'Interrupted: the run stopped before it ended';

/** The tags of the test, of its describes and of its title; none before Playwright 1.42. */
function tagsOf(test: TestCase): readonly string[] {
  return (test as { tags?: readonly string[] }).tags ?? [];
}

/** The annotations of this attempt; the test's before Playwright 1.52 gave attempts their own. */
export function annotationsOf(test: TestCase, result: TestResult): Annotations {
  const own = (result as { annotations?: Annotations }).annotations;
  return own ?? test.annotations;
}

/**
 * `Skipped: <reason>` for a skipped attempt, like the JUnit import writes it: the reason of its
 * `test.skip(condition, reason)` or `test.fixme(condition, reason)`.
 */
function skipNoteOf(annotations: Annotations, status: ResultStatus): string | undefined {
  if (status !== 'skipped') return undefined;
  const reason = annotations
    .filter((annotation) => annotation.type === 'skip' || annotation.type === 'fixme')
    .map((annotation) => nonBlank(annotation.description))
    .find((description) => description !== undefined);
  return reason === undefined ? undefined : `Skipped: ${reason}`;
}

/** The status the last `probara_status` annotation sets (`probara.status()` adds one). */
function ownStatusOf(annotations: Annotations, problems: string[]): string | undefined {
  let status: string | undefined;
  for (const { type, description } of annotations) {
    if (type !== STATUS_ANNOTATION) continue;
    const slug = nonBlank(description);
    if (isStatusSlug(slug)) status = slug;
    else {
      problems.push(
        `ignored a ${STATUS_ANNOTATION} annotation that does not hold the slug of a result status, such as known_issue`,
      );
    }
  }
  return status;
}

function errorsOf(result: TestResult): TestError[] {
  return result.errors.map((error) => {
    const message = error.message ?? error.value;
    return {
      ...(message === undefined ? {} : { message }),
      ...(error.stack === undefined ? {} : { stack: error.stack }),
    };
  });
}

/**
 * A file Playwright named after a hash: `testInfo.attach` copies a file to `<name>-<sha1>.<ext>`,
 * and merged blob reports hold every file as `<sha1>.<ext>`.
 */
const HASHED_FILE = /^(?:.+-)?[0-9a-f]{40}$/i;

/**
 * The name to store a file under when its own name is a Playwright hash: the attachment name, with
 * the extension of the file when the name has none (`screenshot.png`, `trace.zip`). Otherwise
 * `undefined`: core keeps the file's own name (`test-failed-1.png`, `trace.zip`).
 */
function fileNameOf(name: string, path: string): string | undefined {
  const file = basename(path);
  const extension = extname(file);
  const given = name.trim();
  if (given === '' || !HASHED_FILE.test(file.slice(0, file.length - extension.length))) {
    return undefined;
  }
  return hasFileExtension(given) ? given : `${given}${extension}`;
}

type PlaywrightAttachment = TestResult['attachments'][number];

/** One Playwright attachment as a file of core, named after the attachment when hashed. */
function fileOf({ name, contentType, path, body }: PlaywrightAttachment): AttachmentInput {
  const fileName = path === undefined ? undefined : fileNameOf(name, path);
  return {
    name,
    ...(fileName === undefined ? {} : { fileName }),
    contentType,
    ...(path === undefined ? {} : { path }),
    ...(body === undefined ? {} : { body }),
  };
}

/** What the attempt wrote to one stream. */
function bytesOf(chunks: TestResult['stdout']): Buffer {
  return Buffer.concat(
    chunks.map((chunk) => (typeof chunk === 'string' ? Buffer.from(chunk) : chunk)),
  );
}

/**
 * Every attachment with a file or a body (screenshots, videos, traces, `testInfo.attach`...), but
 * those a step took (`claimed`).
 */
function attachmentsOf(
  result: TestResult,
  context: TranslationContext,
  claimed: ReadonlySet<object>,
): AttachmentInput[] {
  const attachments: AttachmentInput[] = result.attachments
    .filter((attachment) => attachment.path !== undefined || attachment.body !== undefined)
    // The metadata of probara.* is read, never uploaded.
    .filter((attachment) => !isMetadataAttachment(attachment))
    // The screenshots of probaraSnap go to Probara Snap, never to the result.
    .filter((attachment) => !isSnapAttachment(attachment))
    .filter((attachment) => !claimed.has(attachment))
    .map(fileOf);
  if (context.captureOutput) {
    for (const [name, chunks] of [
      ['stdout.log', result.stdout],
      ['stderr.log', result.stderr],
    ] as const) {
      const body = bytesOf(chunks);
      if (body.length > 0) attachments.push({ name, contentType: 'text/plain', body });
    }
  }
  return attachments;
}

/** One attempt, translated. */
export interface Attempt {
  input: TestResultInput;
  /** `probara.ignore()` was called: the attempt is not reported. */
  ignored: boolean;
  /** Malformed metadata that was left out. */
  problems: string[];
}

/**
 * The identity of a test from its Playwright title path (`['', project, file, ...describes, title]`,
 * the path the JUnit reporter writes), and the case ids its titles name for `projectCodes`, which
 * are removed from them. The reporter and the test context build the automation key from it.
 */
export function titlePathIdentity(
  titlePath: readonly string[],
  projectCodes: readonly string[],
): { identity: TestIdentity; ids: string[] } {
  const [, projectTitle, fileTitle, ...titles] = titlePath;
  const project = nonBlank(projectTitle);
  const file = nonBlank(fileTitle);
  const titled = extractTitlePathCaseIds(
    titles.join(JUNIT_SEPARATOR).split(JUNIT_SEPARATOR),
    projectCodes,
  );
  return {
    identity: {
      ...(file === undefined ? {} : { file }),
      titlePath: titled.titlePath,
      ...(project === undefined ? {} : { parameters: { project } }),
    },
    ids: titled.ids,
  };
}

/** A test before it runs, as its results will identify it: its title path and annotations. */
export function declaredTestOf(test: TestCase, projectCodes: readonly string[]): RepeatableTest {
  const titled = titlePathIdentity(test.titlePath(), projectCodes);
  const caseDisplayIds = linkedCaseIds(
    test.annotations
      .filter((annotation) => annotation.type === CASE_ANNOTATION)
      .map((annotation) => annotation.description ?? ''),
    titled.ids,
  );
  return {
    identity: titled.identity,
    ...(caseDisplayIds.length === 0 ? {} : { caseDisplayIds }),
    noRepeat: test.annotations.some(({ type }) => type === NO_REPEAT_ANNOTATION),
  };
}

/**
 * One attempt as a result, with the metadata of `probara.*`. The identity equals the one
 * `probara import junit` reads from the Playwright JUnit reporter, so switching between them keeps
 * every case linked: the file suite title (the file relative to Playwright's `rootDir`), the
 * describes and the title split like the JUnit name, and `project` only for a named project. The
 * linked cases are those of every `probara_case` annotation (`probara.id()` adds one) and `id`
 * metadata message, then the ids of the projects it may report to in the titles, which are removed
 * from them; each once.
 */
export function toAttempt(
  test: TestCase,
  result: TestResult,
  context: TranslationContext,
): Attempt {
  const titled = titlePathIdentity(test.titlePath(), context.projectCodes);
  const annotations = annotationsOf(test, result);
  const status = statusOf(test, result);
  const { metadata, problems } = readMetadata(result.attachments);
  const ownStatus = ownStatusOf(annotations, problems);
  const ids = linkedCaseIds(
    [
      ...annotations
        .filter((annotation) => annotation.type === CASE_ANNOTATION)
        .map((annotation) => annotation.description ?? ''),
      // An `id` message is not what probara.id() sends here, but one is honored all the same.
      ...metadata.ids,
    ],
    titled.ids,
  );
  const errors = errorsOf(result);
  const notes = result.status === 'interrupted' ? INTERRUPTED : skipNoteOf(annotations, status);
  const { steps, claimed, caseSteps } = translateSteps(result.steps, metadata.steps, fileOf);
  const attachments = attachmentsOf(result, context, claimed);
  const output =
    context.captureOutput && status === 'failed'
      ? endOfOutput(
          [result.stdout, result.stderr].map((chunks) => bytesOf(chunks).toString('utf8')),
        )
      : undefined;

  const input: TestResultInput = {
    identity: titled.identity,
    status,
    ...(status === 'passed' ? {} : nativeStatusField(result.status)),
    ...metadataResultFields(metadata, {
      caseIds: ids,
      caseSteps,
      nativeTags: nativeTagsOf(tagsOf(test), context.projectCodes),
    }),
    ...(ownStatus === undefined ? {} : { ownStatus }),
    // The copies of `repeatEach` are more attempts of the same test.
    attempt: (test.repeatEachIndex || 0) * (test.retries + 1) + result.retry + 1,
    file: test.location.file,
    ...(status === 'failed' ? { timedOut: result.status === 'timedOut' } : {}),
    durationMs: result.duration,
    startedAt: result.startTime,
    ...(errors.length === 0 ? {} : { error: errors }),
    ...(output === undefined ? {} : { output }),
    ...(notes === undefined ? {} : { notes }),
    ...(attachments.length === 0 ? {} : { attachments }),
    ...(steps.length === 0 ? {} : { steps }),
  };
  return { input, ignored: metadata.ignored, problems };
}

/** The result of one attempt (see {@link toAttempt}). */
export function toResultInput(
  test: TestCase,
  result: TestResult,
  context: TranslationContext,
): TestResultInput {
  return toAttempt(test, result, context).input;
}
