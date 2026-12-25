/** `probara validate junit <paths...>`: checks JUnit files without importing them. */
import { readFile } from 'node:fs/promises';
import { EXIT_OK, EXIT_USAGE } from '../exit-codes.js';
import { displayPath, matchFiles, messageOf } from '../files.js';
import { validateJUnit, type JUnitValidation } from '../junit/validate.js';
import { UsageError, type ParsedCommandLine } from '../options.js';
import type { CommandContext } from './context.js';
import { plural } from './reporting.js';

const HELP = 'probara validate junit';

type Checked =
  ({ path: string; valid: true } & JUnitValidation) | { path: string; valid: false; error: string };

async function check(file: string, path: string): Promise<Checked> {
  try {
    return { path, valid: true, ...validateJUnit(await readFile(file, 'utf8'), path) };
  } catch (error) {
    const message = messageOf(error);
    const prefix = `${path}: `;
    return {
      path,
      valid: false,
      error: message.startsWith(prefix) ? message.slice(prefix.length) : message,
    };
  }
}

export async function validateJunit(
  { values, positionals }: ParsedCommandLine,
  { io, logger, output }: CommandContext,
): Promise<number> {
  if (positionals.length === 0) {
    throw new UsageError('Missing the JUnit files (or globs, or directories) to check', HELP);
  }
  const matched = await matchFiles(positionals, io.cwd);
  if (matched.files.length === 0) {
    throw new UsageError(`No JUnit file matched ${positionals.join(', ')}`, HELP);
  }
  for (const pattern of matched.unmatched) logger.warn(`No file matched ${pattern}`);
  const files = await Promise.all(
    matched.files.map((file) => check(file, displayPath(file, io.cwd))),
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
    output.line(`${file.path}: valid (${file.dialect}, ${plural(file.tests, 'test')})`);
    for (const warning of file.warnings) output.line(`  warning: ${warning}`);
  }
  if (invalid > 0) logger.error(`Exit 2: ${plural(invalid, 'file')} cannot be imported`);
  return exitCode;
}
