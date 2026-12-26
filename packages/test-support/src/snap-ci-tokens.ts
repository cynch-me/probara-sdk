/**
 * The temporary tokens Probara gives a GitHub Actions job for Snap: from the identity token GitHub signs for it, or
 * from the running job of a pull request of a fork. As the server does, a token works for the Snap routes of its
 * project and for the commit, the branch and the pull request it was given for.
 */

/** The `ACTIONS_ID_TOKEN_REQUEST_TOKEN` the fake takes. */
export const FAKE_GITHUB_REQUEST_TOKEN = 'fake-github-request-token';

const RUN_ID = '9876';

/** What GitHub Actions sets in a job with `id-token: write`, whose identity comes from `githubOidcUrl` of the fake. */
export function githubOidcEnv(githubOidcUrl: string): Record<string, string> {
  return {
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_RUN_ID: RUN_ID,
    GITHUB_RUN_ATTEMPT: '1',
    ACTIONS_ID_TOKEN_REQUEST_URL: githubOidcUrl,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: FAKE_GITHUB_REQUEST_TOKEN,
  };
}

const LIFETIME_MS = 10 * 60_000;

/** What the identity GitHub signs says of the job. */
export interface FakeSnapJob {
  /** Defaults to `push`. */
  event?: string;
  /** Defaults to `feat/cart`. */
  branch?: string;
  /** Defaults to none. */
  pullRequestNumber?: number;
  /** Defaults to the run of {@link githubOidcEnv}. */
  runId?: string;
  /** Defaults to the commit the job signs in for. */
  commit?: string;
}

export interface FakeSnapCi {
  /** The code of the project whose repository the job runs in. */
  project: string;
  oidc?: boolean;
  tokenless?: boolean;
  job?: FakeSnapJob;
  /** How long a token lives. Defaults to 10 minutes. */
  lifetimeMs?: number;
}

interface Reply {
  status: number;
  body?: unknown;
}

interface Grant {
  kind: 'oidc' | 'tokenless';
  expiresAt: number;
  commit: unknown;
  headCommit: unknown;
  pullRequestNumber: unknown;
  branch: unknown;
  runId: string;
  mergeQueue: boolean;
}

const TOKENLESS_ROUTES: readonly string[] = [
  'snapCreateBuild',
  'snapUploadFile',
  'snapFinalizeShard',
  'snapFinalizeBuildByNonce',
  'snapFinalizeBuild',
];
const OIDC_ROUTES: readonly string[] = [
  ...TOKENLESS_ROUTES,
  'snapGetBuild',
  'snapListBuilds',
  'snapSettings',
];

function refused(status: number, code: string): Reply {
  return { status, body: { error: { code, message: `Refused: ${code}` } } };
}

function fieldsOf(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}

function isOrigin(audience: string | null): boolean {
  return audience !== null && URL.canParse(audience) && new URL(audience).origin === audience;
}

export function createSnapCiTokens(ci: FakeSnapCi | undefined) {
  const idTokens = new Set<string>();
  const grants = new Map<string, Grant>();

  const issue = (grant: Omit<Grant, 'expiresAt'>): Reply => {
    const token = `fake-snap-${grant.kind}-${grants.size + 1}`;
    const expiresAt = Date.now() + (ci?.lifetimeMs ?? LIFETIME_MS);
    const { branch, pullRequestNumber } = grant;
    grants.set(token, { ...grant, expiresAt });
    return {
      status: 201,
      body: { token, expiresAt, projectCode: ci?.project, branch, pullRequestNumber },
    };
  };

  const isGranted = (grant: Grant, body: Record<string, unknown>): boolean => {
    const { commit, headCommit, branch, pullRequestNumber, ciRunId, ciNonce, runUlid, mode } = body;
    const queue = body['mergeQueuePullRequestNumbers'] ?? [];
    const ofTheJob =
      commit === grant.commit &&
      [undefined, grant.commit, grant.headCommit].includes(headCommit) &&
      branch === grant.branch &&
      (pullRequestNumber ?? null) === grant.pullRequestNumber &&
      (ciRunId === undefined || ciRunId === grant.runId) &&
      (grant.mergeQueue || (Array.isArray(queue) && queue.length === 0));
    if (grant.kind === 'oidc' || !ofTheJob) return ofTheJob;
    return (
      grant.pullRequestNumber !== null &&
      (mode ?? 'ci') === 'ci' &&
      runUlid === undefined &&
      typeof ciNonce === 'string' &&
      ciNonce.startsWith(`${grant.runId}-`)
    );
  };

  return {
    idToken(headers: Readonly<Record<string, string>>, query: URLSearchParams): Reply {
      if (headers['authorization'] !== `Bearer ${FAKE_GITHUB_REQUEST_TOKEN}`)
        return { status: 401 };
      if (!isOrigin(query.get('audience'))) return { status: 400 };
      const value = `fake-id-token-${idTokens.size + 1}`;
      idTokens.add(value);
      return { status: 200, body: { value } };
    },
    oidc(raw: unknown): Reply {
      const body = fieldsOf(raw);
      if (ci?.oidc !== true) return refused(403, 'snap_oidc_not_enabled');
      if (!idTokens.has(String(body['token']))) return refused(401, 'snap_oidc_token_invalid');
      if (body['project'] !== undefined && body['project'] !== ci.project) {
        return refused(403, 'github_repository_not_linked');
      }
      const { commit, headCommit, pullRequestNumber } = body;
      const { event = 'push', branch = 'feat/cart', runId = RUN_ID, ...job } = ci.job ?? {};
      if (job.commit !== undefined && commit !== job.commit) {
        return refused(403, 'snap_commit_mismatch');
      }
      if (![undefined, branch].includes(body['branch'] as string | undefined)) {
        return refused(403, 'snap_branch_mismatch');
      }
      if (![undefined, job.pullRequestNumber ?? pullRequestNumber].includes(pullRequestNumber)) {
        return refused(403, 'snap_pull_request_mismatch');
      }
      return issue({
        kind: 'oidc',
        commit,
        headCommit: event === 'pull_request' ? headCommit : undefined,
        pullRequestNumber: job.pullRequestNumber ?? pullRequestNumber ?? null,
        branch,
        runId,
        mergeQueue: event === 'merge_group',
      });
    },
    tokenless(raw: unknown): Reply {
      if (ci?.tokenless !== true) return refused(403, 'snap_tokenless_unavailable');
      const { commit, branch, pullRequestNumber, runId } = fieldsOf(raw);
      return issue({
        kind: 'tokenless',
        commit,
        headCommit: undefined,
        pullRequestNumber: pullRequestNumber ?? null,
        branch,
        runId: String(runId),
        mergeQueue: false,
      });
    },
    /** Whether the request carries a token given here, and why it is refused, if it is. */
    refusalOf(request: {
      route: string;
      headers: Readonly<Record<string, string>>;
      projectId?: string | undefined;
      body: unknown;
    }): { known: boolean; refusal?: Reply } {
      const grant = grants.get(request.headers['authorization']?.replace(/^Bearer /, '') ?? '');
      if (grant === undefined) return { known: false };
      if (Date.now() >= grant.expiresAt) return { known: true, refusal: { status: 401 } };
      const routes = grant.kind === 'oidc' ? OIDC_ROUTES : TOKENLESS_ROUTES;
      if (!routes.includes(request.route) || request.projectId !== ci?.project) {
        return { known: true, refusal: refused(403, 'forbidden') };
      }
      return request.route === 'snapCreateBuild' && !isGranted(grant, fieldsOf(request.body))
        ? { known: true, refusal: refused(403, 'snap_ci_token_mismatch') }
        : { known: true };
    },
  };
}
