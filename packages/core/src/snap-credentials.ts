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
import {
  isRetryableStatus,
  ProbaraApiError,
  ProbaraNetworkError,
  retryAfterMs,
  type ClientOptions,
} from './client.js';
import {
  TOKEN_MISSING,
  resolveConfig,
  type ConfigResolution,
  type ProbaraOptions,
  type ResolvedConfig,
} from './config.js';
import { pullRequestOrigin } from './fork-credential.js';
import type { Logger } from './logger.js';
import { messageOf, secretsOf, type RuntimeOptions } from './runtime.js';
import { DEPLOYMENT_BRANCH_PREFIX, DEPLOYMENT_EVENTS, detectSnapCiSource } from './snap-ci.js';
import { SnapProblem } from './snap-contract.js';
import { resolveSnapSource, type SnapSource } from './snap-source.js';

export type SnapLogin = 'github-oidc' | 'github-tokenless';

const PLACEHOLDER = 'PLACEHOLDER';
const SIGN_IN = 'the Snap sign-in';
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;
/** What a sign-in takes at most, its two requests and all their attempts. */
const SIGN_IN_MS = 30_000;
/** What one attempt takes at most, so one nobody answers leaves time for another. */
const ATTEMPT_MS = 10_000;
/** The wait after a renewal that failed, while the token still works. */
const RENEW_AGAIN_MS = 30_000;
const LIFETIME_MS = 10 * 60_000;
/** Longer than the timeout of one upload, so a token never ends while a file is on its way. */
const RENEW_BEFORE_MS = 3 * 60_000;
/** The events whose identity names no branch, as the one of a tag: Probara takes it from the job, or from GitHub. */
const BRANCHLESS_EVENTS: readonly string[] = [
  ...DEPLOYMENT_EVENTS,
  'release',
  'create',
  'repository_dispatch',
];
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
    'pull_request_target, workflow_run and other events that name no commit of the repository need PROBARA_API_TOKEN',
  snap_tokenless_unavailable:
    'turn on the uploads without a token of fork pull requests in the Snap settings of the project, and check that the GitHub integration is connected and the repository is the Default one of the project',
  snap_github_run_not_found:
    'GitHub does not know this workflow run: only a run of the pull_request event can upload from a fork',
  snap_github_run_not_active:
    'the workflow run is no longer in progress: upload from a job of the run itself',
  snap_branch_unresolved:
    'the commit is the newest one of no branch, or of several: set PROBARA_BRANCH to the branch of the commit',
  snap_commit_mismatch: BUILD_OF_THE_JOB,
  snap_branch_mismatch: BUILD_OF_THE_JOB,
  snap_pull_request_mismatch: BUILD_OF_THE_JOB,
  snap_ci_token_mismatch: `${BUILD_OF_THE_JOB}, and set PROBARA_SNAP_MERGE_QUEUE_PULL_REQUESTS only in a merge_group run`,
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
  return pullRequestOrigin(env) === 'fork' ? 'github-tokenless' : undefined;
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

/** Whether an API token was set, which is always used first. */
export function hasToken({ apiToken }: { apiToken?: unknown }, env: Env): boolean {
  return isSet(apiToken) || envReader(env)('PROBARA_API_TOKEN') !== undefined;
}

/** The configuration of a Snap command: the API token when one is set, else the login of the CI job. */
export function resolveSnapConnection(options: ProbaraOptions, env: Env): SnapConnection {
  const resolution = resolveConfig(options, env);
  if (resolution.ok || (resolution.disabled && resolution.cause === 'disabled')) {
    return { resolution };
  }
  if (hasToken(options, env)) return { resolution };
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
  /** Missing where Probara is to say it: see {@link asksForBranch}. */
  branch?: string | undefined;
  pullRequestNumber?: number | undefined;
}

/** Whether the identity of the job names no branch, so the answer to its sign-in says the one of the build. */
export function asksForBranch(login: SnapLogin | undefined, env: Env): boolean {
  const read = envReader(env);
  return (
    login === 'github-oidc' &&
    (BRANCHLESS_EVENTS.includes(read('GITHUB_EVENT_NAME') ?? '') ||
      read('GITHUB_REF')?.startsWith('refs/tags/') === true)
  );
}

/** Whether a Snap build needs no branch, since the job signs in and Probara answers it. */
export function snapFindsBranch(options: { apiToken?: unknown }, env: Env = process.env): boolean {
  return !hasToken(options, env) && asksForBranch(snapCiLogin(env), env);
}

/**
 * The branch and the pull request a job may send: the ones of a fork are of another repository, where the job
 * proves nothing, and no branch of git is called `octocat:main`.
 */
export function sendableSource(
  source: Pick<SnapSource, 'branch' | 'pullRequestNumber' | 'isOfFork'>,
  login: SnapLogin | undefined,
  logger: Logger,
): { branch: string | undefined; pullRequestNumber: number | undefined } {
  const { branch, pullRequestNumber, isOfFork } = source;
  if (branch?.includes(':') === true) {
    const token =
      login === undefined
        ? ''
        : ', and PROBARA_API_TOKEN, since a job signs in only for the commits of its own repository';
    throw new SnapProblem(
      `the commit is of ${branch}, the branch of a fork: set PROBARA_BRANCH to a name for its builds${token}`,
    );
  }
  const isRefused = isOfFork === true || branch?.startsWith(DEPLOYMENT_BRANCH_PREFIX) === true;
  if (login !== 'github-oidc' || pullRequestNumber === undefined || !isRefused) {
    return { branch, pullRequestNumber };
  }
  const reason =
    isOfFork === true ? 'which is of a fork' : 'since a job signs in for a deployment alone';
  logger.info(
    `The build is not linked to the pull request #${pullRequestNumber} of its commit, ${reason}: set PROBARA_API_TOKEN to link it`,
  );
  return { branch, pullRequestNumber: undefined };
}

export interface SnapSession {
  /** With the project the job signed in to. */
  config: ResolvedConfig;
  apiToken: ClientOptions['apiToken'];
  /** What the build has to send, of an event that names no branch. */
  source?: { branch: string; pullRequestNumber: number | undefined };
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

/** Whether {@link explainSnapRefusal} says what to do about it. */
export function isExplainedRefusal({ code }: ProbaraApiError): boolean {
  return code in REFUSALS;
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

interface Answer {
  status: number;
  body: unknown;
  /** When it was sent, by the clock of the runner. */
  sentAt: number;
  /** When it was answered, by the clock of the server. */
  date: number | undefined;
}

function isRedirect({ type, status }: Response): boolean {
  return type === 'opaqueredirect' || (status >= 300 && status < 400);
}

async function answerOf(response: Response, sentAt: number): Promise<Answer> {
  const date = Date.parse(response.headers.get('date') ?? '');
  return {
    status: response.status,
    body: await response.json().catch(() => undefined),
    sentAt,
    date: Number.isNaN(date) ? undefined : date,
  };
}

class GitHubSignIn {
  readonly #login: SnapLogin;
  readonly #signIn: SignIn;
  readonly #env: Env;
  #grant: { token: string; renewAt: number; endsAt: number } | undefined;
  #renewal: Promise<SnapCiTokenResponse> | undefined;
  /** The branch of the first answer, which every renewal keeps. */
  #answered: string | undefined;

  constructor(login: SnapLogin, signIn: SignIn) {
    this.#login = login;
    this.#signIn = signIn;
    this.#env = signIn.options.env ?? process.env;
  }

  /**
   * The token, a new one when it is about to end: the requests in flight share its exchange. A renewal that fails
   * ends nothing while the token still works.
   */
  async token(): Promise<string> {
    const grant = this.#grant;
    if (grant === undefined) return (await this.exchange()).token;
    if (this.#now() < grant.renewAt) return grant.token;
    try {
      return (await this.exchange()).token;
    } catch (error) {
      const now = this.#now();
      if (now >= grant.endsAt) throw error;
      grant.renewAt = now + RENEW_AGAIN_MS;
      this.#signIn.logger.debug(
        `Could not renew the Snap sign-in, whose token still works: ${messageOf(error)}`,
      );
      return grant.token;
    }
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
    const deadline = this.#now() + SIGN_IN_MS;
    const oidc = this.#login === 'github-oidc';
    const body = oidc ? await this.#identity(deadline) : this.#runningJob();
    const answer = await this.#request(
      SIGN_IN,
      `${this.#signIn.config.baseUrl}/api/v1/snap/ci-tokens/${this.#login}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      },
      deadline,
    );
    if (answer.status !== 201 || !isTokenResponse(answer.body)) throw this.#refused(answer);
    const { token, expiresAt, branch } = answer.body;
    this.#answered ??= branch;
    this.#signIn.secrets.push(token);
    // The clock of the runner may be wrong: the life of the token is what the clock of Probara says.
    const said = expiresAt - (answer.date ?? answer.sentAt);
    const lifetime = said > 0 && said <= LIFETIME_MS ? said : LIFETIME_MS;
    const endsAt = answer.sentAt + lifetime;
    this.#grant = { token, endsAt, renewAt: endsAt - Math.min(RENEW_BEFORE_MS, lifetime / 2) };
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

  /** Whether the event names no branch: then the answer says the one of the build. */
  get isBranchless(): boolean {
    return asksForBranch(this.#login, this.#env);
  }

  /** The branch the identity of the job does not name, or another one that was set, for Probara to check. */
  #branch(): { branch?: string } {
    const { branch } = this.#signIn.build;
    if (this.isBranchless) {
      const known = this.#answered ?? branch;
      return known === undefined ? {} : { branch: known };
    }
    const named = detectSnapCiSource({ ...this.#env, PROBARA_BRANCH: undefined }).branch;
    return branch === undefined || branch === named ? {} : { branch };
  }

  #project(): { project?: string } {
    const project = projectOf(this.#signIn.options, this.#env)?.trim();
    return project === undefined ? {} : { project };
  }

  async #identity(deadline: number): Promise<CreateSnapGithubOidcTokenRequest> {
    const read = envReader(this.#env);
    const { config } = this.#signIn;
    const url = new URL(read('ACTIONS_ID_TOKEN_REQUEST_URL') ?? '');
    url.searchParams.set('audience', new URL(config.baseUrl).origin);
    const { status, body } = await this.#request(
      'the identity of the job',
      url.href,
      {
        headers: { authorization: `Bearer ${read('ACTIONS_ID_TOKEN_REQUEST_TOKEN') ?? ''}` },
      },
      deadline,
    );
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
      ...this.#branch(),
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
    if (pullRequestNumber === undefined || branch === undefined) {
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

  /**
   * One request, tried again up to 3 times as the client tries the others: when the network fails, or on an answer
   * that asks for it, after its `Retry-After`. Never past `deadline`.
   */
  async #request(what: string, url: string, init: RequestInit, deadline: number): Promise<Answer> {
    const { options, logger, config } = this.#signIn;
    const attempts = Math.min(config.maxRetries, MAX_RETRIES) + 1;
    for (let attempt = 1; ; attempt += 1) {
      const sentAt = this.#now();
      const reply = await this.#attempt(url, init, Math.max(1, deadline - sentAt));
      const response = 'failure' in reply ? undefined : reply;
      if (response !== undefined) this.#refuseRedirect(what, url, response);
      const again = response === undefined || isRetryableStatus(response);
      const asked = response === undefined ? undefined : retryAfterMs(response, this.#now());
      const delay = asked ?? BASE_DELAY_MS * 2 ** (attempt - 1);
      const last = attempt >= attempts || this.#now() + delay >= deadline;
      if (response !== undefined && (last || !again)) return answerOf(response, sentAt);
      const outcome = 'failure' in reply ? `failed: ${reply.failure}` : `got ${reply.status}`;
      if (last) {
        throw new ProbaraNetworkError(
          `Could not get ${what} after ${attempt} ${attempt === 1 ? 'attempt' : 'attempts'}: the last one ${outcome}`,
        );
      }
      logger.debug(`Attempt ${attempt} of ${attempts} of ${what} ${outcome}; again in ${delay} ms`);
      await (options.sleep ?? defaultSleep)(delay);
    }
  }

  /** The answer with its whole body, or why there is none. It never follows a redirect: the request holds the identity. */
  async #attempt(
    url: string,
    init: RequestInit,
    leftMs: number,
  ): Promise<Response | { failure: string }> {
    const { options, config } = this.#signIn;
    try {
      const signal = AbortSignal.timeout(Math.min(config.timeoutMs, ATTEMPT_MS, leftMs));
      const response = await (options.fetch ?? fetch)(url, { ...init, redirect: 'manual', signal });
      if (isRedirect(response)) return response;
      const { status, headers } = response;
      return new Response(await response.text(), { status, headers });
    } catch (error) {
      return { failure: messageOf(error) };
    }
  }

  #refuseRedirect(what: string, url: string, response: Response): void {
    if (!isRedirect(response)) return;
    const location = response.headers.get('location') ?? '';
    const target = URL.canParse(location, url) ? new URL(location, url).origin : 'another address';
    const rule = `was redirected to ${target}, and a redirect is not followed with the identity of the job`;
    throw new SnapProblem(
      what === SIGN_IN
        ? `${what} ${rule}: set PROBARA_BASE_URL to the final address of Probara`
        : `the request for ${what} ${rule}`,
    );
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
  const { projectCode, branch, pullRequestNumber } = await github.exchange();
  logger.debug(`Probara Snap signs in ${WAYS[login]}, in the project ${projectCode}`);
  return {
    config: { ...config, projectId: projectCode },
    apiToken: () => github.token(),
    ...(github.isBranchless
      ? { source: { branch, pullRequestNumber: pullRequestNumber ?? undefined } }
      : {}),
  };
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
  const { commit } = source;
  const { branch, pullRequestNumber } = sendableSource(source, login, logger);
  const isAnswered = asksForBranch(login, options.env ?? process.env);
  if (commit === undefined || (branch === undefined && !isAnswered)) {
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
      pullRequestNumber,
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
