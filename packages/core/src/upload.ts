/**
 * The upload of a reporter: who sends the results and from where (`upload` of a report). One
 * process has one key, which every report it sends repeats, so Probara reads them as one execution
 * of the tests. What the CI does not say is read once from git, while the tests run.
 */
import { randomUUID } from 'node:crypto';
import type { ReportUpload } from './api.js';
import type { ResolvedConfig } from './config.js';
import { readGitFacts, type GitFacts, type GitReader } from './git.js';
import { MAX_UPLOAD_CLIENT_LENGTH, MAX_UPLOAD_LABEL_LENGTH } from './limits.js';
import { messageOf } from './runtime.js';
import { sanitizeRunSource, type RunSource } from './source.js';
import { toSingleLine, truncate } from './text.js';
import { VERSION } from './version.js';

/** What an adapter tells about its upload. */
export interface UploadOptions {
  /** The test framework, with its version when known: `playwright 1.61.0`. */
  framework?: string | undefined;
  /** The shard the framework itself runs (`2/5`): wins over the one the CI says. */
  shard?: string | undefined;
  /**
   * The upload of a results file, sent as it is: the results belong to the process that wrote them,
   * not to the one that sends them.
   */
  stored?: StoredUpload | undefined;
}

/** The upload of a report without what only its last chunk knows. */
export type StoredUpload = Omit<ReportUpload, 'finished' | 'originalExitCode' | 'exitCode'>;

/** The source of the runs and the upload of the reports of one process. */
export interface UploadFacts {
  source: RunSource;
  upload: StoredUpload;
}

/** The facts git adds to `source`: only those missing, and the author only of the same commit. */
export function completeFromGit(source: Readonly<RunSource>, facts: GitFacts): RunSource {
  const commit = source.commit ?? facts.commit;
  const missing: RunSource = {
    ...(source.branch === undefined && facts.branch !== undefined ? { branch: facts.branch } : {}),
    ...(source.commit === undefined && facts.commit !== undefined ? { commit: facts.commit } : {}),
    ...(source.commitAuthor === undefined &&
    facts.commitAuthor !== undefined &&
    commit === facts.commit
      ? { commitAuthor: facts.commitAuthor }
      : {}),
    ...(source.repository === undefined && facts.repository !== undefined
      ? { repository: facts.repository }
      : {}),
  };
  if (Object.keys(missing).length === 0) return { ...source };
  // What git says is a bonus: a value Probara would refuse is left out without a word.
  const { provider } = source;
  const sanitized = sanitizeRunSource(
    { ...missing, ...(provider === undefined ? {} : { provider }) },
    () => undefined,
  );
  return { ...sanitized, ...source };
}

function textField<K extends string>(
  name: K,
  value: string | undefined,
  max: number,
): Partial<Record<K, string>> {
  const text = truncate(toSingleLine(value ?? ''), max);
  return text === '' ? {} : ({ [name]: text } as Record<K, string>);
}

/**
 * The facts of the upload of `config`, once git answered. Never rejects: a `git` that fails adds
 * nothing. The time of the call is when the tests started.
 */
export function uploadFactsOf(
  config: ResolvedConfig,
  options: UploadOptions & {
    git?: GitReader | undefined;
    now?: (() => Date) | undefined;
    onError?: (message: string) => void;
  },
): Promise<UploadFacts> {
  const { stored } = options;
  if (stored !== undefined) {
    return Promise.resolve({ source: { ...config.source }, upload: { ...stored } });
  }
  const startedAt = (options.now?.() ?? new Date()).toISOString();
  const key = randomUUID();
  const { ci, variant, pullRequestUrl, jobUrl, shard, machine } = config.upload;
  const own = {
    key,
    ...textField(
      'client',
      config.clientName ?? `@probara/core/${VERSION}`,
      MAX_UPLOAD_CLIENT_LENGTH,
    ),
    ...textField('framework', options.framework, MAX_UPLOAD_LABEL_LENGTH),
    ...(variant === undefined ? {} : { variant }),
    ci,
  };
  if (!config.sendSource) {
    return Promise.resolve({ source: {}, upload: { ...own, startedAt } });
  }
  const reading = Promise.resolve()
    .then(() => (options.git ?? readGitFacts)(config.rootDir))
    .catch((error: unknown): GitFacts => {
      options.onError?.(`Could not read the git checkout: ${messageOf(error)}`);
      return {};
    });
  return reading.then((facts) => {
    const source = completeFromGit(config.source, facts);
    // The upload has no build page: its job page is the closer one.
    const { ciJob, ...shared } = source;
    delete shared.buildUrl;
    return {
      source,
      upload: {
        ...own,
        ...shared,
        ...(pullRequestUrl === undefined ? {} : { pullRequestUrl }),
        ...(ciJob === undefined ? {} : { job: ciJob }),
        ...(jobUrl === undefined ? {} : { jobUrl }),
        ...textField('shard', options.shard ?? shard, MAX_UPLOAD_LABEL_LENGTH),
        ...(machine === undefined ? {} : { machine }),
        startedAt,
      },
    };
  });
}
