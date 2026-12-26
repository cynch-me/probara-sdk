/**
 * Reports of a pull request from a fork. GitHub gives such a job no secrets, so it has no Probara
 * token: it exchanges its own read-only GitHub token for a short Probara credential, which can read
 * the quarantine policy and the known tests of one project and send its reports, and nothing else.
 */
import { readFileSync } from 'node:fs';
import { envReader, payloadOf, type Env, type ReadTextFile } from './ci.js';
import { ProbaraApiError, type ProbaraClient } from './client.js';

/** What a job exchanges for a credential. */
export interface ForkJob {
  /** The token of the GitHub Actions job. */
  readonly githubToken: string;
  /** `GITHUB_RUN_ID`. */
  readonly workflowRunId: string;
}

const RUN_ID = /^[1-9]\d{0,18}$/;
const PRINTABLE = /^[\x21-\x7E]{1,4096}$/;
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

interface PullRequestEvent {
  pull_request?: { head?: { repo?: { full_name?: unknown } | null } | null } | null;
}

/**
 * Where the branch of the pull request a GitHub Actions job runs for is: in a `fork`, whose job gets
 * no secret, in the repository itself (`own`), or `unknown` when its event does not say.
 * `undefined` for any other job.
 */
export function pullRequestOrigin(
  env: Env = process.env,
  readFile: ReadTextFile = (path) => readFileSync(path, 'utf8'),
): 'fork' | 'own' | 'unknown' | undefined {
  const read = envReader(env);
  if (read('GITHUB_ACTIONS') !== 'true' || read('GITHUB_EVENT_NAME') !== 'pull_request') {
    return undefined;
  }
  const event = payloadOf(read('GITHUB_EVENT_PATH'), readFile) as
    PullRequestEvent | null | undefined;
  const repo = event?.pull_request?.head?.repo;
  // external: GitHub gives a null head repository once the fork was deleted.
  if (repo === null) return 'fork';
  const head = typeof repo?.full_name === 'string' ? repo.full_name.trim() : '';
  if (head === '') return 'unknown';
  return head.toLowerCase() === read('GITHUB_REPOSITORY')?.toLowerCase() ? 'own' : 'fork';
}

/** Whether the GitHub token may be sent to `baseUrl`: encrypted, or to this machine. */
function isPrivate(baseUrl: string): boolean {
  const { protocol, hostname } = new URL(baseUrl);
  return protocol === 'https:' || LOCAL_HOSTS.has(hostname);
}

/** The job to exchange a credential for, or why there is none; for a pull request job only. */
export function forkJobOf(
  githubToken: string | undefined,
  env: Env,
  baseUrl: string,
): ForkJob | string {
  if (githubToken === undefined) {
    return 'a pull request from a fork gets no secrets: pass GITHUB_TOKEN to the job to report it';
  }
  const workflowRunId = env.GITHUB_RUN_ID?.trim() ?? '';
  if (!RUN_ID.test(workflowRunId)) return 'GITHUB_RUN_ID is not the number of a workflow run';
  if (!PRINTABLE.test(githubToken)) return 'the GitHub token has characters a token has not';
  if (!isPrivate(baseUrl)) return 'the GitHub token is only sent over https';
  return { githubToken, workflowRunId };
}

/** A credential Probara did not give. Its reason was already logged, once. */
export class ForkCredentialError extends Error {
  override readonly name = 'ForkCredentialError';
}

const REFUSED =
  'Probara does not take the results of this pull request from a fork. It takes them when the project accepts CI reports from forked pull requests (a setting, off by default), the Probara GitHub App is connected and the repository linked to the project, and the job has the permissions actions: read, contents: read and pull-requests: read';

/** One line about a failed exchange, in plain words. */
function warningOf(error: unknown): string {
  if (error instanceof ProbaraApiError && error.status === 404) return REFUSED;
  const reason = error instanceof Error ? error.message : String(error);
  return `Could not get a credential for this pull request from a fork: ${reason}`;
}

interface Exchanged {
  token: string;
  expiresAt: number;
}

/** The exchanges of this process: every reporter, policy read and command shares them. */
const exchanges = new WeakMap<typeof fetch, Map<string, Promise<Exchanged>>>();

export interface ForkCredentialsOptions {
  job: ForkJob;
  baseUrl: string;
  fetch: typeof fetch;
  now: () => number;
  /** Exchanges the job for a credential. */
  readonly exchange: ProbaraClient['createForkCredential'];
  readonly warn: (message: string) => void;
}

/**
 * The credential of each project, exchanged once per process: a refusal is remembered too, and
 * logged once. One that expired is exchanged again.
 */
export function forkCredentials({
  job,
  baseUrl,
  fetch: fetchImpl,
  now,
  exchange,
  warn,
}: ForkCredentialsOptions): (projectId: string) => Promise<string> {
  const shared = exchanges.get(fetchImpl) ?? new Map<string, Promise<Exchanged>>();
  exchanges.set(fetchImpl, shared);
  return async (projectId) => {
    const key = JSON.stringify([baseUrl, projectId, job.workflowRunId, job.githubToken]);
    const start = (): Promise<Exchanged> => {
      const started = exchange({ projectCode: projectId, ...job }).catch((error: unknown) => {
        const message = warningOf(error);
        warn(`${message}. The exit code of the tests stays as it is`);
        throw new ForkCredentialError(message);
      });
      shared.set(key, started);
      return started;
    };
    const known = await (shared.get(key) ?? start());
    return (known.expiresAt > now() ? known : await start()).token;
  };
}
