/** `probara validate <format> <paths...>`: checks report files without importing them. */
import { readFile } from 'node:fs/promises';
import { readBazelEvents } from '../bazel/events.js';
import { readBazelBuild } from '../bazel/reports.js';
import { EXIT_OK, EXIT_USAGE } from '../exit-codes.js';
import { displayPath, messageOf } from '../files.js';
import { validateJUnit, type JUnitValidation } from '../junit/validate.js';
import { UsageError, type ParsedCommandLine } from '../options.js';
import { matchReports } from '../reports.js';
import { timeOf, timestampWarnings } from '../timestamps.js';
import type { CommandContext } from './context.js';
import { plural } from './reporting.js';

export type ValidatedFormat = 'junit' | 'bazel';

type Validation =
  ({ format: 'junit' } & JUnitValidation) | { format: 'bazel'; tests: number; warnings: string[] };

type Checked =
  ({ path: string; valid: true } & Validation) | { path: string; valid: false; error: string };

interface Reading {
  /** The path the messages name. */
  path: string;
  cwd: string;
  now: Date;
}

const FILES: Readonly<Record<ValidatedFormat, string>> = {
  junit: 'JUnit file',
  bazel: 'build event file',
};

async function validateBazel(file: string, { path, cwd, now }: Reading): Promise<Validation> {
  const build = readBazelEvents(await readFile(file));
  const { finals, outsideFailures, warnings, notes } = await readBazelBuild(build, {
    filePath: path,
    cwd,
  });
  const times = finals.map(({ startedAt }) => timeOf(startedAt));
  const undated = times.filter((time) => time === undefined).length;
  const tests = (count: number) => plural(count, 'test');
  return {
    format: 'bazel',
    tests: finals.length,
    warnings: [
      ...(finals.length === 0 ? ['it holds no test that ran'] : []),
      ...[...warnings, ...notes].map((warning) => withoutPath(warning, path)),
      ...outsideFailures.map(
        (failure) => `failed outside the tests: ${withoutPath(failure, path)}`,
      ),
      ...(undated === 0
        ? []
        : [`${tests(undated)} without a timestamp: the time of the import is used`]),
      ...timestampWarnings(
        times.filter((time) => time !== undefined),
        now,
        tests,
      ),
    ],
  };
}

const VALIDATORS: Readonly<
  Record<ValidatedFormat, (file: string, reading: Reading) => Promise<Validation>>
> = {
  junit: async (file, { path, now }) => ({
    format: 'junit',
    ...validateJUnit(await readFile(file, 'utf8'), path, now),
  }),
  bazel: validateBazel,
};

function withoutPath(message: string, path: string): string {
  const prefix = `${path}: `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

async function check(format: ValidatedFormat, file: string, reading: Reading): Promise<Checked> {
  const { path } = reading;
  try {
    return { path, valid: true, ...(await VALIDATORS[format](file, reading)) };
  } catch (error) {
    return { path, valid: false, error: withoutPath(messageOf(error), path) };
  }
}

export function validateReports(format: ValidatedFormat) {
  const help = `probara validate ${format}`;
  return async (
    { values, positionals }: ParsedCommandLine,
    { io, logger, output }: CommandContext,
  ): Promise<number> => {
    if (positionals.length === 0) {
      throw new UsageError(`Missing the ${FILES[format]}s to check`, help);
    }
    const matched = await matchReports(format, positionals, io.cwd);
    if (matched.files.length === 0) {
      throw new UsageError(`No ${FILES[format]} matched ${positionals.join(', ')}`, help);
    }
    for (const pattern of matched.unmatched) logger.warn(`No file matched ${pattern}`);
    for (const directory of matched.directories) logger.warn(`Ignored ${directory}: a directory`);
    const now = io.now?.() ?? new Date();
    const files = await Promise.all(
      matched.files.map((file) =>
        check(format, file, { path: displayPath(file, io.cwd), cwd: io.cwd, now }),
      ),
    );
    const invalid = files.filter(({ valid }) => !valid).length;
    const exitCode = invalid === 0 ? EXIT_OK : EXIT_USAGE;
    if (values.get('json') === true) {
      output.json({ exitCode, files });
      return exitCode;
    }
    for (const file of files) {
      if (!file.valid) {
        output.line(`${file.path}: invalid: ${file.error}`);
        continue;
      }
      const kind = file.format === 'junit' ? file.dialect : file.format;
      output.line(`${file.path}: valid (${kind}, ${plural(file.tests, 'test')})`);
      for (const warning of file.warnings) output.line(`  warning: ${warning}`);
    }
    if (invalid > 0) logger.error(`Exit 2: ${plural(invalid, 'file')} cannot be imported`);
    return exitCode;
  };
}
