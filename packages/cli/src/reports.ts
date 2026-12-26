/** Test reports of every format the CLI reads, as one shape for the imports and `probara run`. */
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { TestResultInput } from '@probara/core';
import { glob } from 'tinyglobby';
import { readBazelEvents } from './bazel/events.js';
import { readBazelBuild } from './bazel/reports.js';
import { cucumberFeaturesOf, resultsOfCucumber } from './cucumber/json.js';
import {
  byCodeUnits,
  displayPath,
  globOf,
  loadReports,
  matchFiles,
  messageOf,
  type LoadOptions,
  type MatchedFiles,
} from './files.js';
import type { JUnitDialect } from './junit/dialects.js';
import type { TestSource } from './junit/to-results.js';
import { locateSwiftTests } from './swift/declarations.js';
import { readXcresultTests } from './xcresult/tests.js';
import type { XcresultTool } from './xcresult/tool.js';

export const REPORT_FORMATS = ['junit', 'cucumber', 'bazel', 'xcresult'] as const;

export type ReportFormat = (typeof REPORT_FORMATS)[number];

/** One report file (or bundle), read. */
export interface TestReport {
  /** The path as logs and output name it. */
  path: string;
  format: ReportFormat;
  /** Of a JUnit file: which tool wrote it. */
  dialect?: JUnitDialect;
  /** One result per execution and linked case: a test that ran again has one per attempt. */
  results: TestResultInput[];
  /** The results that say how each test ended. */
  finals: TestResultInput[];
  /** What failed besides the tests, one line each: quarantine never excuses it. */
  outsideFailures: string[];
  /** The `finals` that are no test, which `outsideFailures` already says. */
  outsideResults: ReadonlySet<TestResultInput>;
  /** Of a JUnit file: the testcase each result was read from. */
  sources?: ReadonlyMap<TestResultInput, TestSource>;
  warnings: string[];
  notes: string[];
  /** The unhandled errors left out of the results. */
  leftOut: number;
}

export interface ReportReadingOptions extends LoadOptions {
  /**
   * The directory the feature files of a Cucumber report are relative to, and the sources of Swift
   * tests are looked for in.
   */
  rootDir: string;
  xcresult: XcresultTool;
}

export interface ReportsReading {
  reports: TestReport[];
  /** The files that could not be read or are not a report, one line each. */
  errors: string[];
}

const BUNDLE = '.xcresult';

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** The result bundles (directories) and the JSON files of each pattern. */
async function matchBundles(patterns: readonly string[], cwd: string): Promise<MatchedFiles> {
  const matched: MatchedFiles = { files: [], unmatched: [], directories: [] };
  const options = { absolute: true, dot: false, expandDirectories: false, onlyDirectories: true };
  for (const pattern of patterns) {
    const path = resolve(cwd, pattern);
    let found: string[];
    if (!(await isDirectory(path))) {
      const { files } = await matchFiles([pattern], cwd, { directoryGlob: false });
      const bundles = await glob(globOf(pattern), { ...options, cwd });
      found = [...files, ...bundles.filter((bundle) => /\.xcresult\/?$/.test(bundle))];
    } else if (path.endsWith(BUNDLE)) found = [path];
    else found = await glob(`**/*${BUNDLE}`, { ...options, cwd: path });
    if (found.length === 0) matched.unmatched.push(pattern);
    const added = found.map((file) => resolve(file)).sort(byCodeUnits);
    matched.files.push(...added.filter((file) => !matched.files.includes(file)));
  }
  return matched;
}

/** The files of a format the patterns stand for: files, directories and globs. */
export function matchReports(
  format: ReportFormat,
  patterns: readonly string[],
  cwd: string,
): Promise<MatchedFiles> {
  switch (format) {
    case 'junit':
      return matchFiles(patterns, cwd);
    case 'cucumber':
      return matchFiles(patterns, cwd, { directoryGlob: '**/*.json' });
    case 'bazel':
      return matchFiles(patterns, cwd, { directoryGlob: false });
    case 'xcresult':
      return matchBundles(patterns, cwd);
  }
}

/** One file read into a report, or the problems that make it unreadable. */
type Reading = Omit<TestReport, 'path' | 'format'> | { problems: string[] };

function readingProblem(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  return `could not be read (${typeof code === 'string' ? code : messageOf(error)})`;
}

async function readCucumber(
  file: string,
  path: string,
  { rootDir }: ReportReadingOptions,
): Promise<Reading> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    return { problems: [`${path}: ${readingProblem(error)}`] };
  }
  const read = cucumberFeaturesOf(text);
  if (!read.ok) return { problems: [`${path}: ${read.error}`] };
  const readFeature = async (feature: string): Promise<string | undefined> => {
    try {
      return await readFile(join(rootDir, feature), 'utf8');
    } catch {
      return undefined;
    }
  };
  const { errors, ...reading } = await resultsOfCucumber(read.features, { rootDir, readFeature });
  if (errors.length > 0) return { problems: errors };
  return { ...reading, finals: reading.results, leftOut: 0 };
}

async function readBazel(
  file: string,
  path: string,
  options: ReportReadingOptions,
): Promise<Reading> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(file);
  } catch (error) {
    return { problems: [`${path}: ${readingProblem(error)}`] };
  }
  try {
    return await readBazelBuild(readBazelEvents(bytes), { ...options, filePath: path });
  } catch (error) {
    return { problems: [`${path}: ${messageOf(error)}`] };
  }
}

async function readXcresult(
  file: string,
  path: string,
  options: ReportReadingOptions,
): Promise<Reading> {
  try {
    const text = (await isDirectory(file))
      ? await options.xcresult(file)
      : await readFile(file, 'utf8');
    const reading = readXcresultTests(text, {
      filePath: path,
      projectCodes: options.projectCodes,
    });
    const notes = await locateSwiftTests(reading.results, options.rootDir);
    return { ...reading, notes, leftOut: 0 };
  } catch (error) {
    return { problems: [`${path}: ${messageOf(error)}`] };
  }
}

const READERS = { cucumber: readCucumber, bazel: readBazel, xcresult: readXcresult } as const;

/** Reads every file of a format; `errors` names each one that cannot be imported. */
export async function readReports(
  format: ReportFormat,
  files: readonly string[],
  options: ReportReadingOptions,
): Promise<ReportsReading> {
  if (format === 'junit') {
    const { reports, errors } = await loadReports(files, options);
    const swift = reports.filter(({ isSwift }) => isSwift).flatMap(({ results }) => results);
    const [first, ...others] = reports.map((report) => ({
      ...report,
      format,
      notes: [] as string[],
    }));
    if (first === undefined) return { reports: [], errors };
    first.notes.push(...(await locateSwiftTests(swift, options.rootDir)));
    return { reports: [first, ...others], errors };
  }
  const reading: ReportsReading = { reports: [], errors: [] };
  for (const file of files) {
    const path = displayPath(file, options.cwd);
    const read = await READERS[format](file, path, options);
    if ('problems' in read) reading.errors.push(...read.problems);
    else reading.reports.push({ path, format, ...read });
  }
  return reading;
}

/** What several reports say together: what the exit code depends on. */
export interface GatheredReports {
  results: TestResultInput[];
  finals: TestResultInput[];
  /** The tests that ended failed or blocked. */
  failures: TestResultInput[];
  /** Everything else that failed, one line each. */
  otherFailures: string[];
  /** How many of them no result shows. */
  unseenFailures: number;
  leftOut: number;
}

export function gatherReports(reports: readonly TestReport[]): GatheredReports {
  const finals = reports.flatMap((report) => report.finals);
  const outside = new Set(reports.flatMap((report) => [...report.outsideResults]));
  const leftOut = reports.reduce((count, report) => count + report.leftOut, 0);
  return {
    results: reports.flatMap((report) => report.results),
    finals,
    failures: finals.filter(
      (result) =>
        (result.status === 'failed' || result.status === 'blocked') && !outside.has(result),
    ),
    otherFailures: [
      ...reports.flatMap((report) => report.outsideFailures),
      ...(leftOut === 0 ? [] : [`${leftOut} unhandled ${leftOut === 1 ? 'error' : 'errors'}`]),
    ],
    unseenFailures: reports.reduce(
      (count, { outsideFailures, outsideResults }) =>
        count + Math.max(0, outsideFailures.length - outsideResults.size),
      0,
    ),
    leftOut,
  };
}
