import { resolve } from 'node:path';
import type { ReportResultEntry, ResultStatus, StatusOutcome } from './api.js';
import type { AttachmentInput } from './attachments.js';
import type { OwnersOf } from './codeowners.js';
import {
  buildAutomationKey,
  fitAutomationKey,
  normalizeTestFile,
  normalizeTitlePath,
  type TestIdentity,
} from './automation-key.js';
import { toLinks, type ResultLink } from './links.js';
import {
  MAX_ATTEMPT,
  MAX_CASE_DISPLAY_ID_LENGTH,
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_ERROR_TYPE_LENGTH,
  MAX_FILE_LENGTH,
  MAX_NOTES_LENGTH,
  MAX_SUITE_PATH_DEPTH,
  MAX_SUITE_SEGMENT_LENGTH,
  MAX_TITLE_LENGTH,
} from './limits.js';
import { isResultStatus, isStatusSlug, outcomeOf } from './result-statuses.js';
import {
  errorParts,
  toCase,
  toParameters,
  toSteps,
  type StepAttachments,
  type TestCaseInput,
  type TestError,
  type TestStepInput,
} from './result-details.js';
import { endOfOutput } from './test-output.js';
import { stripAnsi, toMultiline, toSingleLine, toWellFormed, truncate } from './text.js';

export {
  entryTotals,
  type EntryTotals,
  type StepAttachments,
  type TestCaseInput,
  type TestCaseStepInput,
  type TestError,
  type TestStepInput,
} from './result-details.js';

/** One finished test, as an adapter hands it to core. */
export interface TestResultInput {
  identity: TestIdentity;
  /** How the test ended, before `statusMapping`: what it is sent with when nothing else applies. */
  status: ResultStatus;
  /**
   * The framework's own name of the status, when it is another one (`timedOut`): `statusMapping`
   * looks it up, ignoring case, before `status` (see `nativeStatusField`).
   */
  nativeStatus?: string;
  /** The slug the test set itself (`probara.status()`): it wins over `statusMapping`. */
  ownStatus?: string;
  /** Explicit case link such as `PRB-12`; authoritative on the server. */
  caseDisplayId?: string;
  /**
   * More explicit case links. The result links `caseDisplayId` and every id of this list, once
   * each (blank ones are ignored), and the reporter sends it once per case (see
   * {@link fanOutByCase}).
   */
  caseDisplayIds?: readonly string[];
  /** Replaces the key built from `identity`. */
  automationKey?: string;
  /** Title of a case the report creates. Defaults to the last title segment (with parameters). */
  title?: string;
  /** Suites of a case the report creates. Defaults to the file, then all but the last title segment. */
  suitePath?: readonly string[];
  durationMs?: number;
  /**
   * When the test started; sent as `executedAt`. A string without a UTC offset is read as host
   * local time: prefer a `Date` or epoch ms.
   */
  startedAt?: Date | string | number;
  /**
   * Written into the notes: a message or `{ message, stack }`, or a list of them (every error of a
   * test, in order). `null` counts as no error.
   */
  error?: TestError | readonly TestError[] | null;
  /**
   * What the test printed. Sent only for a result whose status is a failure, and only its last
   * 16,000 characters.
   */
  output?: string;
  /**
   * Whether the execution failed because its time ran out. When left out, core reads it from the
   * error, for the messages the test frameworks write.
   */
  timedOut?: boolean;
  /**
   * The attempt of the test this execution is, from 1: retries and repeats of one test count on.
   */
  attempt?: number;
  /** Why the test ran again although it had not failed: it is new to the project. */
  repeat?: 'new_test';
  /**
   * The test file, absolute or relative to the root directory, when `identity` leaves it out. Sent
   * relative to the root of the repository; never part of the key.
   */
  file?: string;
  /** The line of `file` the test begins at, from 1. Only the summary has it: it is never sent. */
  line?: number;
  /**
   * The path the code owners are looked up by when it is not the file, absolute or relative to the
   * root directory: `shop/cart/cart_test` for the Bazel target `//shop/cart:cart_test`.
   */
  ownersPath?: string;
  /** A comment on the result, written first in the notes, before the error. */
  comment?: string;
  /** Extra text, appended after the error. */
  notes?: string;
  /**
   * Files of the result (Playwright's `result.attachments` fits as is), uploaded after its report
   * records it. Never part of the report entry.
   */
  attachments?: readonly AttachmentInput[];
  /**
   * The parameters the test set itself with `probara.parameters()` (`{ browser: 'chromium' }`): data,
   * sent with the result. The identity's parameters are sent with it as context and win on a shared
   * name. Never part of the key.
   */
  parameters?: Readonly<Record<string, string>>;
  /** The steps this execution ran, as a tree; each step may carry its own files. */
  steps?: readonly TestStepInput[];
  /**
   * Links about this execution (an issue, a TMS page, a build log), in order: absolute `http(s)`
   * URLs of at most 2048 characters, at most 20. Any other is dropped with a warning.
   */
  links?: readonly ResultLink[];
  /**
   * What the case starts with when the report creates it (description, tags, fields, steps).
   * An existing case only gets the tags it does not have: a report changes nothing else of it.
   */
  case?: TestCaseInput;
}

export interface ReportEntryContext {
  /** Directory file paths are relative to. Defaults to `process.cwd()`. */
  rootDir?: string;
  /** The root of the repository, which the `file` of the entry is relative to. Defaults to `rootDir`. */
  repositoryRoot?: string;
  /** The code owners of a file of the repository; none by default. */
  ownersOf?: OwnersOf;
  /**
   * The status to send instead of the result's own (see `applyStatusRules`). Its outcome decides
   * whether the error and the output are sent; it can be left out while it is not known, and is
   * then that of a built-in status, else that of the result's own.
   */
  sentAs?: { readonly status: string; readonly outcome?: StatusOutcome | undefined };
}

export interface ReportEntryConversion {
  entry: ReportResultEntry;
  /** Optional fields that were dropped because they could not be sent. */
  warnings: string[];
  /**
   * The files of the result's steps, in pre-order, each group with the pre-order index of its
   * step in `entry.steps` (its `stepIndex`), or without one when its step could not be sent (the
   * files then go to the result). Present when a step carries files.
   */
  stepAttachments?: StepAttachments[];
}

const SUITE_LEVEL_SEPARATOR = ' > ';
const NOTES_TRUNCATION_MARKER = '\n…[truncated]';

function toSuitePath(segments: readonly string[]): string[] | undefined {
  const levels = segments
    .map((segment) => truncate(toSingleLine(segment), MAX_SUITE_SEGMENT_LENGTH))
    .filter((segment) => segment !== '');
  if (levels.length > MAX_SUITE_PATH_DEPTH) {
    const merged = levels.splice(MAX_SUITE_PATH_DEPTH - 1).join(SUITE_LEVEL_SEPARATOR);
    levels.push(truncate(merged, MAX_SUITE_SEGMENT_LENGTH));
  }
  return levels.length > 0 ? levels : undefined;
}

function toExecutedAt(startedAt: Date | string | number): string | undefined {
  const date = startedAt instanceof Date ? startedAt : new Date(startedAt);
  if (Number.isNaN(date.getTime())) return undefined;
  const iso = date.toISOString();
  // Years beyond 0000..9999 render as `+275760-...`, which is not an RFC 3339 date-time.
  return /^\d{4}-/.test(iso) ? iso : undefined;
}

function toNotes(input: TestResultInput): string | undefined {
  const { error } = input;
  const errors: readonly TestError[] =
    error === undefined || error === null ? [] : isErrorList(error) ? error : [error];
  const parts = errors.flatMap(errorParts);
  if (typeof input.comment === 'string') parts.unshift(stripAnsi(input.comment));
  if (input.notes !== undefined) parts.push(input.notes);
  const notes = parts
    .map((part) => toMultiline(part).trimEnd().replace(/^\n+/, ''))
    .filter((part) => part.trim() !== '')
    .join('\n\n');
  return notes === '' ? undefined : truncate(notes, MAX_NOTES_LENGTH, NOTES_TRUNCATION_MARKER);
}

function isErrorList(error: TestError | readonly TestError[]): error is readonly TestError[] {
  return Array.isArray(error);
}

const NOT_A_LIST = 'Ignored a caseDisplayIds that is not a list';
const NOT_STRINGS = 'Ignored caseDisplayIds items that are not strings';

/**
 * The cases `input` links: `caseDisplayId`, then `caseDisplayIds`, trimmed, non-blank, once each.
 * An untyped adapter may pass anything: a `caseDisplayIds` that is not a list (a string would
 * otherwise link each of its characters) and items that are not strings are left out, and
 * `warnings` says so.
 */
function linkedCaseIds(input: TestResultInput, warnings: string[]): string[] {
  const list: unknown = input.caseDisplayIds;
  let raws: unknown[] = [];
  if (Array.isArray(list)) raws = list;
  else if (list !== undefined) warnings.push(NOT_A_LIST);
  if (raws.some((raw) => typeof raw !== 'string')) warnings.push(NOT_STRINGS);
  const ids: string[] = [];
  for (const raw of [input.caseDisplayId ?? '', ...raws]) {
    if (typeof raw !== 'string') continue;
    const id = toWellFormed(raw).trim();
    if (id !== '' && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Splits a result that links several cases into one result per case, in the order of
 * `caseDisplayId`, then `caseDisplayIds`. Each copy keeps everything else (the same automation key,
 * status, notes and attachments, so every case gets the files). A result that links at most one
 * case comes back as one result, without `caseDisplayIds`. Why ids were left out (a
 * `caseDisplayIds` that is not a list, items that are not strings) is pushed to `warnings`.
 */
export function fanOutByCase(input: TestResultInput, warnings: string[] = []): TestResultInput[] {
  const { caseDisplayIds, ...single } = input;
  if (caseDisplayIds === undefined) return [input];
  const ids = linkedCaseIds(input, warnings);
  if (ids.length === 0) return [single];
  return ids.map((caseDisplayId) => ({ ...single, caseDisplayId }));
}

/**
 * The parameters a result is sent with, and the names among them that are reporter context: the
 * identity's parameters (the framework's own, such as a Playwright project) are context, and win on a
 * shared name; the adapter's own (`probara.parameters()`) are data. Validated like any result's.
 */
function resultParameters(
  input: TestResultInput,
  warnings: string[],
): { parameters?: Record<string, string>; contextParameters?: string[] } {
  const own = toParameters(input.parameters, warnings);
  const identity = toParameters(input.identity.parameters, warnings);
  const parameters = toParameters({ ...own, ...identity }, warnings);
  if (parameters === undefined) return {};
  const contextParameters = Object.keys(identity ?? {}).filter((name) =>
    Object.hasOwn(parameters, name),
  );
  return contextParameters.length === 0 ? { parameters } : { parameters, contextParameters };
}

/** A path relative to the root of the repository; `undefined` when it is not in it. */
function repositoryPath(
  given: string | undefined,
  rootDir: string,
  repositoryRoot: string,
): string | undefined {
  const file = normalizeTestFile(given, rootDir);
  if (file === '') return undefined;
  const absolute = file.startsWith('/') || /^[a-zA-Z]:\//.test(file);
  const path = absolute
    ? normalizeTestFile(file, repositoryRoot)
    : normalizeTestFile(resolve(rootDir, file), repositoryRoot);
  const outside = path.startsWith('../') || path.startsWith('/') || /^[a-zA-Z]:\//.test(path);
  return outside || path === '' || path.length > MAX_FILE_LENGTH ? undefined : path;
}

/** The messages the test frameworks write when a test or a hook ran out of time. */
const TIMED_OUT =
  /\b(?:(?:test|hook|function) timed out|exceeded timeout of \d|timeout of \d+ ?ms exceeded|timeout >\d)/i;
/** The error class a message or a stack starts with: `AssertionError [ERR_ASSERTION]: ...`. */
const ERROR_TYPE = /^(?:Uncaught )?([A-Za-z_$][\w$.]*(?:Error|Exception|Failure))\b/;

/** What made an execution fail, as Probara groups failures: the first error of the test. */
function toEntryError(input: TestResultInput): ReportResultEntry['error'] {
  const { error } = input;
  const first =
    error === undefined || error === null ? undefined : isErrorList(error) ? error[0] : error;
  if (first === undefined) return undefined;
  const { message, stack, type } = typeof first === 'string' ? { message: first } : first;
  const clean = (text: string | undefined) => toMultiline(stripAnsi(text ?? '')).trim();
  // A stack alone still starts with the message: what comes before its first frame.
  const text = clean(message) || clean(stack).replace(/\n\s+at [\s\S]*$/, '');
  if (text === '') return undefined;
  const named = type ?? ERROR_TYPE.exec(text)?.[1] ?? ERROR_TYPE.exec(clean(stack))?.[1];
  const errorType = truncate(toSingleLine(named ?? ''), MAX_ERROR_TYPE_LENGTH);
  return {
    message: truncate(text, MAX_ERROR_MESSAGE_LENGTH),
    ...(errorType === '' ? {} : { type: errorType }),
    timedOut: input.timedOut ?? TIMED_OUT.test(text),
  };
}

/**
 * Converts an adapter's result into a report entry that satisfies every contract limit.
 * Invalid optional fields are dropped and described in `warnings`.
 *
 * @throws TypeError on an unknown `status`, an identity without a title segment, or a result that
 * links several cases (split it with {@link fanOutByCase} first): adapter bugs.
 */
export function toReportEntry(
  input: TestResultInput,
  context: ReportEntryContext = {},
): ReportEntryConversion {
  const warnings: string[] = [];
  if (!isResultStatus(input.status)) {
    throw new TypeError(`Unknown result status "${String(input.status)}"`);
  }

  const rootDir = context.rootDir ?? process.cwd();
  const status = context.sentAs?.status ?? input.status;
  const outcome =
    context.sentAs?.outcome ?? outcomeOf(isResultStatus(status) ? status : input.status);
  const entry: ReportResultEntry = { status };
  if (input.ownStatus !== undefined && !isStatusSlug(input.ownStatus)) {
    warnings.push('Ignored an ownStatus that is not the slug of a result status');
  }

  const linked = linkedCaseIds(input, warnings);
  if (linked.length > 1) {
    throw new TypeError(
      `The result links ${linked.length} cases: split it with fanOutByCase, one entry per case`,
    );
  }
  const rawCaseDisplayId = linked[0] ?? input.caseDisplayId;
  if (rawCaseDisplayId !== undefined) {
    const caseDisplayId = toWellFormed(rawCaseDisplayId).trim();
    if (caseDisplayId === '') warnings.push('Ignored a blank caseDisplayId');
    else if (caseDisplayId.length > MAX_CASE_DISPLAY_ID_LENGTH) {
      warnings.push(`Ignored a caseDisplayId longer than ${MAX_CASE_DISPLAY_ID_LENGTH} characters`);
    } else entry.caseDisplayId = caseDisplayId;
  }

  const overrideKey = input.automationKey === undefined ? '' : toSingleLine(input.automationKey);
  if (input.automationKey !== undefined && overrideKey === '') {
    warnings.push('Ignored a blank automationKey; used the key built from the test');
  }
  entry.automationKey =
    overrideKey === ''
      ? buildAutomationKey(input.identity, { rootDir })
      : fitAutomationKey(overrideKey);

  const titleSegments = normalizeTitlePath(input.identity);
  const title = truncate(
    toSingleLine(input.title ?? titleSegments[titleSegments.length - 1] ?? ''),
    MAX_TITLE_LENGTH,
  );
  if (title !== '') entry.title = title;

  const suitePath = toSuitePath(
    input.suitePath ?? [
      normalizeTestFile(input.identity.file, rootDir),
      ...titleSegments.slice(0, -1),
    ],
  );
  if (suitePath !== undefined) entry.suitePath = suitePath;

  if (input.durationMs !== undefined) {
    if (Number.isFinite(input.durationMs))
      entry.durationMs = Math.max(0, Math.round(input.durationMs));
    else warnings.push('Ignored a durationMs that is not a finite number');
  }

  const notes = toNotes(input);
  if (notes !== undefined) entry.notes = notes;

  if (input.startedAt !== undefined) {
    const executedAt = toExecutedAt(input.startedAt);
    if (executedAt === undefined) warnings.push('Ignored a startedAt that is not a valid date');
    else entry.executedAt = executedAt;
  }

  const { parameters, contextParameters } = resultParameters(input, warnings);
  if (parameters !== undefined) entry.parameters = parameters;
  if (contextParameters !== undefined) entry.contextParameters = contextParameters;
  const { steps, stepAttachments } = toSteps(input.steps, warnings);
  if (steps !== undefined) entry.steps = steps;
  const links = toLinks(input.links, warnings);
  if (links !== undefined) entry.links = links;
  const created = toCase(input.case, warnings);
  if (created !== undefined) entry.case = created;

  if (input.attempt !== undefined) {
    if (Number.isInteger(input.attempt) && input.attempt >= 1 && input.attempt <= MAX_ATTEMPT) {
      entry.attempt = input.attempt;
    } else warnings.push(`Ignored an attempt that is not an integer from 1 to ${MAX_ATTEMPT}`);
  }
  if (input.repeat !== undefined) entry.repeat = input.repeat;
  const error = outcome === 'failure' ? toEntryError(input) : undefined;
  if (error !== undefined) entry.error = error;
  if (input.output !== undefined && outcome === 'failure') {
    const output = endOfOutput([input.output]);
    if (output !== undefined) entry.output = output;
  }
  const repositoryRoot = context.repositoryRoot ?? rootDir;
  const file = repositoryPath(input.file ?? input.identity.file, rootDir, repositoryRoot);
  if (file !== undefined) entry.file = file;
  const owned =
    input.ownersPath === undefined
      ? file
      : repositoryPath(input.ownersPath, rootDir, repositoryRoot);
  const owners = owned === undefined ? [] : (context.ownersOf?.(owned) ?? []);
  if (owners.length > 0) entry.owners = owners;

  return { entry, warnings, ...(stepAttachments.length === 0 ? {} : { stepAttachments }) };
}
