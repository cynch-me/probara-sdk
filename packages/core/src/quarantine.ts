/**
 * Quarantine: whether the exit code of a test run may ignore its failures. It may only when every
 * failure is a test Probara quarantined, nothing else failed, and Probara recorded each of those
 * failures. Everything else, and every doubt, keeps the result the test tool gave.
 */
import type { QuarantinedTest, ReportResultEntry } from './api.js';
import type { QuarantineMode } from './config.js';
import type { TestResultInput } from './result.js';

/** What an adapter knows at the end of its run, besides the results it added. */
export interface RunOutcome {
  /**
   * The tests that make the run fail, after their retries: the same results given to `addResult`
   * (any attempt that failed names the test).
   */
  failures: readonly TestResultInput[];
  /**
   * The new tests that failed in one attempt and passed in another, repeated because the project
   * asks for it: like `failures`, but they do not block. Leave them in `failures` when the project
   * wants a flaky new test to fail the run (`NewTestRepeater.failOnFlaky`).
   */
  flakyNewTests?: readonly TestResultInput[] | undefined;
  /**
   * Everything else that failed or may have: a hook, the setup, the configuration, a file that
   * could not be collected, an unhandled error, a coverage threshold, an interruption, tests a bail
   * left out. One line each, as a person reads it. Any of them blocks.
   */
  otherFailures?: readonly string[] | undefined;
  /** The exit code without quarantine, when the adapter knows it. Defaults to 1. */
  originalExitCode?: number | undefined;
  /**
   * Why the adapter cannot change the exit code of its tool here, and what would: a run that
   * quarantine would excuse then stays `blocked`, with `wouldExcuse` and this reason.
   */
  exitCodeFixed?: string | undefined;
  /**
   * `false` when the adapter prints the exit code itself, as it may still change: the log of the
   * decision then names none.
   */
  logsExitCode?: boolean | undefined;
}

/** A failure of a {@link QuarantineSummary}. */
export interface QuarantineFailure {
  title: string;
  /** The test file, from the root of the repository, and the line the test begins at, when known. */
  file?: string;
  line?: number;
  automationKey?: string;
  /** The case of the test, when it is known, and its page in Probara. */
  caseDisplayId?: string;
  url?: string;
  /** The message of the error the test failed with. */
  error?: string;
}

/** A failure that does not block, and why. */
export interface QuarantinedFailure extends QuarantineFailure {
  caseDisplayId: string;
  /** What Probara says of the test: `flaky`, `broken` or `healthy`. */
  status: QuarantinedTest['status'];
  /** Whether a rule of the project quarantined it (`automatic`) or a person did (`override`). */
  source: QuarantinedTest['source'];
  /** The page of the test case. */
  url: string;
}

/** What quarantine decided about the exit code of a run that failed. */
export interface QuarantineSummary {
  /**
   * - `excused`: only quarantined tests (and new tests that passed when repeated) failed, and
   *   Probara recorded them. The exit code is 0.
   * - `blocked`: something else failed too, or a quarantined failure was not recorded.
   * - `dry_run`: nothing was changed; `wouldExcuse` says what quarantine would have done.
   * - `off`: the project, or this run, does not use quarantine.
   * - `unavailable`: Probara could not say which tests are quarantined.
   */
  status: 'excused' | 'blocked' | 'dry_run' | 'off' | 'unavailable';
  /** With `dry_run`, or when the adapter cannot change the exit code: it would have been 0. */
  wouldExcuse?: boolean;
  quarantined: QuarantinedFailure[];
  blocking: QuarantineFailure[];
  /** The new tests that failed in one attempt and passed in another: they do not block. */
  flakyNewTests: QuarantineFailure[];
  otherFailures: string[];
  originalExitCode: number;
  exitCode: number;
  /** Why the original exit code stays although every failure is quarantined, or none could be told. */
  reason?: string;
}

/** The identity of an execution: the same for every attempt of one test. */
export function identityOf(entry: ReportResultEntry): string {
  const { caseDisplayId, automationKey, parameters } = entry;
  return JSON.stringify([
    caseDisplayId?.toUpperCase() ?? null,
    automationKey ?? null,
    Object.entries(parameters ?? {}).sort(([left], [right]) => (left < right ? -1 : 1)),
  ]);
}

/** One failure, as the entries it was reported with (one per linked case). */
export interface JudgedFailure {
  title: string;
  line?: number | undefined;
  /** Each entry with the quarantined test it matched, if any, and its case when it is known. */
  entries: readonly {
    entry: ReportResultEntry;
    test: QuarantinedTest | undefined;
    caseDisplayId: string | undefined;
    url: string | undefined;
  }[];
}

/** What {@link judge} needs to know. */
export interface Judgement {
  mode: QuarantineMode;
  failures: readonly JudgedFailure[];
  flakyNewTests: readonly JudgedFailure[];
  otherFailures: readonly string[];
  originalExitCode: number;
}

/** Where a failed test is: a line says nothing without its file. */
export function placeOf(
  { file }: ReportResultEntry,
  line: number | undefined,
): Pick<QuarantineFailure, 'file' | 'line'> {
  if (file === undefined) return {};
  return line !== undefined && Number.isSafeInteger(line) && line > 0 ? { file, line } : { file };
}

function labelOf(failure: JudgedFailure): QuarantineFailure {
  const [first] = failure.entries;
  const { automationKey, error } = first?.entry ?? {};
  const caseDisplayId = first?.caseDisplayId;
  return {
    title: failure.title,
    ...(first === undefined ? {} : placeOf(first.entry, failure.line)),
    ...(automationKey === undefined ? {} : { automationKey }),
    ...(caseDisplayId === undefined ? {} : { caseDisplayId }),
    ...(first?.url === undefined ? {} : { url: first.url }),
    ...(error?.message === undefined ? {} : { error: error.message }),
  };
}

/**
 * Decides from the failures of a run. A test linked to several cases is quarantined only when all
 * of them are. An original exit code that no failure explains blocks.
 */
export function judge({
  mode,
  failures,
  flakyNewTests,
  otherFailures,
  originalExitCode,
}: Judgement): QuarantineSummary {
  const quarantined: QuarantinedFailure[] = [];
  const blocking: QuarantineFailure[] = [];
  for (const failure of failures) {
    const matches = failure.entries.map(({ test, url }) =>
      test === undefined || url === undefined ? undefined : { test, url },
    );
    const [first] = matches;
    if (first === undefined || matches.includes(undefined)) {
      blocking.push(labelOf(failure));
      continue;
    }
    quarantined.push({
      ...labelOf(failure),
      caseDisplayId: first.test.caseDisplayId,
      status: first.test.status,
      source: first.test.source,
      url: first.url,
    });
  }
  const excused =
    quarantined.length + flakyNewTests.length > 0 &&
    blocking.length === 0 &&
    otherFailures.length === 0;
  const details = {
    quarantined,
    blocking,
    flakyNewTests: flakyNewTests.map(labelOf),
    otherFailures: [...otherFailures],
    originalExitCode,
  };
  if (mode === 'dry-run') {
    return { status: 'dry_run', wouldExcuse: excused, ...details, exitCode: originalExitCode };
  }
  if (mode === 'off' && !excused) {
    return { status: 'off', ...details, exitCode: originalExitCode };
  }
  return excused
    ? { status: 'excused', ...details, exitCode: 0 }
    : { status: 'blocked', ...details, exitCode: originalExitCode };
}

const MAX_LISTED = 20;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function listed<T>(items: readonly T[], line: (item: T) => string): string[] {
  const lines = items.slice(0, MAX_LISTED).map((item) => `  - ${line(item)}`);
  const more = items.length - lines.length;
  return more > 0 ? [...lines, `  - and ${more} more`] : lines;
}

function nameOf({ title, caseDisplayId }: QuarantineFailure): string {
  return caseDisplayId === undefined ? title : `${title} (${caseDisplayId})`;
}

/**
 * The lines a run prints about its quarantine, empty when there is nothing to say. Without
 * `logsExitCode` they name no exit code: who asked prints it.
 */
export function quarantineLines(summary: QuarantineSummary, logsExitCode = true): string[] {
  const { status, quarantined, blocking, flakyNewTests, otherFailures } = summary;
  const { originalExitCode, reason } = summary;
  if (status === 'off') return [];
  if (status === 'unavailable') {
    return [
      `Quarantine was not applied: ${reason ?? 'Probara did not answer'}${logsExitCode ? `. The exit code stays ${originalExitCode}` : ''}`,
    ];
  }
  const dry = status === 'dry_run';
  if (quarantined.length + flakyNewTests.length === 0 && !dry) return [];
  const blocked = blocking.length + otherFailures.length;
  const lines = [
    ...(quarantined.length === 0
      ? dry
        ? ['No failure is quarantined in Probara']
        : []
      : [
          `${plural(quarantined.length, 'failure is', 'failures are')} quarantined in Probara:`,
          ...listed(
            quarantined,
            (test) =>
              `${nameOf(test)}: ${test.status}, quarantined ${test.source === 'override' ? 'by hand' : 'automatically'}, ${test.url}`,
          ),
        ]),
    ...(flakyNewTests.length === 0
      ? []
      : [
          `${plural(flakyNewTests.length, 'new test', 'new tests')} failed and then passed when repeated:`,
          ...listed(flakyNewTests, nameOf),
        ]),
    ...(blocked === 0
      ? []
      : [
          `${plural(blocked, 'failure is', 'failures are')} not quarantined:`,
          ...listed([...blocking.map(nameOf), ...otherFailures], (text) => text),
        ]),
  ];
  if (!logsExitCode) {
    if (dry) {
      lines.push(
        `Quarantine dry run: it would ${summary.wouldExcuse === true ? '' : 'not '}excuse the failures`,
      );
    } else if (reason !== undefined) lines.push(`Quarantine was not applied: ${reason}`);
  } else if (dry) {
    lines.push(
      `Quarantine dry run: the exit code stays ${originalExitCode}${summary.wouldExcuse === true ? ' and would be 0' : ''}`,
    );
  } else if (status === 'excused') {
    lines.push(
      `Exit code 0 instead of ${originalExitCode}: ${quarantined.length === 0 ? 'every new test passed when repeated' : 'only quarantined tests failed'}`,
    );
  } else {
    lines.push(
      `The exit code stays ${originalExitCode}${reason === undefined ? '' : `: ${reason}`}`,
    );
  }
  return lines;
}
