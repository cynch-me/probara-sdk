/**
 * The files `probara snap upload` sends: the PNG files a directory holds, and what the
 * `.probara.json` next to one says of it. Every problem is found before anything is sent.
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SnapScreenshotInput } from '@probara/core';
import { glob } from 'tinyglobby';
import { stringOf, UsageError, type ParsedCommandLine } from '../options.js';
import type { CommandContext } from './context.js';
import { plural } from './reporting.js';

const HELP = 'probara snap upload';
const SIDECAR = '.probara.json';
const PNG = /\.png$/i;
const NAME = '{name}';

type Field = (value: unknown) => string | undefined;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isText = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const isPositive = (value: unknown) => Number.isInteger(value) && (value as number) > 0;
const text: Field = (value) => (isText(value) ? undefined : 'must be a text');
const object: Field = (value) => (isObject(value) ? undefined : 'must be an object');
const texts: Field = (value) =>
  Array.isArray(value) && value.length > 0 && value.every(isText)
    ? undefined
    : 'must be a list of texts';

const TEST_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
  automationKey: isText,
  caseDisplayIds: (value) => texts(value) === undefined,
  titlePath: (value) => texts(value) === undefined,
  file: isText,
  line: isPositive,
  column: isPositive,
  tags: (value) => texts(value) === undefined,
};

function testProblem(value: unknown): string | undefined {
  return isObject(value) &&
    Object.entries(value).every(([name, field]) => TEST_FIELDS[name]?.(field) === true)
    ? undefined
    : `must be an object with only ${Object.keys(TEST_FIELDS).join(', ')}`;
}

/** What a `.probara.json` may say, and what is wrong with a value. */
const FIELDS: Readonly<Record<string, Field>> = {
  name: text,
  browser: text,
  browserVersion: text,
  viewport: (value) =>
    isObject(value) && isPositive(value['width']) && isPositive(value['height'])
      ? undefined
      : 'must be { "width": 1280, "height": 720 }, in pixels',
  colorMode: (value) =>
    value === 'light' || value === 'dark' ? undefined : 'must be light or dark',
  threshold: (value) =>
    typeof value === 'number' && value >= 0 && value <= 1
      ? undefined
      : 'must be a number between 0 and 1',
  url: text,
  baseName: (value) =>
    isText(value) || texts(value) === undefined ? undefined : 'must be a text or a list of texts',
  test: testProblem,
  automationLibrary: object,
  description: text,
  tags: texts,
  diff: object,
};

interface Sidecar {
  fields: Partial<SnapScreenshotInput>;
  problems: string[];
  unknown: string[];
}

async function sidecarOf(path: string, shown: string): Promise<Sidecar | undefined> {
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return undefined;
    return { fields: {}, problems: [`${shown} could not be read`], unknown: [] };
  }
  const wrong = (problem: string) => ({ fields: {}, problems: [problem], unknown: [] });
  let described: unknown;
  try {
    described = JSON.parse(content);
  } catch {
    return wrong(`${shown} is not valid JSON`);
  }
  if (!isObject(described)) return wrong(`${shown} must hold a JSON object`);
  const entries = Object.entries(described).filter(([name]) => name !== '$schema');
  const known = entries.filter(([name]) => Object.hasOwn(FIELDS, name));
  return {
    fields: Object.fromEntries(known),
    problems: known.flatMap(([name, value]) => {
      const problem = FIELDS[name]?.(value);
      return problem === undefined ? [] : [`${shown}: ${name} ${problem}`];
    }),
    unknown: entries.flatMap(([name]) => (Object.hasOwn(FIELDS, name) ? [] : [name])),
  };
}

function patternsOf(parsed: ParsedCommandLine, name: string): string[] | undefined {
  const given = parsed.values.get(name);
  return Array.isArray(given) && given.length > 0 ? given : undefined;
}

/** The paths of the PNG files to send, from `root` with `/`, sorted. */
async function pathsOf(parsed: ParsedCommandLine, root: string, shown: string): Promise<string[]> {
  const isDirectory = await stat(root).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!isDirectory) throw new UsageError(`${shown} is not a directory`, HELP);
  const files = patternsOf(parsed, 'files');
  const found = await glob(files ?? ['**/*.png'], {
    cwd: root,
    ignore: patternsOf(parsed, 'ignore') ?? [],
    dot: true,
    onlyFiles: true,
    expandDirectories: false,
    followSymbolicLinks: false,
  });
  const paths = found.filter((path) => !path.endsWith(SIDECAR)).sort();
  if (paths.length === 0) {
    throw new UsageError(
      files === undefined
        ? `${shown} holds no .png file${patternsOf(parsed, 'ignore') === undefined ? '' : ' that --ignore keeps'}`
        : `No file under ${shown} matches ${files.join(', ')}`,
      HELP,
    );
  }
  const others = paths.filter((path) => !PNG.test(path));
  if (others.length > 0) {
    const named = others.slice(0, 5).join(', ');
    throw new UsageError(
      `Probara Snap takes PNG files only: ${named}${others.length > 5 ? ` and ${others.length - 5} more` : ''}`,
      HELP,
    );
  }
  return paths;
}

/**
 * The screenshots of a directory: each is named by its path without `.png` and described by
 * `described` (the flags), and by its `.probara.json`, which wins.
 */
export async function screenshotsUnder(
  parsed: ParsedCommandLine,
  { root, shown }: { root: string; shown: string },
  described: Partial<SnapScreenshotInput>,
  { logger }: CommandContext,
): Promise<SnapScreenshotInput[]> {
  const paths = await pathsOf(parsed, root, shown);
  const baseName = stringOf(parsed.values, 'base-name');
  if (baseName !== undefined && !baseName.includes(NAME) && paths.length > 1) {
    throw new UsageError(
      `--base-name names ${plural(paths.length, 'screenshot')} the same: write {name} where the name of each one goes, such as old/{name}`,
      HELP,
    );
  }
  const problems: string[] = [];
  const screenshots: SnapScreenshotInput[] = [];
  for (const path of paths) {
    const name = path.replace(PNG, '');
    const file = `${shown.replace(/[\\/]+$/, '')}/${path}${SIDECAR}`;
    const sidecar = await sidecarOf(join(root, `${path}${SIDECAR}`), file);
    problems.push(...(sidecar?.problems ?? []));
    if (sidecar !== undefined && sidecar.unknown.length > 0) {
      logger.warn(
        `${file}: ignored the unknown field${sidecar.unknown.length === 1 ? '' : 's'} ${sidecar.unknown.join(', ')}`,
      );
    }
    screenshots.push({
      name,
      ...described,
      ...(baseName === undefined ? {} : { baseName: baseName.replaceAll(NAME, () => name) }),
      ...sidecar?.fields,
      path: join(root, path),
    });
  }
  if (problems.length > 0) throw new UsageError(problems.join('; '), HELP);
  return screenshots;
}
