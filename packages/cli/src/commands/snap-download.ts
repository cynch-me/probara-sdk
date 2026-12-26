/**
 * `probara snap download`: the images of a compared Snap build as files, all of its screenshots or
 * only what differs from the baseline. It takes any token that reads the project, and never the
 * sign-in of a CI job without one.
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  findSnapBuild,
  findSnapReferenceBuild,
  ProbaraApiError,
  resolveSnapBuildOptions,
  resolveSnapSource,
  snapComparisonsOf,
  SnapBuildNotFound,
  snapNonceOf,
  type ProbaraClient,
  type SnapBuild,
  type SnapDiffItem,
} from '@probara/core';
import { EXIT_OK, EXIT_REPORTING_FAILED, EXIT_USAGE } from '../exit-codes.js';
import { stringOf, UsageError, type ParsedCommandLine } from '../options.js';
import { clientFor } from './client.js';
import type { CommandContext } from './context.js';
import { plural } from './reporting.js';
import { prepare, settle } from './run.js';
import { BUILD_UNKNOWN, buildUlidOf, snapSettingsOf } from './snap.js';
import { isProbaraError } from './vis.js';

const CONCURRENCY = 4;
const TOKEN_REFUSED =
  'The token in PROBARA_API_TOKEN cannot read the images of this project: snap download takes an app token with the test-reporting scope, an upload key of the project, or the personal API token of a person with access to it';

/** An image to write: its path from the directory, and how to read it. */
interface Image {
  path: string;
  read: () => Promise<Uint8Array>;
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'application/json': 'json',
  'application/yaml': 'yml',
  'text/yaml': 'yml',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'text/html': 'html',
  'text/markdown': 'md',
  'text/css': 'css',
  'application/javascript': 'js',
  'text/javascript': 'js',
};

type Taken = NonNullable<SnapDiffItem['compare']>;

function extensionOf({ kind, contentType }: Taken): string {
  return kind === 'aria' ? 'aria.yml' : (EXTENSIONS[contentType] ?? 'txt');
}

/** The name of a screenshot without the extension its file gets: a text is often named with it. */
function stemOf(taken: Taken): string {
  const extension = `.${extensionOf(taken)}`;
  return taken.kind === 'text' && taken.name.endsWith(extension)
    ? taken.name.slice(0, -extension.length)
    : taken.name;
}

/** `name` as a path that stays inside a directory, on every system. */
function pathOf(name: string): string {
  const parts = name
    .split(/[\\/]/)
    // eslint-disable-next-line no-control-regex
    .map((part) => part.replace(/[\u0000-\u001f<>:"|?*]/g, '-').replace(/[. ]+$/, ''))
    .filter((part) => part !== '');
  return parts.length === 0 ? 'screenshot' : parts.join('/');
}

/** Gives every screenshot its own path: the second `cart.png` is `cart (2).png`, whatever the case. */
function uniquePaths(): (screenshot: Taken) => string {
  const taken = new Set<string>();
  return (screenshot) => {
    const path = pathOf(stemOf(screenshot));
    const keyOf = (stem: string) => `${stem}.${extensionOf(screenshot)}`.toLowerCase();
    let unique = path;
    for (let count = 2; taken.has(keyOf(unique)); count += 1) unique = `${path} (${count})`;
    taken.add(keyOf(unique));
    return unique;
  };
}

function imagesOf(
  client: ProbaraClient,
  projectId: string,
  buildUlid: string,
  { items, diffs }: { items: readonly SnapDiffItem[]; diffs: boolean },
): Image[] {
  const pathFor = uniquePaths();
  const imageOf = (path: string, taken: Taken): Image => ({
    path: `${path}.${extensionOf(taken)}`,
    read: () => client.getSnapScreenshotFile(projectId, taken.buildUlid, taken.ulid),
  });
  return items.flatMap((item) => {
    const { base, compare } = item;
    const taken = compare ?? base;
    if (taken === null) return [];
    if (!diffs) return compare === null ? [] : [imageOf(pathFor(taken), compare)];
    if (!['changed', 'added', 'removed'].includes(item.status)) return [];
    const path = pathFor(taken);
    return [
      ...(base === null ? [] : [imageOf(`${path}.base`, base)]),
      ...(compare === null ? [] : [imageOf(path, compare)]),
      ...(item.maskAvailable
        ? [
            {
              path: `${path}.diff.png`,
              read: () => client.getSnapDiffMask(projectId, buildUlid, item.ulid),
            },
          ]
        : []),
    ];
  });
}

async function writeAll(images: readonly Image[], directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const left = [...images];
  const work = async () => {
    for (let image = left.shift(); image !== undefined; image = left.shift()) {
      const file = join(directory, image.path);
      const bytes = await image.read();
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes, { flag: 'wx' });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
}

const REFERENCE_ALONE =
  '--reference takes no --build, --nonce or --commit: --build-name, --branch and --mode pick the reference build';
const REFERENCE_MISSING = '--branch and --mode pick a reference build: pass --reference';
const NO_REFERENCE =
  'Wait until a build there is compared and approved, or check --build-name, --branch and --mode, and the project';

/** The branch and the mode of `--reference`, `undefined` without it, or why the flags do not go together. */
function referenceOf(
  { values }: ParsedCommandLine,
  { env }: CommandContext['io'],
): { branch: string | undefined; mode: 'ci' | 'monitoring' | undefined } | undefined {
  const wrong = (names: readonly string[]) => names.some((name) => values.has(name));
  const usage = (message: string) => new UsageError(message, 'probara snap download');
  if (values.get('reference') !== true) {
    if (wrong(['branch', 'mode'])) throw usage(REFERENCE_MISSING);
    return undefined;
  }
  if (wrong(['build', 'nonce', 'commit'])) throw usage(REFERENCE_ALONE);
  const { mode, problems } = resolveSnapBuildOptions(
    { mode: values.get('mode') },
    { PROBARA_SNAP_MODE: env['PROBARA_SNAP_MODE'] },
    (name) => `--${name}`,
  );
  if (problems.length > 0) throw usage(problems.join('; '));
  return { branch: stringOf(values, 'branch'), mode };
}

async function isEmptyOrNew(directory: string): Promise<boolean> {
  try {
    return (await readdir(directory)).length === 0;
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT';
  }
}

export async function downloadSnapCommand(
  parsed: ParsedCommandLine,
  context: CommandContext,
  clientName: string,
): Promise<number> {
  const { setup, json } = prepare('snap download', parsed, context, clientName);
  const { io, logger, output } = context;
  for (const warning of setup.warnings) logger.debug(warning);
  const settled = settle(setup, context, json, 'nothing was downloaded');
  if (!settled.ready) return settled.exitCode;
  const { config } = settled.setup;
  const reference = referenceOf(parsed, io);
  const { nonce, buildName } = snapSettingsOf(parsed, io.env);
  const buildUlid = buildUlidOf(parsed, context);
  if (buildUlid === null) return EXIT_USAGE;
  const { commit } = await resolveSnapSource({
    commit: stringOf(parsed.values, 'commit'),
    env: io.env,
    cwd: io.cwd,
  });
  if (
    reference === undefined &&
    buildUlid === undefined &&
    snapNonceOf(nonce, io.env) === undefined &&
    commit === undefined
  ) {
    logger.error(BUILD_UNKNOWN);
    return EXIT_USAGE;
  }

  const client = clientFor(config, context, clientName);
  const { projectId } = config;
  try {
    const build =
      reference === undefined
        ? await findSnapBuild(
            client,
            projectId,
            { buildUlid, buildName, nonce, commit, cwd: io.cwd },
            io.env,
          )
        : await findSnapReferenceBuild(client, projectId, { ...reference, buildName }, io.env);
    const shown = stringOf(parsed.values, 'output') ?? `probara-snap-${build.number}`;
    const directory = resolve(io.cwd, shown);
    if (!(await isEmptyOrNew(directory))) {
      throw new UsageError(
        `${shown} is not empty: pass --output an empty directory, or one that does not exist`,
        'probara snap download',
      );
    }
    if (build.jobStatus !== 'complete') {
      logger.error(refusalOf(build));
      return EXIT_REPORTING_FAILED;
    }
    const items = await snapComparisonsOf(client, projectId, build.ulid);
    const diffs = parsed.values.get('diffs') === true;
    const images = imagesOf(client, projectId, build.ulid, { items, diffs });
    await writeAll(images, directory);
    const { base } = build;
    const against = diffs && base ? `, compared with #${base.number} of ${base.branch},` : '';
    logger.info(
      `Downloaded ${plural(images.length, 'file')} of the Snap build #${build.number}${against} to ${shown}`,
    );
    if (json) {
      output.json({
        status: 'downloaded',
        build: { ulid: build.ulid, number: build.number, url: build.url, base },
        directory,
        files: images.map(({ path }) => path),
      });
    }
    return EXIT_OK;
  } catch (error) {
    if (!isProbaraError(error) && !(error instanceof SnapBuildNotFound)) throw error;
    logger.error(`Could not download the Snap build: ${error.message}`);
    if (error instanceof ProbaraApiError && error.status === 403) logger.error(TOKEN_REFUSED);
    if (error instanceof SnapBuildNotFound && reference !== undefined) logger.error(NO_REFERENCE);
    if (json) output.json({ status: 'failed', error: { message: error.message } });
    return EXIT_REPORTING_FAILED;
  }
}

function refusalOf({ number, jobStatus, url }: SnapBuild): string {
  return jobStatus === 'pending' || jobStatus === 'progress'
    ? `The Snap build #${number} is still ${jobStatus}: run probara snap wait first: ${url}`
    : `The Snap build #${number} was not compared (${jobStatus}): ${url}`;
}
