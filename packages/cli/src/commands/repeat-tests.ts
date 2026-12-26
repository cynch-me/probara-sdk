/**
 * Repeating the new tests of any tool that writes JUnit: once the command of `probara run` ended,
 * `--repeat-command` runs each test of its report that the project does not know. The rules are
 * those of the reporters: only an attempt known to have passed counts as a pass.
 */
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  createNewTestRepeater,
  loadRepeatPlan,
  RUN_DRY_RUN_VARIABLE,
  type NewTestRepeater,
  type ProbaraOptions,
  type TestResultInput,
} from '@probara/core';
import { EXIT_OK } from '../exit-codes.js';
import type { JUnitDialect } from '../junit/dialects.js';
import type { TestSource } from '../junit/to-results.js';
import { UsageError, type ParsedCommandLine } from '../options.js';
import { readReports, type ReportReadingOptions, type TestReport } from '../reports.js';
import { isBatchFile, runChild } from './child.js';
import type { CommandContext } from './context.js';
import { FIRST_RESERVED_CODE } from './exit-code.js';
import {
  parseRepeatCommand,
  placeholderValuesOf,
  repeatArguments,
  usesReport,
} from './repeat-command.js';
import { plural, runtimeOf } from './reporting.js';

/** What the options ask to repeat. */
export interface RepeatRequest {
  words: readonly string[];
  /** Whether a test never repeats, by its name or its class and name. */
  excluded: (source: TestSource) => boolean;
}

/** What the repeats say. */
export interface RepeatedTests {
  /** The results of the repeats, to send after those of the command. */
  results: TestResultInput[];
  /** The failures of tests that also passed, and block nothing. */
  flaky: TestResultInput[];
  /** The failures of tests that passed in the command, when a flaky new test blocks. */
  blocking: TestResultInput[];
}

/** A test of the report of the command. */
interface ReportedTest {
  source: TestSource;
  dialect: JUnitDialect | undefined;
  results: TestResultInput[];
  finals: TestResultInput[];
}

type AttemptOutcome = 'passed' | 'failed' | 'unknown';

function patternOf(text: string): RegExp {
  const parts = text.split('*').map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`));
  return new RegExp(`^${parts.join('.*')}$`, 's');
}

/** What `--repeat-command` and `--repeat-exclude` ask for; `undefined` without the command. */
export function repeatRequestOf(values: ParsedCommandLine['values']): RepeatRequest | undefined {
  const command = values.get('repeat-command');
  const exclude = values.get('repeat-exclude');
  if (typeof command !== 'string') {
    if (exclude === undefined) return undefined;
    throw new UsageError('--repeat-exclude goes with --repeat-command', 'probara run');
  }
  if (!Array.isArray(values.get('junit'))) {
    throw new UsageError(
      '--repeat-command needs the report of the tests: give it with --junit',
      'probara run',
    );
  }
  const patterns = (Array.isArray(exclude) ? exclude : []).map(patternOf);
  return {
    words: parseRepeatCommand(command),
    excluded: ({ name, classname }) =>
      patterns.some(
        (pattern) =>
          pattern.test(name) || (classname !== undefined && pattern.test(`${classname}.${name}`)),
      ),
  };
}

const keyOf = ({ classname, name }: TestSource): string => JSON.stringify([classname, name]);

const labelOf = ({ classname, name }: TestSource): string =>
  classname === undefined ? name : `${classname} > ${name}`;

/** The tests of the reports, but those two testcases share a name in: one run would be of both. */
function testsOf(reports: readonly TestReport[]): ReportedTest[] {
  const tests = new Map<string, ReportedTest>();
  const twins = new Set<string>();
  for (const { sources, finals, results, dialect, outsideResults } of reports) {
    if (sources === undefined) continue;
    const seen = new Map<string, TestSource>();
    const here = new Set<string>();
    for (const result of finals) {
      const source = sources.get(result);
      if (source === undefined || source.name === '' || outsideResults.has(result)) continue;
      const key = keyOf(source);
      if (tests.has(key) && (!here.has(key) || seen.get(key) !== source)) twins.add(key);
      here.add(key);
      seen.set(key, source);
      const test = tests.get(key) ?? { source, dialect, results: [], finals: [] };
      test.finals.push(result);
      tests.set(key, test);
    }
    for (const result of results) {
      const source = sources.get(result);
      if (source !== undefined && here.has(keyOf(source))) {
        tests.get(keyOf(source))?.results.push(result);
      }
    }
  }
  return [...tests].filter(([key]) => !twins.has(key)).map(([, test]) => test);
}

function isFailed({ status }: TestResultInput): boolean {
  return status === 'failed' || status === 'blocked';
}

function outcomeOf(finals: readonly TestResultInput[]): AttemptOutcome {
  if (finals.some(isFailed)) return 'failed';
  return finals.length > 0 && finals.every(({ status }) => status === 'passed')
    ? 'passed'
    : 'unknown';
}

/** How long the first attempt took; `undefined` when the report does not say. */
function durationOf({ results }: ReportedTest): number | undefined {
  return results.find(({ durationMs }) => durationMs !== undefined)?.durationMs;
}

function lastAttemptOf(results: readonly TestResultInput[]): number {
  return Math.max(1, ...results.map(({ attempt }) => attempt ?? 1));
}

export interface RepeatContext {
  options: ProbaraOptions;
  reading: ReportReadingOptions;
  /** A folder of its own, removed when the command ends. */
  folder: string;
  dryRun: boolean;
  /**
   * Runs `command` and gives the JUnit files it wrote: at `report`, else at the paths of `--junit`.
   */
  writtenBy: (command: () => Promise<unknown>, report: string | undefined) => Promise<string[]>;
  context: CommandContext;
}

/** Runs one test once more: its results, and how it ended. */
async function repeatOnce(
  argv: readonly string[],
  key: string,
  report: string | undefined,
  { reading, dryRun, writtenBy, context: { io } }: RepeatContext,
): Promise<{ results: TestResultInput[]; outcome: AttemptOutcome; problem?: string }> {
  let ended: Awaited<ReturnType<typeof runChild>> | undefined;
  const run = async () => {
    ended = await runChild(argv, dryRun ? { [RUN_DRY_RUN_VARIABLE]: '1' } : {}, io);
  };
  const unknown = (problem: string) => ({ results: [], outcome: 'unknown' as const, problem });
  const files = await writtenBy(run, report);
  if (ended === undefined || ended.kind === 'not-started') {
    return unknown(`the command could not start (${ended?.reason ?? 'no reason given'})`);
  }
  if (ended.signal !== undefined || ended.code >= FIRST_RESERVED_CODE || ended.code < 0) {
    return unknown(`the command crashed or was stopped (exit code ${ended.code})`);
  }
  if (files.length === 0) {
    return unknown(
      `the command ended with exit code ${ended.code} and wrote no report${report === undefined ? ' at the paths of --junit' : ''}`,
    );
  }
  const { reports, errors } = await readReports('junit', files, reading);
  if (errors[0] !== undefined) return unknown(errors[0]);
  const isOfTest =
    ({ sources }: TestReport) =>
    (result: TestResultInput) => {
      const source = sources?.get(result);
      return source !== undefined && keyOf(source) === key;
    };
  const results = reports.flatMap((each) => each.results.filter(isOfTest(each)));
  const finals = reports.flatMap((each) => each.finals.filter(isOfTest(each)));
  if (finals.length === 0) {
    return unknown(`the report of the command does not hold it (exit code ${ended.code})`);
  }
  const outcome = outcomeOf(finals);
  if (outcome === 'passed' && ended.code !== EXIT_OK) {
    return {
      results,
      outcome: 'unknown',
      problem: `it passed, but the command ended with exit code ${ended.code}`,
    };
  }
  return { results, outcome };
}

/** The tests to repeat, and how many times each. */
function newTestsOf(
  tests: readonly ReportedTest[],
  repeater: NewTestRepeater,
  { excluded }: RepeatRequest,
  logger: CommandContext['logger'],
): { test: ReportedTest; repeats: number }[] {
  const ran = tests.filter(({ finals }) => finals.some(({ status }) => status !== 'skipped'));
  const fresh = ran.filter(({ finals }) => finals.every((result) => repeater.isNew(result)));
  if (repeater.tooManyNew(fresh.length, ran.length)) {
    logger.info(
      `${fresh.length} of ${plural(ran.length, 'test')} look new, which is too many to repeat them`,
    );
    return [];
  }
  return fresh.flatMap((test) => {
    const duration = durationOf(test);
    const repeats =
      duration === undefined || excluded(test.source) ? 0 : repeater.repeatsAfter(duration);
    return repeats === 0 ? [] : [{ test, repeats }];
  });
}

/** Repeats the new tests of `reports`, and marks their results; nothing when none repeats. */
export async function repeatNewTests(
  request: RepeatRequest,
  reports: readonly TestReport[],
  repeating: RepeatContext,
): Promise<RepeatedTests> {
  const { options, reading, folder, context } = repeating;
  const { io, logger } = context;
  const repeated: RepeatedTests = { results: [], flaky: [], blocking: [] };
  const plan = await loadRepeatPlan({ ...options, ...runtimeOf(io, logger) });
  if (plan === undefined) return repeated;
  const repeater = createNewTestRepeater(plan, { rootDir: reading.rootDir });
  const chosen = newTestsOf(testsOf(reports), repeater, request, logger);
  if (chosen.length > 0) logger.info(`Repeating ${plural(chosen.length, 'new test')}`);
  const withReport = usesReport(request.words);
  const isBatch = isBatchFile(request.words[0] ?? '', io.cwd, io.env);
  let runs = 0;
  for (const { test, repeats } of chosen) {
    const { source, dialect } = test;
    const values = placeholderValuesOf(source, dialect, io.cwd);
    const attempts: TestResultInput[] = [];
    const outcomes: AttemptOutcome[] = [outcomeOf(test.finals)];
    let lastFailure = test.finals.filter(isFailed);
    let attempt = lastAttemptOf(test.results);
    for (let index = 0; index < repeats; index += 1) {
      const report = withReport ? join(folder, `repeat-${(runs += 1)}`, 'junit.xml') : undefined;
      if (report !== undefined) await mkdir(dirname(report), { recursive: true });
      const command = repeatArguments(request.words, {
        ...values,
        ...(report === undefined ? {} : { report }),
      });
      const problem =
        'problem' in command
          ? command.problem
          : isBatch && Object.values(values).some((value) => value.includes('"'))
            ? 'its name has a quote, which a batch file cannot take'
            : undefined;
      if (problem !== undefined || 'problem' in command) {
        logger.warn(`${labelOf(source)} is not repeated: ${problem ?? ''}`);
        break;
      }
      const ended = await repeatOnce(command.argv, keyOf(source), report, repeating);
      outcomes.push(ended.outcome);
      for (const result of ended.results) {
        result.attempt = attempt + (result.attempt ?? 1);
        result.repeat = 'new_test';
        attempts.push(result);
      }
      if (ended.results.length > 0) attempt = lastAttemptOf(ended.results);
      if (ended.outcome === 'failed') lastFailure = ended.results.filter(isFailed).slice(-1);
      if (ended.problem !== undefined) {
        // Another try would end the same way: the attempts so far decide, and this one is no pass.
        logger.warn(`Could not tell how a repeat of ${labelOf(source)} ended: ${ended.problem}`);
        break;
      }
    }
    if (attempts.length > 0) {
      for (const result of test.results) {
        result.attempt ??= 1;
        result.repeat = 'new_test';
      }
      repeated.results.push(...attempts);
    }
    if (!outcomes.includes('passed') || !outcomes.includes('failed')) continue;
    if (!repeater.failOnFlaky) {
      const own = test.finals.filter(isFailed);
      repeated.flaky.push(...(own.length > 0 ? own : lastFailure));
    } else {
      logger.warn(`${labelOf(source)} is new and flaky, which fails the run in this project`);
      if (outcomes[0] !== 'failed') repeated.blocking.push(...lastFailure);
    }
  }
  return repeated;
}
