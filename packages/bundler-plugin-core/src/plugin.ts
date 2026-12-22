import { rm } from 'node:fs/promises';
import { resolveConfig } from '@probara/core';
import { glob } from 'tinyglobby';
import { sendWithRetries } from '../../cli/src/http/retry.js';
import { headCommit, originRepository } from '../../cli/src/releases/git.js';
import { builtFileAt, type BuiltFile } from '../../cli/src/sourcemaps/built-file.js';
import { injectBuiltFile, mapsToUpload, uploadMaps } from '../../cli/src/sourcemaps/pipeline.js';
import type { UploadTarget } from '../../cli/src/sourcemaps/upload.js';

export interface ProbaraBundlerPluginOptions {
  apiToken?: string | undefined;
  project?: string | undefined;
  baseUrl?: string | undefined;
  release?:
    | {
        name?: string | undefined;
        inject?: boolean | undefined;
        create?: boolean | undefined;
        finalize?: boolean | undefined;
        setCommits?:
          | { auto: true }
          | { repo: string; commit: string; previousCommit?: string | undefined }
          | undefined;
        deploy?:
          | {
              env: string;
              name?: string | undefined;
              url?: string | undefined;
              started?: number | undefined;
              finished?: number | undefined;
            }
          | undefined;
      }
    | undefined;
  sourcemaps?:
    | {
        disable?: boolean | undefined;
        urlPrefix?: string | undefined;
        filesToDeleteAfterUpload?: string | readonly string[] | undefined;
      }
    | undefined;
  /**
   * A key naming your app's own code: every emitted file registers it, so
   * `thirdPartyErrorFilterIntegration({ filterKeys: [key] })` tells your frames from others'.
   */
  applicationKey?: string | undefined;
  /**
   * Names the React components of the `.jsx` and `.tsx` files in the page's HTML, so breadcrumbs,
   * interactions and replays say `PayButton` rather than a CSS selector.
   */
  reactComponentAnnotation?:
    | {
        enabled?: boolean | undefined;
        /** Components that are not named, neither what they return nor where they are used. */
        ignoredComponents?: readonly string[] | undefined;
      }
    | undefined;
  /** Leaves out of the bundle parts of `@probara/browser` the app does without. */
  bundleSizeOptimizations?:
    | {
        /** What the `debug` option prints. */
        excludeDebugStatements?: boolean | undefined;
        /**
         * The compression worker replays carry: they are sent uncompressed, unless
         * `replayIntegration({ workerUrl })` names one the page hosts.
         */
        excludeReplayWorker?: boolean | undefined;
      }
    | undefined;
  disable?: boolean | undefined;
  debug?: boolean | undefined;
  silent?: boolean | undefined;
  errorHandler?: ((error: Error) => void) | undefined;
}

export interface BuildOutput {
  dir: string;
  files: readonly string[];
  deleteMaps?: boolean;
}

export type BuildHandler = (output: BuildOutput) => Promise<void>;

const DEFAULT_URL_PREFIX = '~/';

const blankToUndefined = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === '' ? undefined : value.trim();

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function loggerOf(name: string, options: ProbaraBundlerPluginOptions) {
  const prefix = (message: string) => `[${name}] ${message}`;
  return {
    info: (message: string) => {
      if (options.silent !== true) console.info(prefix(message));
    },
    warn: (message: string) => {
      if (options.silent !== true) console.warn(prefix(message));
    },
    debug: (message: string) => {
      if (options.debug === true && options.silent !== true) console.debug(prefix(message));
    },
    prefix,
  };
}

type Logger = ReturnType<typeof loggerOf>;

type Connection =
  | { kind: 'ready'; config: ReturnType<typeof resolveConfig> & { ok: true } }
  | { kind: 'skipped'; problems: string[] };

function connectionOf(
  release: string | undefined,
  options: ProbaraBundlerPluginOptions,
  logger: Logger,
  purpose: { action: string; nothing: string; disabled: string },
): Connection {
  const env = process.env;
  const apiToken = blankToUndefined(options.apiToken) ?? blankToUndefined(env.PROBARA_API_TOKEN);
  const project = blankToUndefined(options.project) ?? blankToUndefined(env.PROBARA_PROJECT);
  const resolution = resolveConfig(
    {
      apiToken: apiToken ?? 'unset',
      projectId: project ?? 'UNSET',
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      ...(options.debug === undefined ? {} : { debug: options.debug }),
    },
    env,
  );
  if (!resolution.ok && resolution.disabled && resolution.cause === 'disabled') {
    logger.info(`${resolution.reason}: ${purpose.disabled}`);
    return { kind: 'skipped', problems: [] };
  }
  const missing = (what: string): Connection => {
    logger.warn(`${what} to ${purpose.action}; ${purpose.nothing}`);
    return { kind: 'skipped', problems: [] };
  };
  if (apiToken === undefined) {
    return missing('No API token: set PROBARA_API_TOKEN (or the apiToken option)');
  }
  if (project === undefined)
    return missing('No project: set PROBARA_PROJECT (or the project option)');
  if (release === undefined) {
    return missing('No release: set PROBARA_RELEASE (or the release.name option)');
  }
  if (!resolution.ok) {
    return {
      kind: 'skipped',
      problems: resolution.disabled ? [resolution.reason] : resolution.problems,
    };
  }
  return { kind: 'ready', config: resolution };
}

async function upload(
  files: readonly BuiltFile[],
  release: string | undefined,
  options: ProbaraBundlerPluginOptions,
  name: string,
  logger: Logger,
): Promise<string[]> {
  const connection = connectionOf(release, options, logger, {
    action: 'upload the source maps',
    nothing: 'none was uploaded',
    disabled: 'no source map was uploaded',
  });
  if (connection.kind === 'skipped' || release === undefined) {
    return connection.kind === 'skipped' ? connection.problems : [];
  }
  const { config } = connection.config;
  const target: UploadTarget = {
    baseUrl: config.baseUrl,
    apiToken: config.apiToken,
    projectCode: config.projectId,
    release,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    userAgent: `${name} node/${process.versions.node}`,
    fetch: globalThis.fetch,
    sleep,
    now: () => Date.now(),
    warn: logger.warn,
  };
  const prefix = options.sourcemaps?.urlPrefix ?? DEFAULT_URL_PREFIX;
  const { maps, unreadable } = await mapsToUpload(files, prefix, logger.warn);
  const { uploaded, failed } = await uploadMaps(files, maps, target, {
    uploaded: (map) => {
      logger.debug(`Uploaded ${map.map} as ${map.url} (${map.debugId})`);
    },
    failed: () => undefined,
  });
  if (uploaded.length > 0) {
    logger.info(`Uploaded ${plural(uploaded.length, 'source map')} for release ${release}`);
  }
  return [
    ...unreadable.map(({ error }) => error),
    ...failed.map(({ map, error }) => `Could not upload ${map}: ${error}`),
  ];
}

type ReleaseOptions = NonNullable<ProbaraBundlerPluginOptions['release']>;

interface ReleaseStep {
  action: string;
  method: 'POST' | 'PATCH';
  path: string;
  body: () => Promise<unknown>;
  done: (answer: Record<string, unknown>, status: number) => string;
}

async function setCommitsBody(
  release: string,
  setCommits: NonNullable<ReleaseOptions['setCommits']>,
): Promise<unknown> {
  if ('auto' in setCommits) {
    const cwd = process.cwd();
    const repository = await originRepository(cwd);
    return { release, refs: [{ repository, commit: await headCommit(cwd) }] };
  }
  const { repo, commit, previousCommit } = setCommits;
  return {
    release,
    refs: [
      {
        repository: repo,
        commit,
        ...(previousCommit === undefined ? {} : { previousCommit }),
      },
    ],
  };
}

function releaseStepsOf(release: string, options: ReleaseOptions): ReleaseStep[] {
  const path = `error-monitoring/releases/${encodeURIComponent(release)}`;
  const { setCommits, deploy } = options;
  const resolved = (answer: Record<string, unknown>) =>
    Array.isArray(answer.resolvedIssues) && answer.resolvedIssues.length > 0
      ? `\nResolved ${(answer.resolvedIssues as { displayId: string }[])
          .map(({ displayId }) => displayId)
          .join(', ')}`
      : '';
  return [
    ...(options.create === true
      ? [
          {
            action: `create release ${release}`,
            method: 'POST' as const,
            path: 'error-monitoring/releases',
            body: () => Promise.resolve({ version: release }),
            done: (answer: Record<string, unknown>, status: number) =>
              `${status === 201 ? 'Created' : 'Found the existing'} release ${release}${resolved(answer)}`,
          },
        ]
      : []),
    ...(setCommits === undefined
      ? []
      : [
          {
            action: `set the commits of release ${release}`,
            method: 'POST' as const,
            path: 'error-monitoring/release-commits',
            body: () => setCommitsBody(release, setCommits),
            done: (answer: Record<string, unknown>) =>
              `Recorded ${plural(Array.isArray(answer.items) ? answer.items.length : 0, 'commit')} for release ${release}${resolved(answer)}`,
          },
        ]),
    ...(options.finalize === true
      ? [
          {
            action: `finalize release ${release}`,
            method: 'PATCH' as const,
            path,
            body: () => Promise.resolve({ dateReleased: Date.now() }),
            done: () => `Finalized release ${release}`,
          },
        ]
      : []),
    ...(deploy === undefined
      ? []
      : [
          {
            action: `record the deploy of release ${release}`,
            method: 'POST' as const,
            path: `${path}/deploys`,
            body: () =>
              Promise.resolve({
                environment: deploy.env,
                ...(deploy.name === undefined ? {} : { name: deploy.name }),
                ...(deploy.url === undefined ? {} : { url: deploy.url }),
                ...(deploy.started === undefined ? {} : { dateStarted: deploy.started }),
                ...(deploy.finished === undefined ? {} : { dateFinished: deploy.finished }),
              }),
            done: (answer: Record<string, unknown>) =>
              `Recorded the deploy of release ${release} to ${deploy.env}${resolved(answer)}`,
          },
        ]),
  ];
}

async function runReleaseSteps(
  release: string | undefined,
  options: ProbaraBundlerPluginOptions,
  name: string,
  logger: Logger,
): Promise<string[]> {
  const releaseOptions = options.release ?? {};
  const wanted =
    releaseOptions.create === true ||
    releaseOptions.finalize === true ||
    releaseOptions.setCommits !== undefined ||
    releaseOptions.deploy !== undefined;
  if (!wanted) return [];
  const connection = connectionOf(release, options, logger, {
    action: 'create, set the commits of, finalize or deploy the release',
    nothing: 'nothing was sent',
    disabled: 'no release step was sent',
  });
  if (connection.kind === 'skipped' || release === undefined) {
    return connection.kind === 'skipped' ? connection.problems : [];
  }
  const { config } = connection.config;
  const base = `${config.baseUrl.replace(/\/+$/, '')}/api/v1/projects/${encodeURIComponent(
    config.projectId,
  )}`;
  const problems: string[] = [];
  for (const step of releaseStepsOf(release, releaseOptions)) {
    let body: unknown;
    try {
      body = await step.body();
    } catch (error) {
      problems.push(
        `Could not ${step.action}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    const sent = await sendWithRetries(
      {
        apiToken: config.apiToken,
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        fetch: globalThis.fetch,
        sleep,
        now: () => Date.now(),
        warn: logger.warn,
      },
      `${base}/${step.path}`,
      {
        method: step.method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': `${name} node/${process.versions.node}`,
        },
        body: JSON.stringify(body),
      },
      `Trying to ${step.action}`,
    );
    if (!sent.ok) {
      problems.push(`Could not ${step.action}: ${sent.error}`);
      continue;
    }
    const answer = (await sent.response.json().catch(() => ({}))) as Record<string, unknown> | null;
    for (const line of step.done(answer ?? {}, sent.response.status).split('\n')) logger.info(line);
  }
  return problems;
}

async function deleteAfterUpload(
  files: readonly BuiltFile[],
  output: BuildOutput,
  options: ProbaraBundlerPluginOptions,
  logger: Logger,
): Promise<void> {
  const patterns = options.sourcemaps?.filesToDeleteAfterUpload;
  const matched =
    patterns === undefined
      ? []
      : await glob(typeof patterns === 'string' ? [patterns] : [...patterns], {
          cwd: process.cwd(),
          absolute: true,
          dot: true,
        });
  const paths = [
    ...matched,
    ...(output.deleteMaps === true ? files.map((file) => file.mapPath) : []),
  ];
  for (const path of new Set(paths)) {
    await rm(path, { force: true });
    logger.debug(`Deleted ${path}`);
  }
}

export function createBuildHandler(
  options: ProbaraBundlerPluginOptions,
  { name }: { name: string },
): BuildHandler {
  const logger = loggerOf(name, options);
  let releaseStepsRan = false;
  return async (output) => {
    if (options.disable === true) return;
    const cwd = process.cwd();
    const release =
      blankToUndefined(options.release?.name) ?? blankToUndefined(process.env.PROBARA_RELEASE);
    const files: BuiltFile[] = [];
    for (const path of output.files) {
      const file = await builtFileAt(path, output.dir, cwd);
      if (file !== undefined) files.push(file);
    }
    const problems = await injectAndUpload(files, output, release, options, name, logger);
    if (!releaseStepsRan) {
      releaseStepsRan = true;
      problems.push(...(await runReleaseSteps(release, options, name, logger)));
    }
    if (problems.length === 0) return;
    const error = new Error(problems.map(logger.prefix).join('\n'));
    if (options.errorHandler === undefined) throw error;
    options.errorHandler(error);
  };
}

async function injectAndUpload(
  files: readonly BuiltFile[],
  output: BuildOutput,
  release: string | undefined,
  options: ProbaraBundlerPluginOptions,
  name: string,
  logger: Logger,
): Promise<string[]> {
  if (files.length === 0) {
    logger.debug('No emitted JavaScript file has a source map: nothing to inject or upload');
    return [];
  }
  const problems: string[] = [];
  let injected = 0;
  for (const file of files) {
    const entry = await injectBuiltFile(file, {
      dryRun: false,
      release: options.release?.inject === false ? undefined : release,
      applicationKey: blankToUndefined(options.applicationKey),
    });
    if (entry.outcome === 'failed') problems.push(entry.error ?? '');
    if (entry.outcome === 'injected') injected += 1;
  }
  if (injected > 0) logger.info(`Injected a debug ID into ${plural(injected, 'file')}`);
  if (options.sourcemaps?.disable !== true) {
    problems.push(...(await upload(files, release, options, name, logger)));
    await deleteAfterUpload(files, output, options, logger);
  }
  return problems;
}
