/**
 * The folder a run saves its screenshots in when it does not send them: each file with a
 * `.probara.json` that says what the build would say of it. Each build, and each shard of it, has a folder of its own
 * there with a list. A build system keeps the folder with the output of the tests, and `probara snap upload` sends it.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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
  baseBranch?: string | undefined;
  referenceBranch?: string | undefined;
  referenceCommit?: string | undefined;
  testReport?: SnapTestReport | undefined;
}

/** The list a run saves of its build, in `build.probara.json`. */
export interface SavedSnapList {
  build: SavedSnapBuild;
  /** The package that saved it. */
  tool?: string;
  /** A digest of the nonce the jobs of the run share, where there is one. */
  run?: string;
  /** The files of the screenshots and the texts, in the folder of the list. */
  files: string[];
}

/** What a file and the list of a build end with. */
export const SNAP_SIDECAR = '.probara.json';
/** The name of the list. */
export const SNAP_LIST = `build${SNAP_SIDECAR}`;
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

/** The run that saves, as its builds and its shards share it. */
export interface SavingRun {
  tool: SnapTool;
  /** The nonce the jobs of the run share, when one was set or the CI gives one. */
  nonce?: string | undefined;
  shard?: { index: number; total: number } | undefined;
  /** The names of all the builds the run saves; the one being saved alone when unset. */
  buildNames?: readonly (string | undefined)[] | undefined;
}

const OWN_FOLDER = /-[0-9a-f]{12}(?:-\d+-of-(\d+))?$/;

function folderNameOf(name: string | undefined, tool: string): string {
  const slug = slugOf(name ?? 'default');
  return `${slug === '' ? 'build' : slug}-${hashOf(JSON.stringify([tool, name ?? null]))}`;
}

/**
 * Takes away what an earlier run of the same tool saved. The builds and the shards of this run stay: the ones that
 * share its nonce, and without one the shards of the same total of the builds it names.
 */
async function removeEarlier(
  folder: string,
  {
    tool,
    run,
    shard,
    own,
  }: { tool: string; run: string | undefined; shard: string; own: string[] },
): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const [part, total] = OWN_FOLDER.exec(entry.name) ?? [];
    if (!entry.isDirectory() || part === undefined) continue;
    const path = join(folder, entry.name);
    let list: Partial<SavedSnapList>;
    try {
      list = JSON.parse(await readFile(join(path, SNAP_LIST), 'utf8')) as Partial<SavedSnapList>;
    } catch {
      continue;
    }
    if (list.tool !== tool) continue;
    const named = own.some((name) => entry.name === name || entry.name.startsWith(`${name}-`));
    const sameTotal = (total === undefined ? '' : total) === shard;
    const stays = list.run === run && (named ? sameTotal : run !== undefined);
    if (!stays) await rm(path, { recursive: true, force: true });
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
 * Saves `snaps` in a folder of their own in `folder`, after it took away what an earlier run saved there. Answers
 * how many files it wrote, without what describes them.
 */
export async function saveSnaps(
  folder: string,
  snaps: PreparedSnaps,
  build: SavedSnapBuild,
  { tool: { name: tool }, nonce, shard, buildNames }: SavingRun,
): Promise<number> {
  await mkdir(folder, { recursive: true });
  const run = nonce === undefined ? undefined : hashOf(nonce);
  const total = shard === undefined || shard.total < 2 ? '' : `${shard.total}`;
  const own = [build.buildName, ...(buildNames ?? [])].map((name) => folderNameOf(name, tool));
  await removeEarlier(folder, { tool, run, shard: total, own });
  const part = shard === undefined || total === '' ? '' : `-${shard.index + 1}-of-${total}`;
  const path = join(folder, `${own[0]}${part}`);
  await rm(path, { recursive: true, force: true });
  await mkdir(path);
  const { saved, traces } = await writeSnaps(path, snaps);
  const content: SavedSnapList = {
    build,
    files: saved.sort(),
    tool,
    ...(run === undefined ? {} : { run }),
  };
  await writeFile(join(path, SNAP_LIST), `${JSON.stringify(content, null, 2)}\n`);
  return saved.length + traces.size;
}
