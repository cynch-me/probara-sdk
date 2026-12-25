/**
 * How a job signs in to Probara Snap: with the API token (or upload key) that was set; else, on GitHub Actions, with
 * the identity GitHub signs for a job that has the permission `id-token: write`; else, on the pull request of a fork,
 * which gets neither, as the running job itself. Probara gives the last two a token for the Snap builds of the commit,
 * for a few minutes. A refused way never falls back to another one.
 */
import type {
  CreateSnapGithubOidcTokenRequest,
  CreateSnapTokenlessTokenRequest,
  SnapCiTokenResponse,
} from './api.js';
import { envReader, positiveInteger, type Env } from './ci.js';
import { ProbaraApiError, ProbaraNetworkError, type ClientOptions } from './client.js';
import {
  TOKEN_MISSING,
  resolveConfig,
  type ConfigResolution,
  type ProbaraOptions,
  type ResolvedConfig,
} from './config.js';
import type { Logger } from './logger.js';
import { messageOf, secretsOf, type RuntimeOptions } from './runtime.js';
import { isForkPullRequest } from './snap-ci.js';
import { SnapProblem } from './snap-contract.js';
import { resolveSnapSource } from './snap-source.js';

export type SnapLogin = 'github-oidc' | 'github-tokenless';

const PLACEHOLDER = 'PLACEHOLDER';
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;
const LIFETIME_MS = 10 * 60_000;
/** Longer than the timeout of one upload, so a token never ends while a file is on its way. */
const RENEW_BEFORE_MS = 3 * 60_000;
/** The events whose identity names the pull request itself. */
const PULL_REQUEST_EVENTS: readonly string[] = ['pull_request', 'merge_group'];

const BUILD_OF_THE_JOB =
  'the build must be the one of the job: leave PROBARA_COMMIT, PROBARA_BRANCH and PROBARA_SNAP_PULL_REQUEST unset, and run the job of the newest commit of the pull request';

const REFUSALS: Readonly<Record<string, string>> = {
  snap_oidc_token_invalid:
    'Probara could not verify the identity GitHub gave the job: check that PROBARA_BASE_URL is the address of Probara',
  snap_oidc_not_enabled:
    'turn on GitHub Actions OIDC in the Snap settings of the project, or set PROBARA_API_TOKEN to an upload key',
  github_app_not_installed:
    'connect the GitHub integration of Probara for the owner of the repository',
  github_repository_not_linked:
    'set the repository as the Default one of the project, and check PROBARA_PROJECT when it is set',
  snap_project_ambiguous:
    'several projects use this repository: set PROBARA_PROJECT to the code of one',
  snap_oidc_event_unsupported:
    'run it on push, pull_request, merge_group, schedule or workflow_dispatch of a branch: a tag, pull_request_target and workflow_run need PROBARA_API_TOKEN',
  snap_tokenless_unavailable:
    'turn on the uploads without a token of fork pull requests in the Snap settings of the project, and check that the GitHub integration is connected and the repository is the Default one of the project',
  snap_github_run_not_found:
    'GitHub does not know this workflow run: only a run of the pull_request event can upload from a fork',
  snap_github_run_not_active:
    'the workflow run is no longer in progress: upload from a job of the run itself',
  snap_commit_mismatch: BUILD_OF_THE_JOB,
  snap_branch_mismatch: BUILD_OF_THE_JOB,
  snap_pull_request_mismatch: BUILD_OF_THE_JOB,
  snap_ci_token_mismatch: BUILD_OF_THE_JOB,
  too_many_requests: 'Probara got too many of these requests: run the job again later',
  github_unavailable: 'GitHub did not answer Probara: run the job again later',
};

const WAYS: Readonly<Record<SnapLogin, string>> = {
  'github-oidc': 'with the identity GitHub Actions gives the job (OIDC)',
  'github-tokenless': 'as the running job of a pull request of a fork',
};

/** How a job without an API token can sign in to Snap, or `undefined` where it cannot. */
export function snapCiLogin(env: Env = process.env): SnapLogin | undefined {
  const read = envReader(env);
  if (read('GITHUB_ACTIONS') !== 'true') return undefined;
  if (
    read('ACTIONS_ID_TOKEN_REQUEST_URL') !== undefined &&
    read('ACTIONS_ID_TOKEN_REQUEST_TOKEN') !== undefined
  ) {
    return 'github-oidc';
  }
  return isForkPullRequest(env) ? 'github-tokenless' : undefined;
}

export interface SnapConnection {
  /** As `resolveConfig` answers; with a `login`, its token is a stand-in and its project may be one. */
  resolution: ConfigResolution;
  login?: SnapLogin | undefined;
}

function isSet(value: unknown): boolean {
  return value !== undefined && !(typeof value === 'string' && value.trim() === '');
}

/** Adds the other way in to the problem of a missing token, where the job could use it. */
function withPermissionHint(resolution: ConfigResolution, env: Env): ConfigResolution {
  if (resolution.ok || resolution.disabled || envReader(env)('GITHUB_ACTIONS') !== 'true') {
    return resolution;
  }
  const problems = resolution.problems.map((problem) =>
    problem === TOKEN_MISSING
      ? `${problem}, or give the job the permission id-token: write`
      : problem,
  );
  return { ...resolution, problems };
}

/** The configuration of a Snap command: the API token when one is set, else the login of the CI job. */
export function resolveSnapConnection(options: ProbaraOptions, env: Env): SnapConnection {
  const resolution = resolveConfig(options, env);
  if (resolution.ok || (resolution.disabled && resolution.cause === 'disabled')) {
    return { resolution };
  }
  if (isSet(options.apiToken) || envReader(env)('PROBARA_API_TOKEN') !== undefined) {
    return { resolution };
  }
  const login = snapCiLogin(env);
  if (login === undefined) return { resolution: withPermissionHint(resolution, env) };
  const signedIn = resolveConfig(
    {
      ...options,
      apiToken: PLACEHOLDER,
      projectId: projectOf(options, env) ?? PLACEHOLDER,
    },
    env,
  );
  return { resolution: signedIn, login };
}

function projectOf({ projectId }: Pick<ProbaraOptions, 'projectId'>, env: Env): string | undefined {
  return isSet(projectId) ? projectId : envReader(env)('PROBARA_PROJECT');
}

/** The secrets of a Snap command, to redact: the token of GitHub too. The tokens it is given join them. */
export function snapSecretsOf(options: { apiToken?: unknown }, env: Env): string[] {
  const requestToken = envReader(env)('ACTIONS_ID_TOKEN_REQUEST_TOKEN');
  return [...secretsOf(options, env), ...(requestToken === undefined ? [] : [requestToken])];
}

/** The build a job signs in for. */
export interface SnapLoginBuild {
  /** The commit of the pull request, or the pushed one. */
  commit: string;
  /** The merge commit the CI built, when it is another one. */
  builtCommit?: string | undefined;
  branch: string;
  pullRequestNumber?: number | undefined;
}

export interface SnapSession {
  /** With the project the job signed in to. */
  config: ResolvedConfig;
  apiToken: ClientOptions['apiToken'];
}

interface SignIn {
  /** With an API token when there is no `login`. */
  config: ResolvedConfig;
  login: SnapLogin | undefined;
  build: SnapLoginBuild;
  options: RuntimeOptions & Pick<ProbaraOptions, 'projectId'>;
  logger: Logger;
  secrets: string[];
}

function isTokenResponse(value: unknown): value is SnapCiTokenResponse {
  const { token, expiresAt, projectCode } = (value ?? {}) as Record<string, unknown>;
  return (
    typeof token === 'string' && typeof expiresAt === 'number' && typeof projectCode === 'string'
  );
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The refusal of an exchange, or of a build, in one sentence that says what to do. */
export function explainSnapRefusal(error: unknown): unknown {
  if (!(error instanceof ProbaraApiError)) return error;
  const hint = REFUSALS[error.code];
  if (hint === undefined || error.message.includes(hint)) return error;
  const { status, code, details, retryable } = error;
  return new ProbaraApiError(`Probara answered ${status} ${code}: ${hint}`, {
    status,
    code,
    details,
    retryable,
  });
}

class GitHubSignIn {
  readonly #login: SnapLogin;
  readonly #signIn: SignIn;
  readonly #env: Env;
  #grant: { token: string; renewAt: number } | undefined;
  #renewal: Promise<SnapCiTokenResponse> | undefined;

  constructor(login: SnapLogin, signIn: SignIn) {
    this.#login = login;
    this.#signIn = signIn;
    this.#env = signIn.options.env ?? process.env;
  }

  /** The token, a new one when it is about to end: the requests in flight share its exchange. */
  async token(): Promise<string> {
    if (this.#grant !== undefined && this.#now() < this.#grant.renewAt) return this.#grant.token;
    return (await this.exchange()).token;
  }

  exchange(): Promise<SnapCiTokenResponse> {
    this.#renewal ??= this.#exchange().finally(() => {
      this.#renewal = undefined;
    });
    return this.#renewal;
  }

  #now(): number {
    return (this.#signIn.options.now?.() ?? new Date()).getTime();
  }

  async #exchange(): Promise<SnapCiTokenResponse> {
    const oidc = this.#login === 'github-oidc';
    const body = oidc ? await this.#identity() : this.#runningJob();
    const answer = await this.#request(
      'the Snap sign-in',
      `${this.#signIn.config.baseUrl}/api/v1/snap/ci-tokens/${this.#login}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      },
    );
    if (answer.status !== 201 || !isTokenResponse(answer.body)) throw this.#refused(answer);
    const { token, expiresAt } = answer.body;
    this.#signIn.secrets.push(token);
    const now = this.#now();
    const said = expiresAt - now;
    const lifetime = said > 0 && said <= LIFETIME_MS ? said : LIFETIME_MS;
    this.#grant = { token, renewAt: now + lifetime - Math.min(RENEW_BEFORE_MS, lifetime / 2) };
    return answer.body;
  }

  #refused({ status, body }: { status: number; body: unknown }): unknown {
    const { code = `http_${status}`, message } =
      (body as { error?: { code?: string; message?: string } } | undefined)?.error ?? {};
    const detail = message === undefined ? '' : `: ${message}`;
    return explainSnapRefusal(
      new ProbaraApiError(`Probara answered ${status} ${code}${detail}`, {
        status,
        code,
        retryable: false,
      }),
    );
  }

  #project(): { project?: string } {
    const project = projectOf(this.#signIn.options, this.#env)?.trim();
    return project === undefined ? {} : { project };
  }

  async #identity(): Promise<CreateSnapGithubOidcTokenRequest> {
    const read = envReader(this.#env);
    const { config } = this.#signIn;
    const url = new URL(read('ACTIONS_ID_TOKEN_REQUEST_URL') ?? '');
    url.searchParams.set('audience', new URL(config.baseUrl).origin);
    const { status, body } = await this.#request('the identity of the job', url.href, {
      headers: { authorization: `Bearer ${read('ACTIONS_ID_TOKEN_REQUEST_TOKEN') ?? ''}` },
    });
    const token = (body as { value?: unknown } | undefined)?.value;
    if (status !== 200 || typeof token !== 'string') {
      throw new SnapProblem(
        `GitHub gave the job no identity (it answered ${status}): check that the job has the permission id-token: write`,
      );
    }
    this.#signIn.secrets.push(token);
    const { commit, builtCommit, pullRequestNumber } = this.#signIn.build;
    const named = PULL_REQUEST_EVENTS.includes(read('GITHUB_EVENT_NAME') ?? '');
    return {
      token,
      commit: builtCommit ?? commit,
      ...(builtCommit === undefined ? {} : { headCommit: commit }),
      ...(pullRequestNumber === undefined || named ? {} : { pullRequestNumber }),
      ...this.#project(),
    };
  }

  #runningJob(): CreateSnapTokenlessTokenRequest {
    const read = envReader(this.#env);
    const [owner = '', repository = ''] = (read('GITHUB_REPOSITORY') ?? '').split('/');
    const runId = positiveInteger(read('GITHUB_RUN_ID'));
    const job = read('GITHUB_JOB');
    const { commit, branch, pullRequestNumber } = this.#signIn.build;
    if (repository === '' || runId === undefined || job === undefined) {
      throw new SnapProblem('GitHub Actions does not say which job this is: set PROBARA_API_TOKEN');
    }
    if (pullRequestNumber === undefined) {
      throw new SnapProblem(
        'a fork uploads without a token only for its pull request: leave PROBARA_SNAP_PULL_REQUEST unset',
      );
    }
    return {
      owner,
      repository,
      runId,
      runAttempt: positiveInteger(read('GITHUB_RUN_ATTEMPT')) ?? 1,
      job,
      commit,
      branch,
      pullRequestNumber,
      ...this.#project(),
    };
  }

  /** One request, tried again up to 3 times when the network or the server fails; never on a 4xx. */
  async #request(
    what: string,
    url: string,
    init: RequestInit,
  ): Promise<{ status: number; body: unknown }> {
    const { options, logger, config } = this.#signIn;
    const { timeoutMs, maxRetries } = config;
    const attempts = Math.min(maxRetries, MAX_RETRIES) + 1;
    for (let attempt = 1; ; attempt += 1) {
      let outcome: string;
      try {
        const signal = AbortSignal.timeout(timeoutMs);
        const response = await (options.fetch ?? fetch)(url, { ...init, signal });
        const body: unknown = await response.json().catch(() => undefined);
        if (response.status < 500 || attempt >= attempts) return { status: response.status, body };
        outcome = `got ${response.status}`;
      } catch (error) {
        outcome = `failed: ${messageOf(error)}`;
        if (attempt >= attempts) {
          throw new ProbaraNetworkError(
            `Could not get ${what} after ${attempts} attempts: the last one ${outcome}`,
          );
        }
      }
      const delay = BASE_DELAY_MS * 2 ** (attempt - 1);
      logger.debug(`Attempt ${attempt} of ${attempts} of ${what} ${outcome}; again in ${delay} ms`);
      await (options.sleep ?? defaultSleep)(delay);
    }
  }
}

/** Signs the job in for one build; the token of the session is renewed while it is used. */
export async function signInToSnap(signIn: SignIn): Promise<SnapSession> {
  const { config, login, logger } = signIn;
  if (login === undefined) {
    logger.debug('Probara Snap uses the API token of the job');
    return { config, apiToken: config.apiToken };
  }
  const github = new GitHubSignIn(login, signIn);
  const { projectCode } = await github.exchange();
  logger.debug(`Probara Snap signs in ${WAYS[login]}, in the project ${projectCode}`);
  return { config: { ...config, projectId: projectCode }, apiToken: () => github.token() };
}

/**
 * Signs the job in for the build of the commit the CI names, for a command that sends none itself. It looks for the
 * pull request as an upload does: the token is only for the builds of that pull request.
 */
export async function signInForCommit({
  login,
  config,
  options,
  logger,
  secrets,
}: Omit<SignIn, 'connection' | 'build' | 'options'> & {
  login: SnapLogin | undefined;
  config: ResolvedConfig;
  options: SignIn['options'] & { commit?: string | undefined; cwd?: string | undefined };
}): Promise<SnapSession> {
  if (login === undefined) return { config, apiToken: config.apiToken };
  const source = await resolveSnapSource({
    commit: options.commit,
    cwd: options.cwd,
    env: options.env,
    fetch: options.fetch,
    findPullRequest: true,
    logger,
  });
  const { commit, branch } = source;
  if (commit === undefined || branch === undefined) {
    throw new SnapProblem(
      'the commit or the branch of the job is not known: set PROBARA_API_TOKEN',
    );
  }
  return signInToSnap({
    config,
    login,
    build: {
      commit,
      builtCommit: login === 'github-tokenless' ? undefined : source.builtCommit,
      branch,
      pullRequestNumber: source.pullRequestNumber,
    },
    options,
    logger,
    secrets,
  });
}

/** The nonce of a build of a fork, which Probara takes only when it starts with the run of the job. */
export function snapForkNonce(nonce: string, env: Env): string {
  const prefix = `${envReader(env)('GITHUB_RUN_ID') ?? ''}-`;
  return nonce.startsWith(prefix) ? nonce : `${prefix}${nonce}`;
}
