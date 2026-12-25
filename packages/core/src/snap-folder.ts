/**
 * The folder a run saves its screenshots in when it does not send them: each file with a
 * `.probara.json` that says what the build would say of it, and one list per build. A build system
 * keeps the folder with the output of the tests, and `probara snap upload` sends it.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { SnapScreenshotEntry } from './api.js';
import { createConsoleLogger } from './logger.js';
import { identityOf, prepareSnaps, type PreparedSnaps } from './snap-contract.js';
import type { SnapTool } from './snap-options.js';
import type { SnapScreenshotInput, SnapTestReport } from './snap.js';

/** What `probara snap upload` reads of a build a run saved; the commit and the branch are those of the upload. */
export interface SavedSnapBuild {
  buildName?: string | undefined;
  mode?: 'ci' | 'monitoring' | undefined;
  subset?: boolean | undefined;
  skipped?: boolean | undefined;
  allowEmpty?: boolean | undefined;
  testReport?: SnapTestReport | undefined;
}

/** The list a run saves of its build, in `build*.probara.json`. */
export interface SavedSnapList {
  build: SavedSnapBuild;
  /** The files of the screenshots and the texts, in the folder of the list. */
  files: string[];
}

/** What a file and the list of a build end with. */
export const SNAP_SIDECAR = '.probara.json';
const TRACES = 'traces';
const HASH_LENGTH = 12;
const MAX_SLUG_LENGTH = 80;

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'application/json': 'json',
  'application/yaml': 'yaml',
  'application/xml': 'xml',
  'text/html': 'html',
  'text/markdown': 'md',
  'text/css': 'css',
  'text/javascript': 'js',
};

function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, '');
}

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, HASH_LENGTH);
}

function fileNameOf(entry: SnapScreenshotEntry, type: string): string {
  const extension = entry.kind === 'aria' ? 'aria.yml' : (EXTENSIONS[type] ?? 'txt');
  const slug = slugOf(entry.name);
  return `${slug === '' ? '' : `${slug}-`}${hashOf(identityOf(entry))}.${extension}`;
}

function listNameOf(
  { buildName }: SavedSnapBuild,
  shard: { index: number; total: number } | undefined,
): string {
  const slug = slugOf(buildName ?? '');
  const name = buildName === undefined ? '' : `-${slug === '' ? hashOf(buildName) : slug}`;
  const part =
    shard === undefined || shard.total < 2 ? '' : `-${shard.index + 1}-of-${shard.total}`;
  return `build${name}${part}${SNAP_SIDECAR}`;
}

async function removeEarlier(folder: string, list: string): Promise<void> {
  let files: unknown;
  try {
    ({ files } = JSON.parse(await readFile(join(folder, list), 'utf8')) as { files?: unknown });
  } catch {
    return;
  }
  for (const file of Array.isArray(files) ? (files as unknown[]) : []) {
    if (typeof file !== 'string' || file !== basename(file) || file === '..') continue;
    await rm(join(folder, file), { force: true });
    await rm(join(folder, `${file}${SNAP_SIDECAR}`), { force: true });
  }
}

/** Writes each file with what is said of it. Answers their names, and those of the traces. */
async function writeSnaps(
  folder: string,
  { entries, files }: PreparedSnaps,
): Promise<{ saved: string[]; traces: Set<string> }> {
  const saved: string[] = [];
  const traces = new Set<string>();
  for (const entry of entries) {
    const { sha256, trace, ...said } = entry;
    const content = await files.get(sha256)?.read();
    if (content === undefined) continue;
    const file = fileNameOf(entry, content.type);
    await writeFile(join(folder, file), new Uint8Array(await content.arrayBuffer()));
    const archive =
      trace === undefined ? undefined : `${TRACES}/${trace.slice(0, HASH_LENGTH)}.zip`;
    if (trace !== undefined && archive !== undefined && !traces.has(archive)) {
      traces.add(archive);
      const zip = await files.get(trace)?.read();
      await mkdir(join(folder, TRACES), { recursive: true });
      if (zip !== undefined) {
        await writeFile(join(folder, archive), new Uint8Array(await zip.arrayBuffer()));
      }
    }
    const sidecar = { ...said, ...(archive === undefined ? {} : { trace: archive }) };
    await writeFile(
      join(folder, `${file}${SNAP_SIDECAR}`),
      `${JSON.stringify(sidecar, null, 2)}\n`,
    );
    saved.push(file);
  }
  return { saved, traces };
}

/**
 * Saves the captures of a script in `folder`, each with what is said of it, for `probara snap upload`. No reporter lists
 * them: a capture of the same name, browser, viewport and color mode takes the place of an earlier one.
 *
 * @throws on a file that is no image, and when the folder cannot be written.
 */
export async function saveSnapCaptures(
  folder: string,
  captures: readonly SnapScreenshotInput[],
  sdk: SnapTool,
): Promise<void> {
  const prepared = await prepareSnaps(
    captures,
    sdk,
    createConsoleLogger({ debug: false, stderr: true }),
  );
  await mkdir(folder, { recursive: true });
  await writeSnaps(folder, prepared);
}

/**
 * Saves `snaps` in `folder`, after it took away what an earlier run of the same build listed. Answers
 * how many files it wrote, without what describes them.
 */
export async function saveSnaps(
  folder: string,
  snaps: PreparedSnaps,
  build: SavedSnapBuild,
  shard: { index: number; total: number } | undefined,
): Promise<number> {
  await mkdir(folder, { recursive: true });
  const list = listNameOf(build, shard);
  await removeEarlier(folder, list);
  const { saved, traces } = await writeSnaps(folder, snaps);
  const content: SavedSnapList = { build, files: saved.sort() };
  await writeFile(join(folder, list), `${JSON.stringify(content, null, 2)}\n`);
  return saved.length + traces.size;
}
