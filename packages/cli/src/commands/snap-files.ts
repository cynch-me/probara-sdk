/**
 * The files `probara snap upload` sends: the images and the ARIA snapshots a directory holds,
 * the texts `--files` names, and what the `.probara.json` next to one says of it. Every problem is found before anything is sent.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, posix, relative, sep } from 'node:path';
import {
  isSnapDiff,
  SNAP_BUILD_FOLDER,
  SNAP_LIST,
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
const LISTS = `**/${SNAP_LIST}`;
const HASH = '[0-9a-f]'.repeat(12);
/** What describes the files of a build a run saved, whether it wrote its list or not. */
const SAVED = ['', `**/*-${HASH}/`, `**/*-${HASH}-*-of-*/`].map(
  (folder) => `${folder}*${HASH}.*${SIDECAR}`,
);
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
  project: isText,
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
        ['string', 'undefined'].includes(typeof annotation['description']) &&
        (annotation['file'] === undefined || isText(annotation['file'])) &&
        (annotation['line'] === undefined || isPositive(annotation['line'])),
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

/** The fields a `.probara.json` may have, and the ones of its `test`. */
export const SIDECAR_FIELDS: readonly string[] = Object.keys(FIELDS);
export const SIDECAR_TEST_FIELDS: readonly string[] = Object.keys(TEST_FIELDS);

/** What is wrong with the fields of a `.probara.json`, and the ones it does not take. */
export function sidecarProblems(described: Record<string, unknown>): {
  problems: string[];
  unknown: string[];
} {
  const names = Object.keys(described).filter((name) => name !== '$schema');
  return {
    problems: names.flatMap((name) => {
      const problem = Object.hasOwn(FIELDS, name) ? FIELDS[name]?.(described[name]) : undefined;
      return problem === undefined ? [] : [`${name} ${problem}`];
    }),
    unknown: names.filter((name) => !Object.hasOwn(FIELDS, name)),
  };
}

interface Sidecar {
  fields: Partial<SnapScreenshotInput>;
  problems: string[];
  unknown: string[];
}

async function sidecarOf(path: string | undefined, shown: string): Promise<Sidecar | undefined> {
  if (path === undefined) return undefined;
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch {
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
  const { problems, unknown } = sidecarProblems(described);
  return {
    fields: Object.fromEntries(
      Object.entries(described).filter(([name]) => Object.hasOwn(FIELDS, name)),
    ),
    problems: problems.map((problem) => `${shown}: ${problem}`),
    unknown,
  };
}

function patternsOf(parsed: ParsedCommandLine, name: string): string[] | undefined {
  const given = parsed.values.get(name);
  return Array.isArray(given) && given.length > 0 ? given : undefined;
}

const optional =
  (check: (value: unknown) => boolean): ((value: unknown) => boolean) =>
  (value) =>
    value === undefined || check(value);
const isFlag = (value: unknown) => typeof value === 'boolean';

/** What a list may say of its build. */
const BUILD_FIELDS: Readonly<Record<keyof SavedSnapBuild, (value: unknown) => boolean>> = {
  buildName: isText,
  mode: (value) => value === 'ci' || value === 'monitoring',
  subset: isFlag,
  skipped: isFlag,
  allowEmpty: isFlag,
  baseBranch: isText,
  referenceBranch: isText,
  referenceCommit: isText,
  testReport: (value) =>
    isObject(value) &&
    ['passed', 'failed', 'timedout', 'interrupted'].includes(value['status'] as string) &&
    optional((start) => typeof start === 'number' && Number.isFinite(start))(value['startedAt']) &&
    optional((duration) => typeof duration === 'number' && duration >= 0)(value['durationMs']),
};

function savedListOf(content: string): SavedSnapList | undefined {
  let list: unknown;
  try {
    list = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!isObject(list)) return undefined;
  const { build, files, tool, run } = list;
  if (!isObject(build) || !Array.isArray(files) || !files.every(isText)) return undefined;
  return Object.entries(BUILD_FIELDS).every(([name, check]) => optional(check)(build[name]))
    ? {
        build,
        files: files as string[],
        ...(typeof tool === 'string' ? { tool } : {}),
        ...(typeof run === 'string' ? { run } : {}),
      }
    : undefined;
}

/** A list, and the folder it is of. */
type SavedBuild = SavedSnapList & { folder: string };

/** The builds runs saved under `root`, with the paths of their files from `root`. */
async function savedListsUnder(
  root: string,
  ignore: string[],
  folder: Folder,
): Promise<SavedBuild[]> {
  const lists: SavedBuild[] = [];
  const paths = await matching([LISTS], root, ignore);
  const listed = new Set(paths.map((path) => posix.dirname(path)));
  for (const path of await matching(SAVED, root, ignore)) {
    const own = posix.dirname(path);
    const name = own === '.' ? basename(root) : posix.basename(own);
    if (listed.has(own) || !SNAP_BUILD_FOLDER.test(name)) continue;
    throw new UsageError(
      `${own === '.' ? folder.shown : folder.shownOf(own)} has no ${SNAP_LIST}: the run that saved it stopped before the end. Run its tests again, or remove it`,
      HELP,
    );
  }
  for (const path of paths.sort()) {
    const real = await folder.realPathOf(path);
    const list = real === undefined ? undefined : savedListOf(await readFile(real, 'utf8'));
    if (list === undefined) {
      throw new UsageError(
        `${folder.shownOf(path)} is not the list of a build a run saved: run the tests again, or remove it`,
        HELP,
      );
    }
    const files: string[] = [];
    for (const file of list.files) files.push(await folder.named(path, file));
    const own = posix.dirname(path);
    lists.push({ ...list, files, folder: own === '.' ? folder.shown : folder.shownOf(own) });
  }
  return lists;
}

const GLOB = {
  dot: true,
  onlyFiles: true,
  expandDirectories: false,
  followSymbolicLinks: false,
} as const;

/** The only way to a file of a directory: its real path, which is never outside of the one of the directory. */
interface Folder {
  /** Answers `undefined` when there is no such file. */
  realPathOf: (path: string) => Promise<string | undefined>;
  /** The path from the directory of what a file at `from` names. */
  named: (from: string, name: string) => Promise<string>;
  shownOf: (path: string) => string;
  /** The directory as it was written. */
  shown: string;
}

function leaves(path: string): boolean {
  return path === '..' || path.startsWith('../') || path.startsWith(`..${sep}`) || isAbsolute(path);
}

async function folderAt({ root, shown }: SnapDirectory): Promise<Folder> {
  const real = await realpath(root);
  const written = shown.replace(/(?<=.)[\\/]+$/, '');
  const shownOf = (path: string) => `${written}/${path}`;
  const outside = (what: string) => new UsageError(`${what} is outside of ${shown}`, HELP);
  const realPathOf = async (path: string) => {
    let found: string;
    try {
      found = await realpath(join(root, path));
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(String((error as { code?: unknown }).code)))
        return undefined;
      throw new UsageError(`${shownOf(path)} could not be read`, HELP);
    }
    if (leaves(relative(real, found))) throw outside(shownOf(path));
    return found;
  };
  const named = async (from: string, name: string) => {
    const path = posix.join(posix.dirname(from), name);
    const foreign = name.includes('\\') || /^[a-z]:/i.test(name) || posix.isAbsolute(name);
    if (foreign || leaves(path)) throw outside(`${name}, which ${shownOf(from)} names,`);
    if ((await realPathOf(path)) === undefined) {
      throw new UsageError(`${shownOf(path)} is missing, and ${shownOf(from)} names it`, HELP);
    }
    return path;
  };
  return { realPathOf, named, shownOf, shown: written };
}

/** The files the patterns match, without what is behind a link, such as the packages of `node_modules`. */
function matching(patterns: string[], root: string, ignore: string[]): Promise<string[]> {
  return glob(patterns, { ...GLOB, cwd: root, ignore });
}

interface Found {
  /** From `root` with `/`, sorted. */
  paths: string[];
  lists: SavedBuild[];
  folder: Folder;
}

/** The files to send, and the builds they were saved for. */
async function filesUnder(parsed: ParsedCommandLine, directory: SnapDirectory): Promise<Found> {
  const { root, shown, allowEmpty } = directory;
  const isDirectory = await stat(root).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!isDirectory) throw new UsageError(`${shown} is not a directory`, HELP);
  const files = patternsOf(parsed, 'files');
  const ignore = patternsOf(parsed, 'ignore') ?? [];
  const folder = await folderAt(directory);
  const lists = await savedListsUnder(root, ignore, folder);
  const listed = lists.flatMap((list) => list.files.map((file) => escapePath(file)));
  const patterns = files ?? [...DEFAULT_FILES, ...listed];
  const found = await matching(patterns, root, ignore);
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
  return { paths, lists, folder };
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
  /** The folders the runs saved them in, each with its run, in words. */
  sources: string[];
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
  const { paths, lists, folder } = await filesUnder(parsed, directory);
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
    const real = await folder.realPathOf(path);
    if (real === undefined) throw new UsageError(`${folder.shownOf(path)} is missing`, HELP);
    const file = folder.shownOf(`${path}${SIDECAR}`);
    const sidecar = await sidecarOf(await folder.realPathOf(`${path}${SIDECAR}`), file);
    problems.push(...(sidecar?.problems ?? []));
    if (sidecar !== undefined && sidecar.unknown.length > 0) {
      logger.warn(
        `${file}: ignored the unknown field${sidecar.unknown.length === 1 ? '' : 's'} ${sidecar.unknown.join(', ')}`,
      );
    }
    const trace = sidecar?.fields.trace;
    const tracePath =
      typeof trace === 'string' && text(trace) === undefined
        ? await folder.realPathOf(await folder.named(`${path}${SIDECAR}`, trace))
        : undefined;
    const screenshot: SnapScreenshotInput = {
      name,
      ...described,
      ...(baseName === undefined ? {} : { baseName: baseName.replaceAll(NAME, () => name) }),
      ...what,
      ...(what.kind === 'aria' ? sharedWith(images.get(name)) : {}),
      ...sidecar?.fields,
      ...(tracePath === undefined ? {} : { trace: tracePath }),
      path: real,
    };
    screenshots.set(path, screenshot);
    if (IMAGE.test(path)) images.set(name, screenshot);
  }
  if (problems.length > 0) throw new UsageError(problems.join('; '), HELP);
  const groups = new Map<string | undefined, SnapGroup>();
  const groupOf = (name: string | undefined) => {
    const group = groups.get(name) ?? { screenshots: [], saved: [], sources: [] };
    groups.set(name, group);
    return group;
  };
  const nameOf = new Map(
    lists.flatMap(({ build, files }) => files.map((file) => [file, build.buildName] as const)),
  );
  for (const { build, files, tool, run, folder: own } of lists) {
    const group = groupOf(build.buildName);
    group.saved.push(build);
    group.sources.push(
      `${own} (${[
        `${plural(files.length, 'file')}${tool === undefined ? '' : ` of ${tool}`}`,
        run === undefined ? 'a run without a nonce' : `the run ${run}`,
      ].join(', ')})`,
    );
  }
  for (const [path, screenshot] of [...screenshots].sort(([one], [other]) =>
    one < other ? -1 : 1,
  ))
    groupOf(nameOf.get(path)).screenshots.push(screenshot);
  if (groups.size === 0) groupOf(undefined);
  return groups;
}
