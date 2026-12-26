/** What the Snap API takes of a capture: the kinds, the file types and the limits, and what the log says of the rest. */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { SnapScreenshotEntry, SnapScreenshotTest } from './api.js';
import { imageTypeOf, isZip } from './file-signature.js';
import type { Logger } from './logger.js';
import { messageOf } from './runtime.js';
import type { SnapScreenshotInput } from './snap.js';
import { isSnapDiff, THRESHOLD_REMOVED, type SnapSize, type SnapTool } from './snap-options.js';
import { snapPageUrl } from './snap-transport.js';

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_REPEAT = 1000;
const MAX_URL_LENGTH = 2048;
const MAX_BROWSER_VERSION_LENGTH = 64;
const MAX_TOOL_NAME_LENGTH = 128;
const MAX_TOOL_VERSION_LENGTH = 64;
const MAX_ANNOTATIONS = 20;
const MAX_ANNOTATION_TYPE_LENGTH = 128;
const MAX_ANNOTATION_DESCRIPTION_LENGTH = 2048;
const MAX_TAGS = 50;
const MAX_TAG_LENGTH = 128;
const MAX_BASE_NAMES = 10;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_LOCALE_LENGTH = 64;
const MAX_VIEWPORT_SIDE = 20_000;
const MAX_DOCUMENT_SIDE = 1_000_000;
const MAX_STORY_ID_LENGTH = 512;
const MAX_STORY_TEXT_LENGTHS = { title: 512, name: 255, componentFile: 1024, mode: 128 } as const;
const MAX_NAMES_SHOWN = 5;
const MAX_NAME_LENGTH = 255;
const MAX_BROWSER_LENGTH = 64;
const MAX_AUTOMATION_KEY_LENGTH = 1024;
const MAX_PROJECT_LENGTH = 255;
const MAX_TEST_FILE_LENGTH = 1024;
const MAX_TITLES = 50;
const MAX_TITLE_LENGTH = 1024;
const MAX_CASES = 20;
const MAX_CASE_ID_LENGTH = 64;
const CUT_MARK_LENGTH = 8;
/** Whether `commit` is a full SHA: SHA-1, or SHA-256 in a repository of that object format. */
export function isFullCommit(commit: string | undefined): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit ?? '');
}

/** What one job sends at most: screenshots, and files. */
export const MAX_SHARD_ITEMS = 5000;

const TEXT_TYPES: Readonly<Record<string, string>> = {
  json: 'application/json',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  markdown: 'text/markdown',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
};

/** A problem found before any request: its message is the whole explanation. */
export class SnapProblem extends Error {}

/** The SHA-256 of `bytes` in lowercase hex: how the Snap API names a file. */
export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The first `max` characters of `text`, never half of one that takes two. */
function cutTo(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}

/** `value` trimmed and cut to `max` characters, or `undefined` when it is no text or blank. */
export function textOf(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = cutTo(value.trim(), max).trim();
  return trimmed === '' ? undefined : trimmed;
}

/** `text` cut to `max` characters, ending in a digest of the whole: two long names stay two, the same in every run. */
function shortened(text: string, max: number): string {
  if (text.length <= max) return text;
  const digest = createHash('sha256').update(text).digest('hex').slice(0, CUT_MARK_LENGTH);
  return `${cutTo(text, max - CUT_MARK_LENGTH - 1)}~${digest}`;
}

export function toolOf(tool: unknown): SnapTool | undefined {
  if (typeof tool !== 'object' || tool === null) return undefined;
  const { name, version } = tool as Record<string, unknown>;
  const kept = {
    name: textOf(name, MAX_TOOL_NAME_LENGTH),
    version: textOf(version, MAX_TOOL_VERSION_LENGTH),
  };
  return kept.name === undefined || kept.version === undefined
    ? undefined
    : { name: kept.name, version: kept.version };
}

function urlOf(url: unknown): string | undefined {
  const page = snapPageUrl(url);
  return page !== undefined && page.length <= MAX_URL_LENGTH ? page : undefined;
}

export function integerOf(value: unknown, least: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= least ? value : undefined;
}

function annotationsOf(annotations: unknown): SnapScreenshotTest['annotations'] {
  if (!Array.isArray(annotations)) return undefined;
  const kept: NonNullable<SnapScreenshotTest['annotations']> = [];
  for (const annotation of annotations as unknown[]) {
    if (kept.length === MAX_ANNOTATIONS) break;
    if (typeof annotation !== 'object' || annotation === null) continue;
    const { type, description, file, line } = annotation as Record<string, unknown>;
    const name = textOf(type, MAX_ANNOTATION_TYPE_LENGTH);
    if (name === undefined) continue;
    const at = integerOf(line, 1);
    kept.push({
      type: name,
      ...(typeof description === 'string'
        ? { description: description.slice(0, MAX_ANNOTATION_DESCRIPTION_LENGTH) }
        : {}),
      ...(typeof file === 'string' && file !== '' && file.length <= MAX_TEST_FILE_LENGTH
        ? { file }
        : {}),
      ...(at === undefined ? {} : { line: at }),
    });
  }
  return kept.length === 0 ? undefined : kept;
}

function tagsOf(tags: unknown): string[] | undefined {
  if (!Array.isArray(tags)) return undefined;
  const kept = new Set<string>();
  for (const tag of tags as unknown[]) {
    if (kept.size === MAX_TAGS) break;
    const name = textOf(tag, MAX_TAG_LENGTH);
    if (name !== undefined) kept.add(name);
  }
  return kept.size === 0 ? undefined : [...kept];
}

/** The names to compare with, in order: one stays a text, as it was given. */
function baseNameOf(given: unknown): SnapScreenshotEntry['baseName'] {
  const cut = (name: unknown) => {
    const text = textOf(name, Number.POSITIVE_INFINITY);
    return text === undefined ? undefined : shortened(text, MAX_NAME_LENGTH);
  };
  if (typeof given === 'string') return cut(given);
  if (!Array.isArray(given)) return undefined;
  const names = (given as unknown[]).map(cut).filter((name) => name !== undefined);
  return names.length === 0 ? undefined : [...new Set(names)].slice(0, MAX_BASE_NAMES);
}

/** What names a test, within the limits. A case ID that is too long is left out: cut, it would name another case. */
function testNamesOf(test: SnapScreenshotTest): SnapScreenshotTest {
  const { automationKey, project, file, titlePath, caseDisplayIds } = test;
  return {
    ...test,
    ...(project === undefined ? {} : { project: shortened(project, MAX_PROJECT_LENGTH) }),
    ...(automationKey === undefined
      ? {}
      : { automationKey: shortened(automationKey, MAX_AUTOMATION_KEY_LENGTH) }),
    ...(file === undefined ? {} : { file: file.slice(0, MAX_TEST_FILE_LENGTH) }),
    ...(titlePath === undefined
      ? {}
      : {
          titlePath: titlePath
            .slice(0, MAX_TITLES)
            .map((title) => title.slice(0, MAX_TITLE_LENGTH)),
        }),
    ...(caseDisplayIds === undefined
      ? {}
      : {
          caseDisplayIds: caseDisplayIds
            .filter((id) => id.length <= MAX_CASE_ID_LENGTH)
            .slice(0, MAX_CASES),
        }),
  };
}

function isCut(given: SnapScreenshotTest, kept: SnapScreenshotTest): boolean {
  const names = ({ automationKey, project, file, titlePath, caseDisplayIds }: SnapScreenshotTest) =>
    JSON.stringify([automationKey, project, file, titlePath, caseDisplayIds]);
  return names(given) !== names(kept);
}

/** The test of a screenshot with only what the Snap API accepts of it. */
function testEntryOf(test: SnapScreenshotTest, name: string, limits: Limits): SnapScreenshotTest {
  const named = testNamesOf(test);
  if (isCut(test, named)) limits.add('cut what is too long in the test', name);
  const { line, column, retries, annotations, tags, ...rest } = named;
  const kept = {
    line: integerOf(line, 1),
    column: integerOf(column, 1),
    retries: integerOf(retries, 0),
    annotations: annotationsOf(annotations),
    tags: tagsOf(tags),
  };
  return {
    ...rest,
    ...(kept.line === undefined ? {} : { line: kept.line }),
    ...(kept.column === undefined ? {} : { column: kept.column }),
    ...(kept.retries === undefined ? {} : { retries: kept.retries }),
    ...(kept.annotations === undefined ? {} : { annotations: kept.annotations }),
    ...(kept.tags === undefined ? {} : { tags: kept.tags }),
  };
}

/** Collects what a limit cuts or leaves out, and says it once per limit with the screenshots it is of. */
class Limits {
  readonly #names = new Map<string, Set<string>>();

  add(what: string, name: string): void {
    const names = this.#names.get(what) ?? new Set();
    this.#names.set(what, names.add(name));
  }

  report(logger: Logger): void {
    for (const [what, names] of this.#names) {
      const shown = [...names].slice(0, MAX_NAMES_SHOWN).map((name) => `"${name}"`);
      const more = names.size - shown.length;
      logger.warn(
        `Probara Snap ${what}: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
      );
    }
  }
}

function sizeWithin(size: SnapSize | undefined, max: number): SnapSize | undefined {
  if (size === undefined) return undefined;
  const { width, height } = size;
  const fits = [width, height].every((side) => Number.isInteger(side) && side > 0 && side <= max);
  return fits ? { width, height } : undefined;
}

function cutTags(tags: unknown): { tags: string[] | undefined; cut: boolean } {
  const given = Array.isArray(tags)
    ? (tags as unknown[]).filter((tag): tag is string => typeof tag === 'string')
    : [];
  return {
    tags: tagsOf(tags),
    cut: new Set(given).size > MAX_TAGS || given.some((tag) => tag.trim().length > MAX_TAG_LENGTH),
  };
}

function diffOf(diff: unknown): SnapScreenshotEntry['diff'] {
  if (!isSnapDiff(diff)) return undefined;
  if (typeof diff === 'string') return diff;
  return {
    detectors: diff.detectors.map(({ colorThreshold, minDiffArea }) => ({
      colorThreshold,
      minDiffArea,
    })),
    ...(diff.antialiasing === undefined ? {} : { antialiasing: diff.antialiasing }),
  };
}

function storyOf(
  { name: screenshot, story }: SnapScreenshotInput,
  limits: Limits,
): SnapScreenshotEntry['story'] {
  if (story === undefined) return undefined;
  const id = textOf(story.id, Number.POSITIVE_INFINITY);
  if (id === undefined) return undefined;
  if (id.length > MAX_STORY_ID_LENGTH) {
    limits.add(
      `left out the story, whose id is longer than ${MAX_STORY_ID_LENGTH} characters`,
      screenshot,
    );
    return undefined;
  }
  const kept: NonNullable<SnapScreenshotEntry['story']> = { id };
  const { tags, cut } = cutTags(story.tags);
  let shortened = cut;
  for (const field of ['title', 'name', 'componentFile', 'mode'] as const) {
    const max = MAX_STORY_TEXT_LENGTHS[field];
    const value = textOf(story[field], max);
    if (value !== undefined) kept[field] = value;
    shortened ||= (story[field]?.trim().length ?? 0) > max;
  }
  if (tags !== undefined) kept.tags = tags;
  if (typeof story.play === 'boolean') kept.play = story.play;
  if (shortened) limits.add('cut the texts and the tags of the story', screenshot);
  return kept;
}

/** The details of a screenshot a user chose, or its page said, within the limits. */
function detailsOf(input: SnapScreenshotInput, limits: Limits): Partial<SnapScreenshotEntry> {
  const { name, mediaType } = input;
  const description = textOf(input.description, MAX_DESCRIPTION_LENGTH);
  if ((input.description?.trim().length ?? 0) > MAX_DESCRIPTION_LENGTH) {
    limits.add(`cut the description to ${MAX_DESCRIPTION_LENGTH} characters`, name);
  }
  const { tags, cut } = cutTags(input.tags);
  if (cut) {
    limits.add(`cut the tags to ${MAX_TAGS}, of ${MAX_TAG_LENGTH} characters each`, name);
  }
  let locale = textOf(input.locale, Number.POSITIVE_INFINITY);
  if (locale !== undefined && locale.length > MAX_LOCALE_LENGTH) {
    limits.add(`left out the locale, longer than ${MAX_LOCALE_LENGTH} characters`, name);
    locale = undefined;
  }
  const document = sizeWithin(input.document, MAX_DOCUMENT_SIDE);
  if (input.document !== undefined && document === undefined) {
    limits.add(`left out the size of the page, over ${MAX_DOCUMENT_SIDE} pixels on a side`, name);
  }
  const diff = diffOf(input.diff);
  if (input.diff !== undefined && diff === undefined) {
    limits.add('left out diff, which is no preset and no list of 1 to 8 valid detectors', name);
  }
  const story = storyOf(input, limits);
  return {
    ...(description === undefined ? {} : { description }),
    ...(tags === undefined ? {} : { tags }),
    ...(locale === undefined ? {} : { locale }),
    ...(document === undefined ? {} : { document }),
    ...(diff === undefined ? {} : { diff }),
    ...(story === undefined ? {} : { story }),
    ...(mediaType === 'screen' || mediaType === 'print' ? { mediaType } : {}),
  };
}

async function sizeOf({ body, path }: SnapScreenshotInput): Promise<number> {
  return body?.byteLength ?? (path === undefined ? 0 : (await stat(path)).size);
}

async function bytesOf({ name, body, path }: SnapScreenshotInput): Promise<Uint8Array> {
  if (body !== undefined) return body;
  if (path === undefined) throw new SnapProblem(`the screenshot "${name}" has no body and no path`);
  try {
    return await readFile(path);
  } catch (error) {
    throw new SnapProblem(`could not read the screenshot "${name}": ${messageOf(error)}`);
  }
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** A file of the build, read when it is uploaded: a run never holds all its files in memory. */
export interface SnapFile {
  read(): Promise<Blob>;
}

export interface PreparedSnaps {
  entries: SnapScreenshotEntry[];
  /** By digest. */
  files: Map<string, SnapFile>;
}

/** The content type of a file of the build, or `undefined` when a limit leaves it out. */
function contentTypeOf(
  { name, kind, extension }: SnapScreenshotInput,
  bytes: Uint8Array,
  limits: Limits,
): string | undefined {
  if (kind === 'aria' || kind === 'text') {
    if (bytes.length === 0) {
      limits.add('left out the text, which is empty', name);
      return undefined;
    }
    if (!isUtf8(bytes)) {
      limits.add('left out the text, which is not UTF-8', name);
      return undefined;
    }
    if (bytes.includes(0)) {
      limits.add('left out the text, which holds a NUL byte', name);
      return undefined;
    }
    const type = TEXT_TYPES[(extension ?? '').replace(/^\./, '').toLowerCase()];
    return kind === 'aria' ? 'application/yaml' : (type ?? 'text/plain');
  }
  const type = imageTypeOf(bytes);
  if (type === undefined) {
    throw new SnapProblem(
      `the screenshot "${name}" is not an image Probara takes: PNG, JPEG, WebP, AVIF or GIF`,
    );
  }
  return type;
}

const NO_TRACE = 'left out the trace, which is not a ZIP file of at most 50 MiB';

/** The digest of a trace Probara takes, or why it is left out. */
async function traceOf(path: string): Promise<{ sha256: string } | { problem: string }> {
  try {
    if ((await stat(path)).size > MAX_FILE_BYTES) return { problem: NO_TRACE };
    const bytes = await readFile(path);
    return isZip(bytes) ? { sha256: sha256Of(bytes) } : { problem: NO_TRACE };
  } catch {
    return { problem: 'left out the trace, whose file could not be read' };
  }
}

function changed(name: string): SnapProblem {
  return new SnapProblem(`the file of the screenshot "${name}" changed while it was sent`);
}

class Preparation {
  readonly entries: SnapScreenshotEntry[] = [];
  readonly files = new Map<string, SnapFile>();
  readonly limits = new Limits();
  readonly #traces = new Map<string, ReturnType<typeof traceOf>>();
  readonly #uploader: SnapTool;

  constructor(uploader: SnapTool) {
    this.#uploader = uploader;
  }

  async add(input: SnapScreenshotInput): Promise<void> {
    const { browser, colorMode, kind, parentName, repeat, test } = input;
    const name = shortened(input.name, MAX_NAME_LENGTH);
    if ((input as { threshold?: unknown }).threshold !== undefined) {
      throw new SnapProblem(`the screenshot "${name}": ${THRESHOLD_REMOVED}`);
    }
    if (repeat !== undefined && integerOf(repeat, 0) === undefined) {
      throw new SnapProblem(`the repeat of the screenshot "${name}" must be a whole number from 0`);
    }
    if (repeat !== undefined && repeat > MAX_REPEAT) {
      this.limits.add(`left out the screenshot, a repeat after the ${MAX_REPEAT}th`, name);
      return;
    }
    const file = await this.#fileOf({ ...input, name });
    if (file === undefined) return;
    if (name !== input.name) this.limits.add(`cut the name to ${MAX_NAME_LENGTH} characters`, name);
    if (browser !== undefined && browser.length > MAX_BROWSER_LENGTH) {
      this.limits.add(`cut the browser to ${MAX_BROWSER_LENGTH} characters`, name);
    }
    const viewport = sizeWithin(input.viewport, MAX_VIEWPORT_SIDE);
    if (input.viewport !== undefined && viewport === undefined) {
      this.limits.add(`left out the viewport, over ${MAX_VIEWPORT_SIDE} pixels on a side`, name);
    }
    const browserVersion = textOf(input.browserVersion, MAX_BROWSER_VERSION_LENGTH);
    const url = urlOf(input.url);
    const automationLibrary = toolOf(input.automationLibrary);
    const baseName = baseNameOf(input.baseName);
    const details = detailsOf({ ...input, name }, this.limits);
    const trace = await this.#traceOf({ ...input, name });
    this.entries.push({
      name,
      ...(kind === undefined ? {} : { kind }),
      ...(parentName === undefined || kind !== 'aria'
        ? {}
        : { parentName: shortened(parentName, MAX_NAME_LENGTH) }),
      ...(repeat === undefined ? {} : { repeat }),
      ...(baseName === undefined ? {} : { baseName }),
      sha256: file,
      ...(trace === undefined ? {} : { trace }),
      ...(browser === undefined ? {} : { browser: shortened(browser, MAX_BROWSER_LENGTH) }),
      ...(viewport === undefined ? {} : { viewport }),
      ...(colorMode === undefined ? {} : { colorMode }),
      ...details,
      ...(test === undefined ? {} : { test: testEntryOf(test, name, this.limits) }),
      ...(browserVersion === undefined ? {} : { browserVersion }),
      ...(url === undefined ? {} : { url }),
      sdk: toolOf(input.sdk) ?? this.#uploader,
      ...(automationLibrary === undefined ? {} : { automationLibrary }),
    });
  }

  async #fileOf(input: SnapScreenshotInput): Promise<string | undefined> {
    const { name, kind, path } = input;
    const size = await sizeOf(input).catch(() => 0);
    if (size > MAX_FILE_BYTES) {
      this.limits.add('left out the file, larger than 50 MiB', name);
      return undefined;
    }
    let bytes: Uint8Array;
    try {
      bytes = await bytesOf(input);
    } catch (error) {
      if (kind !== 'failure') throw error;
      this.limits.add('left out the screenshot of a failure, whose file could not be read', name);
      return undefined;
    }
    const type = contentTypeOf(input, bytes, this.limits);
    if (type === undefined) return undefined;
    const sha256 = sha256Of(bytes);
    if (!this.files.has(sha256)) {
      this.files.set(sha256, {
        read: async () => {
          const content = await bytesOf(input);
          if (path !== undefined && sha256Of(content) !== sha256) throw changed(name);
          return new Blob([new Uint8Array(content)], { type });
        },
      });
    }
    return sha256;
  }

  async #traceOf({ name, trace }: SnapScreenshotInput): Promise<string | undefined> {
    if (trace === undefined) return undefined;
    const known = this.#traces.get(trace) ?? traceOf(trace);
    this.#traces.set(trace, known);
    const found = await known;
    if ('problem' in found) {
      this.limits.add(found.problem, name);
      return undefined;
    }
    const { sha256 } = found;
    this.files.set(sha256, {
      read: async () => {
        const content = await readFile(trace);
        if (sha256Of(content) !== sha256) throw changed(name);
        return new Blob([new Uint8Array(content)], { type: 'application/zip' });
      },
    });
    return sha256;
  }
}

/**
 * What makes a screenshot one of its build: the test that took it (its automation key and its project), its name,
 * browser, viewport, color mode, kind and repeat, and for a failure the retry it is of.
 */
export function identityOf({
  name,
  browser,
  viewport,
  colorMode,
  kind = 'image',
  repeat = 0,
  test,
}: Pick<
  SnapScreenshotInput,
  'name' | 'browser' | 'viewport' | 'colorMode' | 'kind' | 'repeat' | 'test'
>): string {
  return JSON.stringify([
    test?.automationKey,
    test?.project,
    name,
    browser,
    viewport?.width,
    viewport?.height,
    colorMode,
    kind,
    repeat,
    kind === 'failure' ? test?.retry : undefined,
  ]);
}

function checkIdentities(entries: readonly SnapScreenshotEntry[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const identity = identityOf(entry);
    if (seen.has(identity)) {
      throw new SnapProblem(
        `two screenshots of one test are named "${entry.name}" (same browser, viewport and color mode): a test holds one of each`,
      );
    }
    seen.add(identity);
  }
}

/** Leaves out the last ARIA snapshots past the limit of a job, the ones taken with an image first. */
function withoutExtraAria(
  entries: readonly SnapScreenshotEntry[],
  limits: Limits,
): SnapScreenshotEntry[] {
  const extra = Math.max(0, entries.length - MAX_SHARD_ITEMS);
  const aria = entries.filter(({ kind }) => kind === 'aria').reverse();
  const dropped = new Set(
    [
      ...aria.filter(({ parentName }) => parentName !== undefined),
      ...aria.filter(({ parentName }) => parentName === undefined),
    ].slice(0, extra),
  );
  return entries.filter((entry) => {
    if (!dropped.has(entry)) return true;
    limits.add(
      `left out the ARIA snapshot, past the ${MAX_SHARD_ITEMS} screenshots of a job`,
      entry.name,
    );
    return false;
  });
}

/** Leaves out the last traces past the limit of files of a job. */
function withoutExtraTraces(
  entries: readonly SnapScreenshotEntry[],
  limits: Limits,
): SnapScreenshotEntry[] {
  const shots = new Set(entries.map(({ sha256 }) => sha256));
  const traces = new Set(
    entries.flatMap(({ trace }) => (trace === undefined || shots.has(trace) ? [] : [trace])),
  );
  const kept = new Set([...traces].slice(0, Math.max(0, MAX_SHARD_ITEMS - shots.size)));
  return entries.map((entry) => {
    const { trace, ...rest } = entry;
    if (trace === undefined || kept.has(trace) || shots.has(trace)) return entry;
    limits.add(`left out the trace, past the ${MAX_SHARD_ITEMS} files of a job`, entry.name);
    return rest;
  });
}

/**
 * The screenshots as the Snap API takes them, and their files. What goes past a limit is cut or left out with one
 * warning per limit; a file that is no image, or two screenshots with one identity, is a {@link SnapProblem}.
 */
export async function prepareSnaps(
  screenshots: readonly SnapScreenshotInput[],
  uploader: SnapTool,
  logger: Logger,
): Promise<PreparedSnaps> {
  const preparation = new Preparation(uploader);
  for (const input of screenshots) await preparation.add(input);
  const { limits, files } = preparation;
  const entries = withoutExtraTraces(withoutExtraAria(preparation.entries, limits), limits);
  limits.report(logger);
  checkIdentities(entries);
  const named = new Set(
    entries.flatMap(({ sha256, trace }) => (trace === undefined ? [sha256] : [sha256, trace])),
  );
  return { entries, files: new Map([...files].filter(([sha256]) => named.has(sha256))) };
}
