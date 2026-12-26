import {
  CASE_ANNOTATION,
  endOfOutput,
  extractTitlePathCaseIds,
  fanOutByCase,
  isStatusSlug,
  nativeStatusField,
  parseCaseIdList,
  STATUS_ANNOTATION,
  type AttachmentInput,
  type ResultStatus,
  type TestResultInput,
} from '@probara/core';
import { dirname, resolve } from 'node:path';
import {
  outputAttachments,
  outputText,
  referencedPaths,
  resolveAttachment,
} from './attachments.js';
import {
  DIALECT_MAPPINGS,
  detectDialect,
  startedAtOf,
  type DialectMapping,
  type JUnitDialect,
} from './dialects.js';
import type { JUnitDocument, JUnitOutcome, JUnitSuite, JUnitTestCase } from './model.js';
import { isFailedCase, missingFromReport, outsideFailureOf } from './outside.js';
import { parseJUnit } from './parse.js';

export type { JUnitDialect } from './dialects.js';

export interface JUnitToResultsOptions {
  /** The report's path, named in errors and warnings. Relative attachment paths start at its folder. */
  filePath: string;
  /** Overrides the detected dialect. */
  dialect?: JUnitDialect | undefined;
  /**
   * The Probara project codes whose ids are read from test names: the project (`PRB`), then those
   * of `--projects`. Without them, ids in test names are not parsed.
   */
  projectCodes?: readonly string[] | undefined;
  /** The status of an `<error>`: `failed` (default) or `blocked`. */
  errorStatus?: 'failed' | 'blocked' | undefined;
  /** Adds each testcase's system-out and system-err as text attachments. */
  attachOutput?: boolean | undefined;
  /** Directory relative paths are resolved against. Defaults to `process.cwd()`. */
  cwd?: string | undefined;
}

/** A testcase as its report names it, before case ids leave its name. */
export interface TestSource {
  name: string;
  classname?: string;
  /** The file the report gives, of the testcase or of its suite. */
  file?: string;
}

export interface JUnitConversion {
  dialect: JUnitDialect;
  /**
   * One result per execution and linked case, in document order: a test that ran again has one per
   * attempt.
   */
  results: TestResultInput[];
  /** The results that say how each test ended: its only one, or that of its last attempt. */
  finals: TestResultInput[];
  /** What failed besides the tests, or is missing from the report: one line each. */
  outsideFailures: string[];
  /** The `finals` of testcases that are no test (a hook, a file that could not run). */
  outsideResults: ReadonlySet<TestResultInput>;
  /** The testcase each result was read from; the attempts and linked cases of a testcase share it. */
  sources: ReadonlyMap<TestResultInput, TestSource>;
  warnings: string[];
  /** The testcases the dialect left out of the results (Vitest 5's unhandled errors). */
  leftOut: number;
  /** Whether `swift test --xunit-output` wrote it: it never says where a test is declared. */
  isSwift: boolean;
}

/** The `status` of a testcase that did not run and has no `<skipped>`, as GoogleTest writes it. */
const NOT_RUN = /^(?:notrun|disabled|skipped)$/i;
/** The one suite of the files `swift test` writes. */
const SWIFT_SUITE = 'TestResults';
const FAILURES: ReadonlySet<JUnitOutcome['kind']> = new Set(['failure', 'error']);
const FLAKY: ReadonlySet<JUnitOutcome['kind']> = new Set(['flakyFailure', 'flakyError']);
const RERUNS: ReadonlySet<JUnitOutcome['kind']> = new Set(['rerunFailure', 'rerunError']);

interface Context {
  mapping: DialectMapping;
  /** The whole report: an identity may need what another suite of it holds. */
  document: JUnitDocument;
  options: JUnitToResultsOptions;
  reportDir: string;
  cwd: string;
  warnings: string[];
}

/** One execution of a testcase. */
type Execution = Partial<TestResultInput> & { status: ResultStatus };

/** The end of what is in the `<system-out>` and `<system-err>` of an element. */
function printedBy({ systemOut, systemErr }: JUnitTestCase | JUnitOutcome): string | undefined {
  return endOfOutput([systemOut, systemErr].map((parts) => outputText(parts) ?? ''));
}

function failureOf(outcome: JUnitOutcome, context: Context): Execution {
  const isError = outcome.kind.toLowerCase().endsWith('error');
  const error = context.mapping.error(outcome);
  const output = printedBy(outcome);
  return {
    status: isError ? (context.options.errorStatus ?? 'failed') : 'failed',
    nativeStatus: isError ? 'error' : 'failure',
    ...(error === undefined ? {} : { error }),
    ...(output === undefined ? {} : { output }),
  };
}

/**
 * The executions of a testcase, in order. Surefire writes the first run of a test that failed every
 * time as `<failure>` and the others as `<rerunFailure>`; a test that ended passing has one
 * `<flakyFailure>` per failed run.
 */
function executionsOf(testcase: JUnitTestCase, context: Context): [...Execution[], Execution] {
  const { outcomes } = testcase;
  // A `<failure>` wins over an `<error>` (such as a teardown error after a failed assertion).
  const failure =
    outcomes.find(({ kind }) => kind === 'failure') ??
    outcomes.find(({ kind }) => FAILURES.has(kind));
  if (failure !== undefined) {
    const reruns = outcomes.filter(({ kind }) => RERUNS.has(kind));
    const [last, ...earlier] = [failure, ...reruns]
      .map((outcome) => failureOf(outcome, context))
      .reverse();
    return last === undefined ? [failureOf(failure, context)] : [...earlier.reverse(), last];
  }

  const skipped = outcomes.find(({ kind }) => kind === 'skipped');
  if (skipped !== undefined) {
    const reason = context.mapping.skipReason(testcase, skipped);
    return [
      { status: 'skipped', ...(reason === undefined ? {} : { notes: `Skipped: ${reason}` }) },
    ];
  }
  if (outcomes.length === 0 && NOT_RUN.test(testcase.status?.trim() ?? '')) {
    return [{ status: 'skipped', ...nativeStatusField(testcase.status?.trim().toLowerCase()) }];
  }
  const flaky = outcomes.filter(({ kind }) => FLAKY.has(kind));
  return [...flaky.map((outcome) => failureOf(outcome, context)), { status: 'passed' }];
}

function attachmentsOf(
  testcase: JUnitTestCase,
  label: string,
  context: Context,
): AttachmentInput[] {
  const attachments = referencedPaths(testcase).map((path) => {
    const { attachment, found } = resolveAttachment(path, context.reportDir, context.cwd);
    if (!found) {
      context.warnings.push(
        `${context.options.filePath}: attachment "${path}" of "${label}" was not found`,
      );
    }
    return attachment;
  });
  return context.options.attachOutput === true
    ? [...attachments, ...outputAttachments(testcase)]
    : attachments;
}

/** The status the last `probara_status` property of a testcase sets. */
function ownStatusOf(testcase: JUnitTestCase, label: string, context: Context): string | undefined {
  let status: string | undefined;
  for (const { name, value } of testcase.properties) {
    if (name !== STATUS_ANNOTATION) continue;
    const slug = value.trim();
    if (isStatusSlug(slug)) status = slug;
    else {
      context.warnings.push(
        `${context.options.filePath}: ignored the ${STATUS_ANNOTATION} property of "${label}": it is not the slug of a result status, such as known_issue`,
      );
    }
  }
  return status;
}

/** Whether core drops the segment: nothing but whitespace and control characters. */
function isBlankSegment(segment: string): boolean {
  return /^[\s\p{Cc}]*$/u.test(segment);
}

function classnameNote(testcase: JUnitTestCase): string {
  return testcase.classname === undefined ? '' : ` (classname "${testcase.classname}")`;
}

/** One execution of a test, with the result of each case it is linked to. */
interface Converted {
  results: TestResultInput[];
  /** Tells the test apart from the others of the report. */
  test: string;
}

/** The executions of a testcase, in order; none when it cannot be told apart. */
function convertTestCase(
  testcase: JUnitTestCase,
  suite: JUnitSuite,
  context: Context,
): Converted[] {
  const { name } = testcase;
  if (name === undefined || name.trim() === '') {
    context.warnings.push(
      `${context.options.filePath}: skipped a testcase without a name${classnameNote(testcase)}`,
    );
    return [];
  }

  const parts = context.mapping.identity({ ...testcase, name }, suite, context.document);
  const titled = extractTitlePathCaseIds(parts.name, context.options.projectCodes);
  if (titled.titlePath.every(isBlankSegment)) {
    // Core would reject it as an identity without a title: it is an input problem, not a bug.
    context.warnings.push(
      `${context.options.filePath}: skipped a testcase without a title: its name "${name}" holds only separators${classnameNote(testcase)}`,
    );
    return [];
  }
  const titlePath = [...parts.context, ...titled.titlePath];
  const ids = [
    ...testcase.properties
      .filter((property) => property.name === CASE_ANNOTATION)
      .flatMap((property) => parseCaseIdList(property.value)),
    ...titled.ids,
  ];

  const label = [...(parts.file === undefined ? [] : [parts.file]), ...titlePath].join(' > ');
  const attachments = attachmentsOf(testcase, label, context);
  const ownStatus = ownStatusOf(testcase, label, context);
  const startedAt = startedAtOf(context.mapping, testcase, suite, context.document);
  const file = [testcase.file, suite.attributes.file].find((path) => path?.trim());
  const line =
    testcase.line === undefined
      ? undefined
      : testcase.line + (context.mapping.linesFromZero === true ? 1 : 0);
  const identity: TestResultInput['identity'] = {
    ...(parts.file === undefined ? {} : { file: parts.file }),
    titlePath,
    ...(parts.parameters === undefined ? {} : { parameters: parts.parameters }),
  };
  const executions = executionsOf(testcase, context);
  // The report has one duration and one set of files: they belong to the execution it is about.
  const main = isFailedCase(testcase) ? 0 : executions.length - 1;
  const printed = isFailedCase(testcase) ? printedBy(testcase) : undefined;
  return executions.map((execution, index) => ({
    test: JSON.stringify([suite.name, identity]),
    // One result per linked case, as core sends them, so the counts and the dry run match the import.
    results: fanOutByCase({
      identity,
      ...(printed === undefined || index !== main ? {} : { output: printed }),
      ...execution,
      // The test said it of how it ended, not of a run that failed before.
      ...(ownStatus === undefined || index !== executions.length - 1 ? {} : { ownStatus }),
      ...(executions.length === 1 ? {} : { attempt: index + 1 }),
      ...(file === undefined || parts.file !== undefined ? {} : { file: file.trim() }),
      ...(line === undefined ? {} : { line }),
      ...(parts.suitePath === undefined ? {} : { suitePath: parts.suitePath }),
      ...(testcase.time === undefined || index !== main
        ? {}
        : { durationMs: Math.round(testcase.time * 1000) }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(attachments.length === 0 || index !== main ? {} : { attachments }),
      caseDisplayIds: ids,
    }),
  }));
}

/**
 * Numbers the executions of a tool that writes a test it runs again as one more testcase, and
 * returns those that say how each test ended.
 */
function lastExecutions(executions: readonly Converted[]): Converted[] {
  const byTest = new Map<string, Converted[]>();
  for (const execution of executions) {
    byTest.set(execution.test, [...(byTest.get(execution.test) ?? []), execution]);
  }
  return [...byTest.values()].flatMap((attempts) => {
    if (attempts.length > 1) {
      attempts.forEach(({ results }, index) => {
        for (const result of results) result.attempt = index + 1;
      });
    }
    return attempts.slice(-1);
  });
}

/**
 * Converts one JUnit XML report into Probara results: the dialect is detected from the report
 * (unless given), and every testcase becomes one result per linked case, in document order.
 *
 * @throws JUnitParseError when the text is not well-formed XML or not a JUnit report.
 */
export function junitToResults(xml: string, options: JUnitToResultsOptions): JUnitConversion {
  const document = parseJUnit(xml, options.filePath);
  const dialect = options.dialect ?? detectDialect(document);
  const cwd = options.cwd ?? process.cwd();
  const context: Context = {
    mapping: DIALECT_MAPPINGS[dialect],
    document,
    options,
    reportDir: dirname(resolve(cwd, options.filePath)),
    cwd,
    warnings: [],
  };
  let leftOut = 0;
  const outsideFailures: string[] = [];
  const outsideResults = new Set<TestResultInput>();
  const sources = new Map<TestResultInput, TestSource>();
  const executions: Converted[] = [];
  const finals: Converted[] = [];
  for (const suite of document.suites) {
    const left = context.mapping.leftOut?.(suite);
    if (left !== undefined) {
      leftOut += left.count;
      context.warnings.push(`${options.filePath}: ${left.notice}`);
    }
    for (const testcase of context.mapping.testcases(suite)) {
      const converted = convertTestCase(testcase, suite, context);
      executions.push(...converted);
      const classname = testcase.classname?.trim() ?? '';
      const file = [testcase.file, suite.attributes.file].find((path) => path?.trim());
      const source: TestSource = {
        name: testcase.name ?? '',
        ...(classname === '' ? {} : { classname }),
        ...(file === undefined ? {} : { file: file.trim() }),
      };
      for (const { results } of converted)
        for (const result of results) sources.set(result, source);
      const last = converted.at(-1);
      if (last !== undefined) finals.push(last);
      const outside = outsideFailureOf(testcase, suite, dialect);
      if (outside !== undefined) {
        outsideFailures.push(`${options.filePath}: ${outside}`);
        for (const result of last?.results ?? []) outsideResults.add(result);
      }
    }
  }
  const missing = leftOut > 0 ? [] : missingFromReport(document);
  outsideFailures.push(...missing.map((problem) => `${options.filePath}: ${problem}`));
  const ended = context.mapping.repeatsTestcases === true ? lastExecutions(executions) : finals;
  return {
    dialect,
    results: executions.flatMap(({ results }) => results),
    finals: ended.flatMap(({ results }) => results),
    outsideFailures,
    outsideResults,
    sources,
    warnings: context.warnings,
    leftOut,
    isSwift: dialect === 'generic' && document.suites.some(({ name }) => name === SWIFT_SUITE),
  };
}
