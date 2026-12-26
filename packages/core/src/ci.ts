/** Detection of the CI provider a run is reported from, and of its build details. */

/** What the CI environment tells about the build a run belongs to. */
export interface CiInfo {
  /** The detected CI provider, such as `github-actions`. */
  provider?: string;
  branch?: string;
  commit?: string;
  buildUrl?: string;
  /** A readable build name such as `CI #42`, the default run name. */
  buildName?: string;
  /** GitHub Actions only: the repository, `owner/name`. */
  repository?: string;
  /** GitHub Actions only: who triggered the workflow run (`GITHUB_ACTOR`). */
  commitAuthor?: string;
  /** GitHub Actions only: the pull request of a `refs/pull/<n>/merge` build. */
  pullRequestNumber?: number;
  /** GitHub Actions only: the workflow name. */
  workflow?: string;
  /** GitHub Actions only: the workflow run id, the same in every job of the run. */
  ciRunId?: string;
  /** GitHub Actions only: the attempt of the workflow run (1, then 2 for a re-run...). */
  ciRunAttempt?: number;
  /** GitHub Actions only: the job id. */
  ciJob?: string;
}

export type Env = Readonly<Record<string, string | undefined>>;
export type Read = (name: string) => string | undefined;
/** Reads a file as UTF-8 text; throws when it cannot. */
export type ReadTextFile = (path: string) => string;
/** The fields a provider reads, `undefined` when its variables are missing. */
type Detected = { [field in keyof CiInfo]?: CiInfo[field] | undefined };

export interface CiProvider {
  name: string;
  detect(read: Read): boolean;
  info(read: Read): Omit<Detected, 'provider'>;
}

/** The payload of the GitHub event, `undefined` when it cannot be read. */
export function payloadOf(path: string | undefined, readFile: ReadTextFile): unknown {
  try {
    return path === undefined ? undefined : (JSON.parse(readFile(path)) as unknown);
  } catch {
    return undefined;
  }
}

/** `value` as a positive integer of digits only, else `undefined`. */
export function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** The pull request number of a `refs/pull/<n>/merge` ref, else `undefined`. */
function pullRequestOf(ref: string | undefined): number | undefined {
  return positiveInteger(/^refs\/pull\/(\d+)\/merge$/.exec(ref ?? '')?.[1]);
}

/** `template` filled with `values`, or `undefined` when any value is missing. */
export function compose(
  values: readonly (string | undefined)[],
  template: (...values: string[]) => string,
): string | undefined {
  if (values.some((value) => value === undefined)) return undefined;
  return template(...(values as string[]));
}

export function stripPrefix(value: string | undefined, prefix: string): string | undefined {
  return value?.startsWith(prefix) === true ? value.slice(prefix.length) : value;
}

/** `branch`, or `undefined` when it is the name of the tag being built. */
export function unlessTag(branch: string | undefined, tag: string | undefined): string | undefined {
  return tag !== undefined && branch === tag ? undefined : branch;
}

/** An Azure source ref as a branch: `refs/heads/` stripped, a tag (`refs/tags/`) left out. */
function azureBranch(ref: string | undefined): string | undefined {
  return ref?.startsWith('refs/tags/') === true ? undefined : stripPrefix(ref, 'refs/heads/');
}

export function buildNameOf(read: Read, project: string, number: string): string | undefined {
  return compose([read(project), read(number)], (name, id) => `${name} #${id}`);
}

export const CI_PROVIDERS: readonly CiProvider[] = [
  {
    name: 'github-actions',
    detect: (read) => read('GITHUB_ACTIONS') === 'true',
    info: (read) => ({
      // On a tag build GITHUB_REF_NAME is the tag, not a branch.
      branch:
        read('GITHUB_HEAD_REF') ??
        (read('GITHUB_REF_TYPE') === 'tag' ? undefined : read('GITHUB_REF_NAME')),
      commit: read('GITHUB_SHA'),
      buildUrl: compose(
        [read('GITHUB_SERVER_URL'), read('GITHUB_REPOSITORY'), read('GITHUB_RUN_ID')],
        (server, repository, runId) => `${server}/${repository}/actions/runs/${runId}`,
      ),
      buildName: buildNameOf(read, 'GITHUB_WORKFLOW', 'GITHUB_RUN_NUMBER'),
      repository: read('GITHUB_REPOSITORY'),
      commitAuthor: read('GITHUB_ACTOR'),
      pullRequestNumber: pullRequestOf(read('GITHUB_REF')),
      workflow: read('GITHUB_WORKFLOW'),
      ciRunId: read('GITHUB_RUN_ID'),
      ciRunAttempt: positiveInteger(read('GITHUB_RUN_ATTEMPT')),
      ciJob: read('GITHUB_JOB'),
    }),
  },
  {
    name: 'gitlab',
    detect: (read) => read('GITLAB_CI') === 'true',
    info: (read) => ({
      // On a tag pipeline CI_COMMIT_REF_NAME is the tag, not a branch.
      branch:
        read('CI_MERGE_REQUEST_SOURCE_BRANCH_NAME') ??
        (read('CI_COMMIT_TAG') === undefined ? read('CI_COMMIT_REF_NAME') : undefined),
      commit: read('CI_COMMIT_SHA'),
      buildUrl: read('CI_PIPELINE_URL'),
      buildName: buildNameOf(read, 'CI_PROJECT_NAME', 'CI_PIPELINE_IID'),
    }),
  },
  {
    name: 'circleci',
    detect: (read) => read('CIRCLECI') === 'true',
    info: (read) => ({
      branch: read('CIRCLE_BRANCH'),
      commit: read('CIRCLE_SHA1'),
      buildUrl: read('CIRCLE_BUILD_URL'),
      buildName: buildNameOf(read, 'CIRCLE_PROJECT_REPONAME', 'CIRCLE_BUILD_NUM'),
    }),
  },
  {
    name: 'azure-pipelines',
    detect: (read) => read('TF_BUILD')?.toLowerCase() === 'true',
    info: (read) => ({
      branch: azureBranch(read('SYSTEM_PULLREQUEST_SOURCEBRANCH') ?? read('BUILD_SOURCEBRANCH')),
      commit: read('BUILD_SOURCEVERSION'),
      buildUrl: compose(
        [read('SYSTEM_COLLECTIONURI'), read('SYSTEM_TEAMPROJECT'), read('BUILD_BUILDID')],
        (collection, project, buildId) =>
          `${collection.replace(/\/*$/, '/')}${encodeURIComponent(project)}/_build/results?buildId=${encodeURIComponent(buildId)}`,
      ),
      buildName: buildNameOf(read, 'BUILD_DEFINITIONNAME', 'BUILD_BUILDNUMBER'),
    }),
  },
  {
    name: 'jenkins',
    detect: (read) => read('JENKINS_URL') !== undefined,
    info: (read) => ({
      // A multibranch tag build sets BRANCH_NAME to the tag.
      branch: unlessTag(
        read('BRANCH_NAME') ?? stripPrefix(read('GIT_BRANCH'), 'origin/'),
        read('TAG_NAME'),
      ),
      commit: read('GIT_COMMIT'),
      buildUrl: read('BUILD_URL'),
      buildName: buildNameOf(read, 'JOB_NAME', 'BUILD_NUMBER'),
    }),
  },
  {
    name: 'bitbucket',
    detect: (read) => read('BITBUCKET_BUILD_NUMBER') !== undefined,
    info: (read) => ({
      branch: read('BITBUCKET_BRANCH'),
      commit: read('BITBUCKET_COMMIT'),
      buildUrl: compose(
        [read('BITBUCKET_REPO_FULL_NAME'), read('BITBUCKET_BUILD_NUMBER')],
        (repository, number) => `https://bitbucket.org/${repository}/pipelines/results/${number}`,
      ),
      buildName: buildNameOf(read, 'BITBUCKET_REPO_SLUG', 'BITBUCKET_BUILD_NUMBER'),
    }),
  },
  {
    name: 'buildkite',
    detect: (read) => read('BUILDKITE') === 'true',
    info: (read) => ({
      // A tag build sets BUILDKITE_BRANCH to the tag.
      branch: unlessTag(read('BUILDKITE_BRANCH'), read('BUILDKITE_TAG')),
      commit: read('BUILDKITE_COMMIT'),
      buildUrl: read('BUILDKITE_BUILD_URL'),
      buildName: buildNameOf(read, 'BUILDKITE_PIPELINE_SLUG', 'BUILDKITE_BUILD_NUMBER'),
    }),
  },
];

/** A reader of `env` that trims values and treats blank ones as unset. */
export function envReader(env: Env): Read {
  return (name) => {
    const value = env[name]?.trim();
    return value === undefined || value === '' ? undefined : value;
  };
}

/**
 * Detects the CI provider from its marker variable (first match wins) and reads the branch,
 * commit, build URL and build name it exposes; on GitHub Actions also the repository, actor, pull
 * request, workflow, run id, run attempt and job. `PROBARA_BRANCH`, `PROBARA_COMMIT` and
 * `PROBARA_BUILD_URL` override the detected values. Values are returned as found: pass them
 * through `sanitizeRunSource` before sending them.
 */
export function detectCiSource(env: Env = process.env): CiInfo {
  const read = envReader(env);
  return ciSourceOf(
    CI_PROVIDERS.find((candidate) => candidate.detect(read)),
    read,
  );
}

/** What `provider` tells about the build, under the `PROBARA_*` overrides. */
export function ciSourceOf(provider: CiProvider | undefined, read: Read): CiInfo {
  const detected = provider?.info(read);
  const values: Detected = {
    ...detected,
    provider: provider?.name,
    branch: read('PROBARA_BRANCH') ?? detected?.branch,
    commit: read('PROBARA_COMMIT') ?? detected?.commit,
    buildUrl: read('PROBARA_BUILD_URL') ?? detected?.buildUrl,
  };
  const info: Record<string, string | number> = {};
  for (const [field, value] of Object.entries(values)) {
    if (value !== undefined) info[field] = value;
  }
  return info;
}
