/**
 * The Swift file that declares a test. Neither `swift test --xunit-output` nor an Xcode result
 * bundle always says it: the test only comes with its target, its suite and its function, which are
 * looked up in the sources of the checkout.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { TestResultInput } from '@probara/core';

/** Folders that hold no source of the tests: what a build writes, and dependencies. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  'build',
  'DerivedData',
  'SourcePackages',
  'Pods',
  'Carthage',
  'node_modules',
  'vendor',
]);
export const MAX_SWIFT_FILES = 5000;
/** How many folders are opened to find them. */
const MAX_FOLDERS = 20_000;
/** A longer file is generated code. */
const MAX_FILE_BYTES = 1024 * 1024;
const READS_AT_ONCE = 16;

/** What a file declares that a test may be named by. */
interface SwiftFile {
  path: string;
  /** Its folders, from the root of the search: a target usually has one of its own name. */
  folders: ReadonlySet<string>;
  /** The types it declares or extends, and the names `@Suite("...")` gives. */
  suites: ReadonlySet<string>;
  /** The types it declares, extensions apart. */
  types: ReadonlySet<string>;
  /** Its functions, and the names `@Test("...")` gives. */
  tests: ReadonlySet<string>;
}

async function swiftFilesUnder(root: string): Promise<{ files: string[]; cut: boolean }> {
  const files: string[] = [];
  const folders = [root];
  for (let index = 0; index < folders.length; index += 1) {
    if (index >= MAX_FOLDERS) return { files, cut: true };
    const folder = folders[index] ?? root;
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((left, right) => (left.name < right.name ? -1 : 1))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !SKIPPED_FOLDERS.has(entry.name)) folders.push(path);
      } else if (entry.isFile() && entry.name.endsWith('.swift')) {
        if (files.length >= MAX_SWIFT_FILES) return { files, cut: true };
        files.push(path);
      }
    }
  }
  return { files, cut: false };
}

function namesIn(source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)].map((match) => match[1] ?? '');
}

/** `Shop.CartTests` as `CartTests`. */
function lastPart(name: string): string {
  return name.split('.').at(-1) ?? name;
}

async function readSwiftFile(path: string, root: string): Promise<SwiftFile | undefined> {
  let text: string;
  try {
    if ((await stat(path)).size > MAX_FILE_BYTES) return undefined;
    text = await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
  // A declaration in a comment is none; a `//` inside a string (a URL) does not start one.
  const source = text.replace(
    /("(?:\\.|[^"\\\n])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_whole, literal?: string) => literal ?? ' ',
  );
  const types = namesIn(source, /\b(?:class|struct|actor|enum)\s+([\p{L}_][\p{L}\p{N}_]*)/gu);
  const extended = namesIn(source, /\bextension\s+([\p{L}_][\p{L}\p{N}_.]*)/gu).map(lastPart);
  return {
    path,
    folders: new Set(relative(root, path).split(sep).slice(0, -1)),
    types: new Set(types),
    suites: new Set([
      ...types,
      ...extended,
      ...namesIn(source, /@Suite\s*\(\s*"((?:\\.|[^"\\\n])*)"/g),
    ]),
    tests: new Set([
      ...namesIn(source, /\bfunc\s+`?([^\s`(<]+)/g),
      ...namesIn(source, /\bfunc\s+`([^`\n]+)`/g),
      ...namesIn(source, /@Test\s*\(\s*"((?:\\.|[^"\\\n])*)"/g),
    ]),
  };
}

/** The one file of `candidates`, those of the folder of the target first; none when in doubt. */
function only(candidates: readonly SwiftFile[], target: string): SwiftFile | undefined {
  if (candidates.length < 2) return candidates[0];
  const own = candidates.filter(({ folders }) => folders.has(target));
  return own.length === 1 ? own[0] : undefined;
}

/** The file that declares the test: with its suite, else the one that declares the suite. */
function declaringFile(
  { identity: { titlePath } }: TestResultInput,
  files: readonly SwiftFile[],
): SwiftFile | undefined {
  const name = titlePath.at(-1) ?? '';
  // `pays(amount:)` is the function `pays`; a name of `@Test` is kept whole.
  const test = /^`?([^`(]+)`?\([^)]*\)$/.exec(name)?.[1] ?? name;
  const [target = '', ...suites] = (titlePath.at(-2) ?? '').split('.');
  const suite = suites.at(-1);
  const withTest = files.filter(({ tests }) => tests.has(test));
  if (suite === undefined) return only(withTest, target);
  return (
    only(
      withTest.filter((file) => file.suites.has(suite)),
      target,
    ) ??
    // A test its suite inherits, or a suite split over files: where the suite is.
    only(
      files.filter(({ types }) => types.has(suite)),
      target,
    )
  );
}

/**
 * Gives each result without a file the Swift file under `root` that declares its test, sent as
 * `file` and never part of its key. Returns what to say of it. A test two files may declare is left
 * alone: a wrong owner is worse than none.
 */
export async function locateSwiftTests(
  results: readonly TestResultInput[],
  root: string,
): Promise<string[]> {
  const unlocated = results.filter(
    ({ file, identity }) => file === undefined && identity.file === undefined,
  );
  if (unlocated.length === 0) return [];
  const { files: paths, cut } = await swiftFilesUnder(root);
  if (paths.length === 0) return [];
  const files: SwiftFile[] = [];
  for (let index = 0; index < paths.length; index += READS_AT_ONCE) {
    const batch = paths.slice(index, index + READS_AT_ONCE);
    const read = await Promise.all(batch.map((path) => readSwiftFile(path, root)));
    files.push(...read.filter((file) => file !== undefined));
  }
  let missing = 0;
  for (const result of unlocated) {
    const file = declaringFile(result, files);
    if (file === undefined) missing += 1;
    else result.file = file.path;
  }
  return [
    ...(cut
      ? [`Only the first ${files.length} Swift files under ${root} were read to find the tests`]
      : []),
    ...(missing === 0
      ? []
      : [
          `${missing} of ${unlocated.length} Swift results are sent without a file: no single file under ${root} declares their test`,
        ]),
  ];
}
