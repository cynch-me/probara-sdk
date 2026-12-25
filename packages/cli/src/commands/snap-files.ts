/**
 * The files `probara snap upload` sends: the images and the ARIA snapshots a directory holds,
 * the texts `--files` names, and what the `.probara.json` next to one says of it. Every problem is found before anything is sent.
 */
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, posix, resolve } from 'node:path';
import {
  isSnapDiff,
  SNAP_SIDECAR as SIDECAR,
  type SavedSnapBuild,
  type SavedSnapList,
  type SnapScreenshotInput,
} from '@probara/core';
import { escapePath, glob } from 'tinyglobby';
import { stringOf, UsageError, type ParsedCommandLine } from '../options.js';
import type { CommandContext } from './context.js';
import { plural } from './reporting.js';

const HELP = 'probara snap upload';
const IMAGE = /\.(?:png|jpe?g|webp|avif|gif)$/i;
const ARIA = /\.aria\.ya?ml$/i;
const TEXT = /\.(?:txt|log|csv|json|ya?ml|xml|html?|md|markdown|css|m?js)$/i;
/** Texts are named: a directory of screenshots holds others, such as a report of the tool that took them. */
const DEFAULT_FILES = ['**/*.{png,jpg,jpeg,webp,avif,gif}', '**/*.aria.{yml,yaml}'];
/** The list a run saves next to the screenshots it did not send. */
const LISTS = `**/build*${SIDECAR}`;
const NAME = '{name}';

type Field = (value: unknown) => string | undefined;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isText = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const isCount = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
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
  retry: isCount,
  retries: isCount,
  tags: (value) => texts(value) === undefined,
  captureIndex: isCount,
  annotations: (value) =>
    Array.isArray(value) &&
    value.every(
      (annotation) =>
        isObject(annotation) &&
        isText(annotation['type']) &&
        ['string', 'undefined'].includes(typeof annotation['description']),
    ),
};

function testProblem(value: unknown): string | undefined {
  return isObject(value) &&
    Object.entries(value).every(([name, field]) => TEST_FIELDS[name]?.(field) === true)
    ? undefined
    : `must be an object with only ${Object.keys(TEST_FIELDS).join(', ')}`;
}

const size: Field = (value) =>
  isObject(value) && isPositive(value['width']) && isPositive(value['height'])
    ? undefined
    : 'must be { "width": 1280, "height": 720 }, in pixels';

const DIFF = '"tolerant" or { "detectors": [...] }';

/** What a `.probara.json` may say, and what is wrong with a value. */
const FIELDS: Readonly<Record<string, Field>> = {
  name: text,
  browser: text,
  browserVersion: text,
  viewport: size,
  document: size,
  colorMode: (value) =>
    value === 'light' || value === 'dark' ? undefined : 'must be light or dark',
  threshold: () => `is no field any more: use diff, such as ${DIFF}`,
  url: text,
  baseName: (value) =>
    isText(value) || texts(value) === undefined ? undefined : 'must be a text or a list of texts',
  test: testProblem,
  automationLibrary: object,
  sdk: object,
  description: text,
  tags: texts,
  diff: (value) =>
    isSnapDiff(value)
      ? undefined
      : `must be strict, sensitive, standard, tolerant, relaxed or detectors, such as ${DIFF}`,
  locale: text,
  mediaType: (value) =>
    value === 'screen' || value === 'print' ? undefined : 'must be screen or print',
  repeat: (value) => (isCount(value) ? undefined : 'must be a whole number from 0'),
  story: (value) =>
    isObject(value) && isText(value['id']) ? undefined : 'must be an object with an id',
  kind: (value) =>
    ['image', 'failure', 'aria', 'text'].includes(value as string)
      ? undefined
      : 'must be image, failure, aria or text, or left out',
  parentName: text,
  trace: text,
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

function savedListOf(content: string): SavedSnapList | undefined {
  let list: unknown;
  try {
    list = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!isObject(list) || !isObject(list['build']) || !Array.isArray(list['files']))
    return undefined;
  const files = (list['files'] as unknown[]).filter(
    (file): file is string => typeof file === 'string',
  );
  return { build: list['build'], files };
}

/** The builds runs saved under `root`, with the paths of their files from `root`. */
async function savedListsUnder(root: string, ignore: string[]): Promise<SavedSnapList[]> {
  const paths = await glob(LISTS, { ...GLOB, cwd: root, ignore });
  const lists: SavedSnapList[] = [];
  for (const path of paths.sort()) {
    const list = savedListOf(await readFile(join(root, path), 'utf8'));
    if (list === undefined) continue;
    const folder = posix.dirname(path);
    lists.push({ build: list.build, files: list.files.map((file) => posix.join(folder, file)) });
  }
  return lists;
}

const GLOB = {
  dot: true,
  onlyFiles: true,
  expandDirectories: false,
  followSymbolicLinks: false,
} as const;

interface Found {
  /** From `root` with `/`, sorted. */
  paths: string[];
  lists: SavedSnapList[];
}

/** The files to send, and the builds they were saved for. */
async function filesUnder(
  parsed: ParsedCommandLine,
  { root, shown, allowEmpty }: SnapDirectory,
): Promise<Found> {
  const isDirectory = await stat(root).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!isDirectory) throw new UsageError(`${shown} is not a directory`, HELP);
  const files = patternsOf(parsed, 'files');
  const ignore = patternsOf(parsed, 'ignore') ?? [];
  const lists = await savedListsUnder(root, ignore);
  const listed = lists.flatMap((list) => list.files.map((file) => escapePath(file)));
  const patterns = files ?? [...DEFAULT_FILES, ...listed];
  const found = await glob(patterns, { ...GLOB, cwd: root, ignore });
  const paths = found.filter((path) => !path.endsWith(SIDECAR)).sort();
  if (paths.length === 0 && lists.length === 0 && !allowEmpty) {
    throw new UsageError(
      `${
        files === undefined
          ? `${shown} holds no image and no .aria.yml file${ignore.length === 0 ? '' : ' that --ignore keeps'}`
          : `No file under ${shown} matches ${files.join(', ')}`
      }: pass --allow-empty to send the build all the same`,
      HELP,
    );
  }
  const others = paths.filter((path) => !IMAGE.test(path) && !TEXT.test(path));
  if (others.length > 0) {
    const named = others.slice(0, 5).join(', ');
    throw new UsageError(
      `${shown} holds files Probara Snap does not take: ${named}${others.length > 5 ? ` and ${others.length - 5} more` : ''}`,
      HELP,
    );
  }
  return { paths, lists };
}

/** What the name of a file says of it. */
function whatOf(path: string): Pick<SnapScreenshotInput, 'name' | 'kind' | 'extension'> {
  if (ARIA.test(path)) return { name: path.replace(ARIA, ''), kind: 'aria' };
  if (TEXT.test(path)) return { name: path, kind: 'text', extension: extname(path) };
  return { name: path.replace(IMAGE, '') };
}

const SHARED: ReadonlySet<string> = new Set<keyof SnapScreenshotInput>([
  'baseName',
  'browser',
  'browserVersion',
  'colorMode',
  'repeat',
  'test',
  'viewport',
]);

/** What an ARIA snapshot shares with the image of the same name, which Probara pairs it with. */
function sharedWith(image: SnapScreenshotInput | undefined): Partial<SnapScreenshotInput> {
  if (image === undefined) return {};
  const shared = Object.entries(image).filter(([field]) => SHARED.has(field));
  return { ...Object.fromEntries(shared), name: image.name, parentName: image.name };
}

/** A directory of the command line. */
export interface SnapDirectory {
  root: string;
  /** As it was written. */
  shown: string;
  /** Whether a directory without screenshots is no mistake. */
  allowEmpty: boolean;
}

/** The screenshots of a directory that go to one build. */
export interface SnapGroup {
  screenshots: SnapScreenshotInput[];
  /** What the runs that saved them said of their build; none for files nobody saved. */
  saved: SavedSnapBuild[];
}

/**
 * The screenshots of a directory, by the build name of the run that saved them, or `undefined`: each is named by its path without the extension, which only a text
 * keeps, and described by `described` (the flags), and by its `.probara.json`, which wins.
 */
export async function screenshotsUnder(
  parsed: ParsedCommandLine,
  directory: SnapDirectory,
  described: Partial<SnapScreenshotInput>,
  { logger }: CommandContext,
): Promise<Map<string | undefined, SnapGroup>> {
  const { root, shown } = directory;
  const { paths, lists } = await filesUnder(parsed, directory);
  const baseName = stringOf(parsed.values, 'base-name');
  if (baseName !== undefined && !baseName.includes(NAME) && paths.length > 1) {
    throw new UsageError(
      `--base-name names ${plural(paths.length, 'screenshot')} the same: write {name} where the name of each one goes, such as old/{name}`,
      HELP,
    );
  }
  const problems: string[] = [];
  const screenshots = new Map<string, SnapScreenshotInput>();
  const images = new Map<string, SnapScreenshotInput>();
  const imagesFirst = [...paths].sort((a, b) => Number(ARIA.test(a)) - Number(ARIA.test(b)));
  for (const path of imagesFirst) {
    const { name, ...what } = whatOf(path);
    const file = `${shown.replace(/[\\/]+$/, '')}/${path}${SIDECAR}`;
    const sidecar = await sidecarOf(join(root, `${path}${SIDECAR}`), file);
    problems.push(...(sidecar?.problems ?? []));
    if (sidecar !== undefined && sidecar.unknown.length > 0) {
      logger.warn(
        `${file}: ignored the unknown field${sidecar.unknown.length === 1 ? '' : 's'} ${sidecar.unknown.join(', ')}`,
      );
    }
    const trace = sidecar?.fields.trace;
    const screenshot: SnapScreenshotInput = {
      name,
      ...described,
      ...(baseName === undefined ? {} : { baseName: baseName.replaceAll(NAME, () => name) }),
      ...what,
      ...(what.kind === 'aria' ? sharedWith(images.get(name)) : {}),
      ...sidecar?.fields,
      ...(typeof trace === 'string' ? { trace: resolve(dirname(join(root, path)), trace) } : {}),
      path: join(root, path),
    };
    screenshots.set(path, screenshot);
    if (IMAGE.test(path)) images.set(name, screenshot);
  }
  if (problems.length > 0) throw new UsageError(problems.join('; '), HELP);
  const groups = new Map<string | undefined, SnapGroup>();
  const groupOf = (name: string | undefined) => {
    const group = groups.get(name) ?? { screenshots: [], saved: [] };
    groups.set(name, group);
    return group;
  };
  const nameOf = new Map(
    lists.flatMap(({ build, files }) => files.map((file) => [file, build.buildName] as const)),
  );
  for (const { build } of lists) groupOf(build.buildName).saved.push(build);
  for (const [path, screenshot] of [...screenshots].sort(([one], [other]) =>
    one < other ? -1 : 1,
  ))
    groupOf(nameOf.get(path)).screenshots.push(screenshot);
  if (groups.size === 0) groupOf(undefined);
  return groups;
}
