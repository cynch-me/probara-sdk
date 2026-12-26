/** The test results of a Bazel build: the `test.xml` of every attempt its build events name. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { nativeStatusField, type TestResultInput } from '@probara/core';
import type { JUnitDialect } from '../junit/dialects.js';
import { junitToResults, type JUnitConversion } from '../junit/to-results.js';
import type { BazelAttempt, BazelBuild } from './events.js';

export interface BazelReadingOptions {
  /** The path of the build event file, named in messages. */
  filePath: string;
  cwd: string;
  projectCodes?: readonly string[] | undefined;
  errorStatus?: 'failed' | 'blocked' | undefined;
  attachOutput?: boolean | undefined;
  dialect?: JUnitDialect | undefined;
}

export interface BazelReading extends Pick<
  JUnitConversion,
  'results' | 'finals' | 'outsideFailures' | 'outsideResults' | 'warnings' | 'leftOut'
> {
  /** What the import says that is no problem: how many targets came from the cache. */
  notes: string[];
}

const PASSED: ReadonlySet<string> = new Set(['PASSED', 'FLAKY']);
/** The exit codes of a build whose tests, at most, failed. */
const SUCCESS = 0;
export const BAZEL_TESTS_FAILED = 3;

/** `//shop/cart:cart_test` as the file of its tests: `shop/cart:cart_test`. */
export function targetFile(label: string): string {
  return label.replace(/^@@?(?=\/\/)/, '').replace(/^\/\//, '');
}

/** The path of a target in its workspace: `shop/cart/cart_test`, under the folder of its package. */
function targetPath(label: string): string | undefined {
  const match = /^(?:@@?)?\/\/([^:]*)(?::(.+))?$/.exec(label);
  if (match === null) return undefined;
  const [, folder = '', target] = match;
  // `//shop/cart` is short for `//shop/cart:cart`.
  return [folder, target ?? folder.split('/').at(-1) ?? ''].filter((part) => part !== '').join('/');
}

function shardKey({ label, configuration, run, shard }: BazelAttempt): string {
  return JSON.stringify([label, configuration, run, shard]);
}

/** The text of the `test.xml` of an attempt, or why it cannot be read. */
async function reportOf(
  report: NonNullable<BazelAttempt['report']>,
): Promise<{ text: string } | { problem: string }> {
  if ('text' in report) return report;
  if (!report.uri.startsWith('file:')) {
    return {
      problem:
        'its test.xml is only in the remote cache: run Bazel with --remote_download_outputs=all, or --remote_download_regex=.*/test.xml',
    };
  }
  try {
    return { text: await readFile(fileURLToPath(report.uri), 'utf8') };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return {
      problem: `its test.xml could not be read (${typeof code === 'string' ? code : String(error)})`,
    };
  }
}

/** The result of a target nothing more is known of: the target is the test. */
function targetResult(attempt: BazelAttempt): TestResultInput {
  const { status } = attempt;
  const passed = PASSED.has(status);
  const ownersPath = targetPath(attempt.label);
  return {
    identity: { file: targetFile(attempt.label), titlePath: [attempt.label] },
    ...(ownersPath === undefined ? {} : { ownersPath }),
    status: passed ? 'passed' : 'failed',
    ...(passed ? {} : nativeStatusField(status.toLowerCase())),
    ...(passed ? {} : { error: { message: `Bazel says the target ended ${status}` } }),
    ...(status === 'TIMEOUT' ? { timedOut: true } : {}),
    ...(attempt.durationMs === undefined ? {} : { durationMs: attempt.durationMs }),
  };
}

function convertReport(
  text: string,
  attempt: BazelAttempt,
  options: BazelReadingOptions,
): JUnitConversion {
  const conversion = junitToResults(text, {
    ...options,
    filePath: `${options.filePath}: ${attempt.label}`,
  });
  const ownersPath = targetPath(attempt.label);
  for (const result of conversion.results) {
    if (
      result.identity.file === undefined &&
      result.file === undefined &&
      ownersPath !== undefined
    ) {
      result.ownersPath = ownersPath;
    }
    // The same class may be tested by two targets: the target keeps their keys apart.
    result.identity = {
      ...result.identity,
      file: result.identity.file ?? targetFile(attempt.label),
    };
    if (result.startedAt === undefined && attempt.startedAt !== undefined) {
      result.startedAt = attempt.startedAt;
    }
  }
  return conversion;
}

/** Numbers the executions of each test of a target, over its attempts and its runs. */
function numberAttempts(executions: ReadonlyMap<string, readonly TestResultInput[]>): void {
  for (const results of executions.values()) {
    const byTest = new Map<string, TestResultInput[]>();
    for (const result of results) {
      const test = JSON.stringify([result.identity, result.caseDisplayId ?? null]);
      byTest.set(test, [...(byTest.get(test) ?? []), result]);
    }
    for (const attempts of byTest.values()) {
      if (attempts.length < 2) continue;
      attempts.forEach((result, index) => {
        result.attempt = index + 1;
      });
    }
  }
}

/** What the build says failed besides the tests of its targets. */
function buildFailures(build: BazelBuild): string[] {
  const reported = new Set(build.attempts.map(({ label }) => label));
  return [
    ...build.aborted,
    ...build.targets.flatMap(({ label, status }) => {
      if (PASSED.has(status)) return [];
      const testsFailed = status === 'FAILED' || status === 'TIMEOUT';
      return testsFailed && reported.has(label) ? [] : [`${label} ended ${status}`];
    }),
    ...(build.cut || build.finished === undefined
      ? ['the build events stop before the end of the build']
      : build.finished.code === SUCCESS || build.finished.code === BAZEL_TESTS_FAILED
        ? []
        : [`Bazel ended with ${build.finished.name} (exit code ${build.finished.code})`]),
  ];
}

/**
 * Reads the results of a build. A result from a cache is not an execution of this build: it is
 * counted in a note and never reported.
 */
export async function readBazelBuild(
  build: BazelBuild,
  options: BazelReadingOptions,
): Promise<BazelReading> {
  const reading: BazelReading = {
    results: [],
    finals: [],
    outsideFailures: [],
    outsideResults: new Set(),
    warnings: [],
    leftOut: 0,
    notes: [],
  };
  const outsideResults = new Set<TestResultInput>();
  const ran = build.attempts.filter(({ cached }) => !cached);
  /** The last attempt of each run of each shard: what counts. */
  const last = new Map<string, BazelAttempt>();
  for (const attempt of ran) {
    const known = last.get(shardKey(attempt));
    if (known === undefined || known.attempt <= attempt.attempt) {
      last.set(shardKey(attempt), attempt);
    }
  }
  const executions = new Map<string, TestResultInput[]>();

  for (const attempt of ran) {
    const { label, status, report } = attempt;
    const isLast = last.get(shardKey(attempt)) === attempt;
    const source =
      report === undefined ? { problem: 'it wrote no test.xml' } : await reportOf(report);
    let results: TestResultInput[];
    let finals: TestResultInput[];
    let outside: string[] = [];
    if ('problem' in source) {
      reading.warnings.push(
        `${options.filePath}: ${label}: ${source.problem}: the target is reported as one test`,
      );
      results = [targetResult(attempt)];
      finals = results;
      // Its tests exist and cannot be seen: which of them failed is not known.
      if (report !== undefined && !PASSED.has(status)) {
        outside = [`${label} ended ${status}, and ${source.problem}`];
        for (const result of results) outsideResults.add(result);
      }
    } else {
      const conversion = convertReport(source.text, attempt, options);
      ({ results, finals } = conversion);
      reading.warnings.push(...conversion.warnings);
      for (const result of conversion.outsideResults) outsideResults.add(result);
      outside = conversion.outsideFailures;
      if (isLast) reading.leftOut += conversion.leftOut;
      const failed = finals.some(
        (result) => result.status === 'failed' || result.status === 'blocked',
      );
      if (!PASSED.has(status) && !failed) {
        outside = [...outside, `${label} ended ${status} although none of its tests failed`];
      }
    }
    reading.results.push(...results);
    const group = JSON.stringify([label, attempt.configuration, attempt.shard]);
    executions.set(group, [...(executions.get(group) ?? []), ...results]);
    if (isLast) {
      reading.finals.push(...finals);
      reading.outsideFailures.push(...outside);
    }
  }
  numberAttempts(executions);
  reading.outsideResults = outsideResults;
  reading.outsideFailures.push(
    ...buildFailures(build).map((line) => `${options.filePath}: ${line}`),
  );
  const cached = new Set(
    build.attempts.filter((attempt) => attempt.cached).map(({ label }) => label),
  ).size;
  if (cached > 0) {
    reading.notes.push(
      `${options.filePath}: ${cached} ${cached === 1 ? 'target comes' : 'targets come'} from the cache and did not run: not reported`,
    );
  }
  return reading;
}
