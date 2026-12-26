/**
 * `--repeat-command`: the command that runs one test, as the user writes it. It is split into
 * arguments once, before any test is known, and starts without a shell: whatever the name of a test
 * holds stays inside the argument its placeholder is in.
 */
import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { JUnitDialect } from '../junit/dialects.js';
import type { TestSource } from '../junit/to-results.js';
import { UsageError } from '../options.js';

const HELP = 'probara run';
const PLACEHOLDER = /\{(name|class|file|id|report)(:regex)?\}/g;
const ANY_PLACEHOLDER = /\{[a-z]+(?::[a-z]+)?\}/g;
const POSIX_SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'fish']);
const WINDOWS_SHELLS: ReadonlySet<string> = new Set(['cmd', 'powershell', 'pwsh']);

type Placeholder = 'name' | 'class' | 'file' | 'id' | 'report';
export type PlaceholderValues = Readonly<Partial<Record<Placeholder, string>>>;

/**
 * The words of a command line: quotes, double or single, keep a word whole. A backslash is itself,
 * as in a Windows path, except before a quote.
 */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    const next = text.charAt(index + 1);
    if (character === '\\' && (next === '"' || next === "'") && quote !== "'") {
      word = (word ?? '') + next;
      index += 1;
    } else if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else word = (word ?? '') + character;
    } else if (character === '"' || character === "'") {
      quote = character;
      word ??= '';
    } else if (/\s/.test(character)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? '') + character;
  }
  if (quote !== undefined) {
    throw new UsageError(`--repeat-command has a ${quote} that is not closed`, HELP);
  }
  if (word !== undefined) words.push(word);
  return words;
}

function placeholdersOf(word: string): string[] {
  return [...word.matchAll(PLACEHOLDER)].map(([, name = '']) => name);
}

/** The word of a shell's script that would hold the name of a test, which the shell would read. */
function scriptWithPlaceholder(words: readonly string[]): string | undefined {
  const nameOf = (word: string) =>
    basename(word.replaceAll('\\', '/'))
      .replace(/\.exe$/i, '')
      .toLowerCase();
  const holdsTest = (word: string | undefined) =>
    word !== undefined && placeholdersOf(word).some((name) => name !== 'report');
  for (const [index, word] of words.entries()) {
    const name = nameOf(word);
    if (WINDOWS_SHELLS.has(name)) return words.slice(index + 1).find(holdsTest);
    if (!POSIX_SHELLS.has(name)) continue;
    const option = words.findIndex((each, at) => at > index && /^-[a-z]*c$/.test(each));
    const script = option === -1 ? undefined : words[option + 1];
    if (holdsTest(script)) return script;
  }
  return undefined;
}

/** The words of `--repeat-command`, checked. */
export function parseRepeatCommand(text: string): string[] {
  const words = wordsOf(text);
  const [program] = words;
  if (program === undefined || program === '') {
    throw new UsageError('--repeat-command is empty', HELP);
  }
  if (placeholdersOf(program).length > 0) {
    throw new UsageError(
      '--repeat-command starts with a placeholder: start it with a program',
      HELP,
    );
  }
  const unknown = words
    .flatMap((word) => word.replace(PLACEHOLDER, '').match(ANY_PLACEHOLDER) ?? [])
    .at(0);
  if (unknown !== undefined) {
    throw new UsageError(
      `--repeat-command has no placeholder ${unknown}: use {id}, {name}, {class}, {file} or {report}`,
      HELP,
    );
  }
  if (
    !words.some((word) => placeholdersOf(word).some((name) => name === 'id' || name === 'name'))
  ) {
    throw new UsageError('--repeat-command must name the test, with {id} or {name}', HELP);
  }
  const script = scriptWithPlaceholder(words);
  if (script !== undefined) {
    throw new UsageError(
      `--repeat-command has a placeholder in the script of a shell (${script}), which would run what a test is named: call the program without a shell`,
      HELP,
    );
  }
  return words;
}

export function usesReport(words: readonly string[]): boolean {
  return words.some((word) => placeholdersOf(word).includes('report'));
}

function escapedForRegex(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);
}

/** The command for one test, or why it cannot be run for it. */
export function repeatArguments(
  words: readonly string[],
  values: PlaceholderValues,
): { argv: string[] } | { problem: string } {
  const argv: string[] = [];
  for (const word of words) {
    const missing = placeholdersOf(word).find((name) => values[name as Placeholder] === undefined);
    if (missing !== undefined) return { problem: `the report does not give its {${missing}}` };
    const filled = word.replace(PLACEHOLDER, (_whole, name: Placeholder, regex?: string) => {
      const value = values[name] ?? '';
      return regex === undefined ? value : escapedForRegex(value);
    });
    if (filled.startsWith('-') && !word.startsWith('-')) {
      return { problem: 'its name would be read as an option' };
    }
    // Neither a Windows command line nor any test tool takes these inside an argument.
    if (/[\0\r\n]/.test(filled)) return { problem: 'its name has a line break' };
    argv.push(filled);
  }
  return { argv };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The file and the classes of a pytest `classname`: `tests.test_cart.TestCart`. */
function pytestPlaceOf(
  classname: string,
  cwd: string,
): { file: string; classes: string[] } | undefined {
  const segments = classname.split('.');
  for (let length = segments.length; length > 0; length -= 1) {
    const file = `${segments.slice(0, length).join('/')}.py`;
    if (isFile(join(cwd, file))) return { file, classes: segments.slice(length) };
  }
  return undefined;
}

/** What the placeholders stand for in one test, but `{report}`. */
export function placeholderValuesOf(
  { name, classname, file }: TestSource,
  dialect: JUnitDialect | undefined,
  cwd: string,
): PlaceholderValues {
  const values = {
    name,
    ...(classname === undefined ? {} : { class: classname }),
    ...(file === undefined ? {} : { file }),
  };
  switch (dialect) {
    case 'pytest': {
      const place = pytestPlaceOf(classname ?? '', cwd);
      if (place === undefined) return values;
      return { ...values, file: place.file, id: [place.file, ...place.classes, name].join('::') };
    }
    case 'gotestsum':
      return {
        ...values,
        id: name
          .split('/')
          .map((segment) => `^${escapedForRegex(segment)}$`)
          .join('/'),
      };
    default: {
      // JUnit 5 writes the parameters of a method, or its empty parentheses, after its name.
      const method = /^[\w$]+(?=\()/.exec(name)?.[0] ?? name;
      const separator = dialect === 'surefire' ? '#' : '.';
      return {
        ...values,
        id: classname === undefined ? method : `${classname}${separator}${method}`,
      };
    }
  }
}
