/**
 * A fake Probara API over real HTTP (127.0.0.1, ephemeral port) for end-to-end tests of the
 * adapters (the CLI, the Playwright reporter).
 *
 * It implements the routes core calls: reports, run creation, run close, the stage and commit of
 * result attachments, the case keys of a run (from the cases a run was seeded with), and the Gherkin
 * sync of a project (the outcome of each scenario: created, unchanged or updated; never an archive
 * or a move, which need the server's scope and content-hash rules). It keeps runs and automation keys in memory, logs every request in arrival
 * order, and answers scripted failures (status, body, headers such as `Retry-After`) by route. Like
 * the server, it refuses a run creation without `caseUlids`, `planUlid`, `plan` or
 * `automated: true`, leaves an entry whose case id belongs to another project unmatched
 * (`invalid_display_id`), refuses with 422 a body the server refuses (see `report-contract.ts`:
 * strict fields, limits, per-report totals, both forms of a run reference) and a commit whose
 * `stepIndex` names no step of its result, and answers `warnings` for the case fields it cannot
 * resolve. Like the server, it groups the reports that create a run and whose source names a
 * GitHub Actions run (`provider: github_actions`, `repository`, `ciRunId`, `ciRunAttempt` 1 when
 * left out) into one run per attempt, takes a report of no results that closes its run, opens a group
 * again for a later report when a report closed it, and refuses one with 409 `ci_run_closed` when
 * `POST /runs/<ulid>/close` did. It implements the Probara Snap
 * ingest too (build creation by nonce and shard, verified uploads, shard and build finalize, the
 * exchange of a GitHub Actions identity for a temporary token (`snapCi`), the 409 `missingFiles` of a file it does not hold and the screenshot allowance). It answers the
 * stability policy and the known tests each project was given (`stability`), a page at a time; a
 * project without any does not use quarantine and knows no test. With `members`, it assigns the failed results of a report to the members its
 * `options.assignFailedTo` names, in turn, and counts the others in a warning, like the server. It
 * lists the built-in result statuses and those of `statuses`, refuses with 422 a report with any
 * other, and warns about a hidden one.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  CommitAttachmentsRequest,
  CreateRunRequest,
  GherkinSyncCaseOutcome,
  GherkinSyncRequest,
  GherkinSyncResponse,
  ReportRequest,
  ReportResponse,
  ResultStatusEntry,
  StabilityKnownTest,
  StabilityPolicyPage,
  StabilityPolicyRequest,
  StagedAttachment,
} from '@probara/core';
import { branchMatches, branchPatternProblem } from './branch-patterns.js';
import { caseFieldWarnings, countSteps, createRunIssues, reportIssues } from './report-contract.js';
import {
  createSnapCiTokens,
  FAKE_GITHUB_REQUEST_TOKEN,
  githubOidcEnv,
  type FakeSnapJob,
  type FakeSnapCi,
} from './snap-ci-tokens.js';
import {
  pngSizeOf,
  SNAP_SHA256,
  snapBuildNameOf,
  snapChargeOf,
  snapFileProblem,
  snapFileType,
  snapIdentityOf,
  snapScreenshotProblem,
} from './snap-contract.js';

export { pullRequestJobEnv } from './fork-job.js';
export { FAKE_GITHUB_REQUEST_TOKEN, githubOidcEnv, type FakeSnapCi, type FakeSnapJob };

export type FakeRoute =
  | 'report'
  | 'createRun'
  | 'closeRun'
  | 'stage'
  | 'commit'
  | 'caseKeys'
  | 'gherkinSync'
  | 'stabilityPolicy'
  | 'knownTests'
  | 'resultStatuses'
  | 'forkCredential'
  | 'snapCreateBuild'
  | 'snapGetBuild'
  | 'snapListBuilds'
  | 'snapReferenceBuild'
  | 'snapUploadFile'
  | 'snapFinalizeShard'
  | 'snapFinalizeBuild'
  | 'snapFinalizeBuildByNonce'
  | 'snapSettings'
  | 'snapListDiffs'
  | 'snapImage'
  | 'snapScreenshotFile'
  | 'snapMask'
  | 'snapOidcToken'
  | 'snapTokenlessToken'
  | 'githubOidcToken'
  | 'errorEnvelope';

/** The body of a Snap file upload (`PUT .../snap/builds/{buildUlid}/files/{sha256}`), as it arrived. */
export interface FakeSnapUpload {
  /** The `Content-Type` header. */
  type: string;
  /** The `Content-Length` header, when the request had one. */
  contentLength?: number;
  size: number;
  /** The SHA-256 of the body, in hex: whether the bytes arrived intact. */
  sha256: string;
  /** The width and the height its PNG header declares, as Probara reads them; none for another body. */
  width?: number;
  height?: number;
}

/** A Snap build the fake holds, with the screenshots its finalized shards recorded. */
export interface FakeSnapBuild {
  ulid: string;
  number: number;
  projectId: string;
  name: string;
  /** The options of the build the creating request sent, besides the ones below. */
  options: FakeSnapBuildOptions;
  /** Whether its screenshots are the reference of others: {@link FakeProbara.concludeSnapBuild} says so. */
  type: 'reference' | null;
  commit: string;
  branch: string;
  baseBranch: string | null;
  pullRequestNumber: number | null;
  ciProvider: string | null;
  ciNonce: string | null;
  shardTotal: number | null;
  runUlid: string | null;
  /** The commits Probara picks the baseline among, as the creating request sent them. */
  parentCommits: string[] | null;
  jobStatus: 'pending' | 'progress' | 'complete' | 'error' | 'expired';
  errorCode: 'screenshot_limit_reached' | 'diff_failed' | null;
  conclusion: 'no-changes' | 'changes-detected' | null;
  reviewStatus: 'accepted' | 'rejected' | null;
  /** The ULID of the build it was compared with: {@link FakeProbara.concludeSnapBuild} says so. */
  base: string | null;
  /** The screenshots of the build by comparison status, once compared. */
  diffCounts: FakeSnapDiffCounts;
  /** The shards of the build, in creation order; `screenshots` once finalized. */
  shards: {
    ulid: string;
    index: number | null;
    screenshots?: unknown[];
    testReport?: unknown;
  }[];
  /** The screenshots of every finalized shard, in arrival order. */
  screenshots: Record<string, unknown>[];
}

/** What a Snap build is besides its commit; a field the request left out holds Probara's default. */
export interface FakeSnapBuildOptions {
  headCommit: string | null;
  commitDetails: unknown;
  ciRunId: string | null;
  ciRunAttempt: number | null;
  mode: string;
  subset: boolean;
  skipped: boolean;
  referenceBranch: string | null;
  referenceCommit: string | null;
  mergeQueuePullRequestNumbers: readonly number[];
}

/** How a screenshot of a Snap build compared: by its name, with the baseline and the mask it has. */
export interface FakeSnapComparison {
  name: string;
  /** The kind of the screenshot of the build it compares. Defaults to `image`. */
  kind?: 'image' | 'text' | 'aria' | 'failure';
  status: 'added' | 'removed' | 'unchanged' | 'changed';
  base?: Uint8Array;
  mask?: Uint8Array;
}

/** How many screenshots of a Snap build compared to each status. */
export interface FakeSnapDiffCounts {
  pending: number;
  added: number;
  removed: number;
  unchanged: number;
  changed: number;
  error: number;
  skipped: number;
  failure: number;
  'retried-failure': number;
}

/** Where {@link FakeProbara.concludeSnapBuild} moves a build, as Probara's comparison would. */
export interface FakeSnapConclusion {
  jobStatus: 'progress' | 'complete' | 'error' | 'expired';
  type?: 'reference';
  conclusion?: 'no-changes' | 'changes-detected' | null;
  reviewStatus?: 'accepted' | 'rejected' | null;
  diffCounts?: Partial<FakeSnapDiffCounts>;
  errorCode?: 'screenshot_limit_reached' | 'diff_failed' | null;
  /** The ULID of the build it was compared with. */
  base?: string;
}

/** An answer the fake sends instead of its normal one. */
export interface FakeReply {
  status: number;
  /** Defaults to `{ error: { code, message } }` with a code that fits the status. */
  body?: unknown;
  headers?: Record<string, string>;
}

/** A file of a stage request (multipart `file` part). */
export interface FakeStagedFile {
  name: string;
  type: string;
  size: number;
  /** The SHA-256 of the content, in hex: whether the bytes arrived intact. */
  sha256: string;
}

/** An envelope sent to the error ingest (`POST /api/v1/public/errors/envelope`). */
export interface FakeEnvelope {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: Record<string, unknown> }[];
}

export interface FakeRequest {
  /** `unknown` for a route the fake does not implement (answered 404). */
  route: FakeRoute | 'unknown';
  method: string;
  path: string;
  /** Lowercase header names. */
  headers: Readonly<Record<string, string>>;
  /** The JSON body, the staged files of a stage request, or `undefined`. */
  body: unknown;
  projectId?: string | undefined;
  runUlid?: string | undefined;
  resultUlid?: string | undefined;
  buildUlid?: string | undefined;
  shardUlid?: string | undefined;
  /** The digest a Snap file upload names in its path. */
  sha256?: string | undefined;
  /** The query string of a Snap build list, with its `?`. */
  search?: string | undefined;
}

/** A case of a run, as `GET /runs/{runUlid}/case-keys` answers it. */
export interface FakeRunCase {
  caseDisplayId: string;
  automationKey: string | null;
  /** The parameters the case declares; the route answers them by name and value. */
  parameters?: Readonly<Record<string, string>> | undefined;
}

export interface FakeRun {
  ulid: string;
  displayId: string;
  projectId: string;
  name: string;
  state: 'open' | 'closed';
  source?: unknown;
  /** The body that created it: a report's `run`, or the body of `POST /runs`. */
  created?: unknown;
  /** Result ULIDs recorded in the run, in order. */
  results: string[];
  /** The cases of the run the case keys route answers: those it was seeded with. */
  cases: FakeRunCase[];
}

export interface FailOptions {
  /** The first request of the route (1-based, retries included) that fails. Defaults to 1. */
  from?: number;
  /** How many requests fail from there. Defaults to every later one. */
  times?: number;
}

/** A run case a report assigned (`options.assignFailedTo`): the case by its key or display id. */
export interface FakeAssignment {
  runUlid: string;
  automationKey?: string;
  caseDisplayId?: string;
  /** The member's email, lowercased like the server compares it. */
  email: string;
}

/** A case a report created, with the `case` of the entry that created it. */
export interface FakeCase {
  projectId: string;
  automationKey: string;
  title?: string | undefined;
  case?: unknown;
}

export interface FakeProbara {
  /** Such as `http://127.0.0.1:53123`: pass it as `PROBARA_BASE_URL` or `--base-url`. */
  readonly baseUrl: string;
  /** The `ACTIONS_ID_TOKEN_REQUEST_URL` of a job with `id-token: write`; its token is {@link FAKE_GITHUB_REQUEST_TOKEN}. */
  readonly githubOidcUrl: string;
  /** Every request, in arrival order. */
  readonly requests: readonly FakeRequest[];
  /** The requests of one route, in arrival order. */
  requestsTo(route: FakeRoute): FakeRequest[];
  /** The bodies of the report requests, in arrival order. */
  reports(): ReportRequest[];
  /** The bodies of the Gherkin sync requests, in arrival order. */
  gherkinSyncs(): GherkinSyncRequest[];
  /** The files of every stage request, in arrival order. */
  stagedFiles(): FakeStagedFile[];
  /** A run the fake knows, by ULID. */
  run(ulid: string): FakeRun | undefined;
  /** Runs the fake created or was seeded with, in creation order. */
  runs(): FakeRun[];
  /** The cases the reports created, in creation order. */
  createdCases(): FakeCase[];
  /**
   * What a project answers a CI job about its tests: a policy (the fields left out keep their
   * defaults: quarantine on, no quarantined test, no repeats) and the tests it knows, `pageSize` at
   * a time (100 by default).
   */
  setStability(projectId: string, stability: FakeStability): void;
  /**
   * Makes the project accept the reports of forks: a job gets the credential `probara_fork_<code>`,
   * which reads the stability of that project and sends its reports, and nothing else. Any other
   * exchange answers 404.
   */
  acceptForks(projectId: string): void;
  /** The run cases the reports assigned with `options.assignFailedTo`, in order. */
  assignments(): FakeAssignment[];
  /**
   * Adds a run (open by default) as if it had been created before, with `cases` for the case keys
   * route; returns its ULID.
   */
  seedRun(options?: {
    projectId?: string;
    state?: 'open' | 'closed';
    ulid?: string;
    cases?: readonly FakeRunCase[];
  }): string;
  /** The Snap builds, in creation order. */
  snapBuilds(): FakeSnapBuild[];
  /** The digests of the Snap files the fake holds, in upload order. */
  snapFiles(): string[];
  /** Drops a Snap file, like the sweep of a file no screenshot references. */
  forgetSnapFile(sha256: string): void;
  /**
   * Moves a Snap build to where Probara's comparison and review take it: complete with its
   * conclusion and review status, an error, or expired. Throws for a build the fake does not hold.
   */
  concludeSnapBuild(ulid: string, conclusion: FakeSnapConclusion): void;
  /** Says how the screenshots of a Snap build compared. Without it, each one is `added`. */
  compareSnapBuild(ulid: string, comparisons: readonly FakeSnapComparison[]): void;
  /** Answers requests of `route` with `reply` (see {@link FailOptions}). */
  fail(route: FakeRoute, reply: FakeReply, options?: FailOptions): void;
  close(): Promise<void>;
}

type PolicyQuarantinedTest = StabilityPolicyPage['quarantined'][number];

export type FakeQuarantinedTest = Omit<PolicyQuarantinedTest, 'parameterNames'> & {
  parameterNames?: string[];
  repository?: string;
};

/** The stability of the tests of a project, as {@link FakeProbara.setStability} takes it. */
export interface FakeStability {
  quarantineEnabled?: boolean;
  /**
   * With a `repository`, a test is quarantined for the results of that repository alone. The names of
   * the parameters are those its combinations have, unless given.
   */
  quarantined?: readonly FakeQuarantinedTest[];
  repeatNewTests?: Partial<StabilityPolicyPage['repeatNewTests']>;
  knownTests?: readonly StabilityKnownTest[];
  pageSize?: number;
}

/** How the server repeats new tests once a project turns it on. */
/** What Probara says of the combinations of a test, exceptions only when every other one is in. */
function withCombinations(test: Omit<FakeQuarantinedTest, 'repository'>): PolicyQuarantinedTest {
  const { parameterNames, exceptParameters = [], ...rest } = test;
  const combinations = test.parameters === null ? exceptParameters : [test.parameters];
  return {
    ...rest,
    parameterNames: parameterNames ?? [...new Set(combinations.flatMap(Object.keys))],
    ...(test.parameters === null ? { exceptParameters } : {}),
  };
}

const REPEAT_DEFAULTS: StabilityPolicyPage['repeatNewTests'] = {
  enabled: false,
  failOnFlaky: false,
  steps: [
    { underMs: 5000, repeats: 10 },
    { underMs: 10_000, repeats: 5 },
    { underMs: 30_000, repeats: 3 },
    { underMs: 300_000, repeats: 2 },
  ],
  faultyMinTests: 30,
  faultyPercent: 30,
};

/** A result status the organization added, as {@link FakeProbaraOptions.statuses} takes it. */
export type FakeResultStatus = Pick<ResultStatusEntry, 'slug' | 'outcome'> &
  Partial<ResultStatusEntry>;

const BUILT_IN_STATUSES: readonly FakeResultStatus[] = [
  { slug: 'passed', outcome: 'success', builtIn: true },
  { slug: 'failed', outcome: 'failure', builtIn: true },
  { slug: 'skipped', outcome: 'none', builtIn: true },
  { slug: 'blocked', outcome: 'failure', builtIn: true },
  { slug: 'invalid', outcome: 'failure', builtIn: true },
];

/** The statuses of the entries of a report and of their steps, at every level. */
function statusesOf(items: readonly { status: string; steps?: unknown }[]): string[] {
  return items.flatMap(({ status, steps }) => [
    status,
    ...statusesOf((steps ?? []) as { status: string; steps?: unknown }[]),
  ]);
}

export interface FakeProbaraOptions {
  /** The result statuses of the organization besides the built-in ones; visible unless they say. */
  statuses?: readonly FakeResultStatus[];
  /** The token every request must carry as `Authorization: Bearer <token>` (401 otherwise). */
  token?: string;
  /** Custom field titles a created case may set by name, besides the system fields. */
  customFields?: readonly string[];
  /**
   * Emails of the members `options.assignFailedTo` may name: any other is counted in the first
   * warning of the report. Without it, every email names a member.
   */
  members?: readonly string[];
  /**
   * The Snap screenshots the plan still allows this month: a shard that does not fit is refused
   * with 409 `snap_screenshot_limit_reached`. Without it, every shard fits.
   */
  snapScreenshotAllowance?: number;
  /** The base branch the Snap settings of every project name; none without it. */
  snapDefaultBaseBranch?: string;
  /** How the project of the repository lets its CI in without a token; refused without it. */
  snapCi?: FakeSnapCi;
}

/** A scenario a sync stored: its case, and the content its steps, Background and Examples hold. */
interface SyncedScenario {
  caseUlid: string;
  caseDisplayId: string;
  content: string;
}

interface Script {
  reply: FakeReply;
  from: number;
  until: number;
}

/** What the credential of a fork may call. */
const FORK_ROUTES: ReadonlySet<FakeRoute> = new Set(['report', 'stabilityPolicy', 'knownTests']);

const DEFAULT_CODES: Readonly<Record<number, string>> = {
  400: 'validation_failed',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'file_too_large',
  422: 'validation_failed',
  429: 'too_many_requests',
};

/** The server's 422 message for a create-run body without cases, plan or `automated: true`. */
const CASES_REQUIRED =
  'caseUlids is required unless planUlid or plan is supplied or automated is true';
/** The most warnings a report answers. */
const MAX_WARNINGS = 20;
/** Cases per page of the case keys route: its default and its most. */
const DEFAULT_CASE_KEYS_PAGE = 50;
const MAX_CASE_KEYS_PAGE = 200;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const SNAP_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_SNAP_NONCE_LENGTH = 200;
const MAX_SNAP_ITEMS = 5000;
const MAX_SNAP_PARENT_COMMITS = 300;
function refusedSnap(message: string, details?: unknown): FakeReply {
  return {
    status: 422,
    body: {
      error: { code: 'validation_failed', message, ...(details === undefined ? {} : { details }) },
    },
  };
}

/** The options of a build creation, with Probara's defaults for the ones left out. */
function snapOptionsOf(body: Readonly<Record<string, unknown>>): FakeSnapBuildOptions {
  const textOf = (name: string) => (typeof body[name] === 'string' ? body[name] : null);
  const queue = body['mergeQueuePullRequestNumbers'];
  return {
    headCommit: textOf('headCommit'),
    commitDetails: body['commitDetails'] ?? null,
    ciRunId: textOf('ciRunId'),
    ciRunAttempt: typeof body['ciRunAttempt'] === 'number' ? body['ciRunAttempt'] : null,
    mode: textOf('mode') ?? 'ci',
    subset: body['subset'] === true,
    skipped: body['skipped'] === true,
    referenceBranch: textOf('referenceBranch'),
    referenceCommit: textOf('referenceCommit'),
    mergeQueuePullRequestNumbers: Array.isArray(queue) ? (queue as number[]) : [],
  };
}

type SnapJoin = FakeSnapBuildOptions & { commit: string; 'shard.total': number | null };

/** The refusal of a job that sends other options than the build of its nonce holds, as Probara words it. */
function snapJoinRefusal(stored: SnapJoin, requested: SnapJoin): FakeReply | undefined {
  const shared = [
    'commit',
    'skipped',
    'shard.total',
    'headCommit',
    'mode',
    'subset',
    'referenceBranch',
    'referenceCommit',
    'mergeQueuePullRequestNumbers',
  ] as const;
  const valueOf = (options: SnapJoin, field: (typeof shared)[number]) => {
    const value = options[field];
    return typeof value === 'object' && value !== null ? value.join(',') : value;
  };
  const field = shared.find((name) => valueOf(stored, name) !== valueOf(requested, name));
  return field === undefined
    ? undefined
    : snapConflict(
        `a build with this name and CI nonce exists with another ${field}: every job of a build sends the same options`,
        { field, stored: valueOf(stored, field), requested: valueOf(requested, field) },
      );
}

function snapConflict(message: string, details?: unknown): FakeReply {
  return {
    status: 409,
    body: { error: { code: 'conflict', message, ...(details === undefined ? {} : { details }) } },
  };
}

/** The prefix of the cursors of the case keys route: `ulidOf(CURSOR, offset)`. */
const CURSOR = 'CK';

/** A valid ULID made of a prefix (Crockford letters: no I, L, O or U) and a counter. */
function ulidOf(prefix: string, index: number): string {
  return `01K${prefix}${String(index).padStart(23 - prefix.length, '0')}`;
}

function errorBody(status: number, message: string): unknown {
  const code = DEFAULT_CODES[status] ?? (status >= 500 ? 'internal_error' : 'validation_failed');
  return { error: { code, message } };
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function send(response: ServerResponse, reply: FakeReply): void {
  const body = JSON.stringify(reply.body ?? errorBody(reply.status, 'Scripted failure'));
  response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
  response.end(body);
}

async function stagedFilesOf(raw: Buffer, contentType: string): Promise<FakeStagedFile[]> {
  const response = new Response(new Uint8Array(raw), { headers: { 'content-type': contentType } });
  // Deprecated for untrusted servers; here it only reads what core's own FormData wrote.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const form = await response.formData();
  const files = form.getAll('file').filter((part) => typeof part !== 'string');
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
      sha256: createHash('sha256')
        .update(new Uint8Array(await file.arrayBuffer()))
        .digest('hex'),
    })),
  );
}

/** Starts a fake Probara on an ephemeral port of 127.0.0.1. */
export async function startFakeProbara(options: FakeProbaraOptions = {}): Promise<FakeProbara> {
  const requests: FakeRequest[] = [];
  const scripts = new Map<FakeRoute, Script[]>();
  const counts = new Map<FakeRoute, number>();
  const runs = new Map<string, FakeRun>();
  /** The run of each GitHub Actions run attempt, by project, repository, run id and attempt. */
  const ciRuns = new Map<string, FakeRun>();
  /** The runs a report closed, not a person: a later report of their workflow run opens them again. */
  const closedByReport = new Set<string>();
  /** Automation keys of existing cases, per project. */
  const cases = new Map<string, Set<string>>();
  let runCount = 0;
  let resultCount = 0;
  let uploadCount = 0;
  const stability = new Map<string, FakeStability>();
  const forkProjects = new Set<string>();
  let caseCount = 0;
  let refCount = 0;
  const createdCases: FakeCase[] = [];
  const assignments: FakeAssignment[] = [];
  /** The steps each recorded result carries, by result ULID: what a `stepIndex` may name. */
  const stepCounts = new Map<string, number>();
  /** The scenarios each project's Gherkin syncs created, by automation key. */
  const syncedScenarios = new Map<string, Map<string, SyncedScenario>>();
  let syncCaseCount = 0;
  const snapBuilds: FakeSnapBuild[] = [];
  const snapFiles = new Set<string>();
  let snapShardCount = 0;
  const snapContents = new Map<string, Uint8Array>();
  const snapTypes = new Map<string, string>();
  const snapImages = new Map<string, Uint8Array>();
  const snapComparisons = new Map<string, readonly FakeSnapComparison[]>();
  let snapCharged = 0;
  let address = '';
  const ciTokens = createSnapCiTokens(options.snapCi);

  function snapBuildReply(build: FakeSnapBuild) {
    const { shards, screenshots, projectId } = build;
    const base = snapBuilds.find(({ ulid }) => ulid === build.base);
    return {
      ulid: build.ulid,
      number: build.number,
      name: build.name,
      commit: build.commit,
      branch: build.branch,
      baseBranch: build.baseBranch,
      pullRequestNumber: build.pullRequestNumber,
      jobStatus: build.jobStatus,
      errorCode: build.errorCode,
      type: build.options.skipped ? 'skipped' : build.type,
      mode: build.options.mode,
      subset: build.options.subset,
      headCommit: build.options.headCommit,
      conclusion: build.conclusion,
      reviewStatus: build.reviewStatus,
      base:
        base === undefined
          ? null
          : { ulid: base.ulid, number: base.number, commit: base.commit, branch: base.branch },
      shardTotal: build.shardTotal,
      runUlid: build.runUlid,
      shardsFinalized: shards.filter((shard) => shard.screenshots !== undefined).length,
      screenshotCount: screenshots.filter(({ parentName }) => parentName === undefined).length,
      diffCounts: { ...build.diffCounts },
      url: `${address}/projects/${encodeURIComponent(projectId)}/snap/${build.ulid}`,
      createdAt: 1_790_000_000_000,
      finalizedAt:
        build.jobStatus === 'progress' || build.jobStatus === 'complete' ? 1_790_000_060_000 : null,
    };
  }

  /**
   * The builds of a project that match the filters of `query` (`name`, `branch`, `commit`,
   * `ciNonce`, `runUlid`, `mode`, `type`, `status` for complete ones), newest first, a page at a time (`page`, `pageSize`) with the `total`, and
   * the `ciNonce` each was created with.
   */
  function listSnapBuilds(projectId: string, query: URLSearchParams): FakeReply {
    const filters = ['name', 'branch', 'ciNonce', 'runUlid'] as const;
    const commit = query.get('commit');
    const page = Number(query.get('page') ?? '1');
    const pageSize = Number(query.get('pageSize') ?? '50');
    if (!Number.isInteger(page) || page < 1) return refusedSnap('page: Invalid');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
      return refusedSnap('pageSize: Invalid');
    }
    const matching = snapBuilds
      .filter((build) => build.projectId === projectId)
      .filter(
        (build) =>
          commit === null || build.commit === commit || build.options.headCommit === commit,
      )
      .filter((build) =>
        filters.every((filter) => {
          const value = query.get(filter);
          return value === null || build[filter] === value;
        }),
      )

      .filter(
        ({ type, options: { mode } }) =>
          [null, mode].includes(query.get('mode')) && (query.get('type') ?? type) === type,
      )
      .filter(
        ({ conclusion }) =>
          !query.has('status') ||
          (query.get('status') ?? '').split(',').includes(String(conclusion)),
      )
      .reverse();
    const items = matching
      .slice((page - 1) * pageSize, page * pageSize)
      .map((build) => ({ ...snapBuildReply(build), ciNonce: build.ciNonce }));
    return { status: 200, body: { items, page, pageSize, total: matching.length } };
  }

  /** The newest build that can be the baseline of a branch: complete, not a subset, and approved. */
  function snapReferenceBuild(projectId: string, query: URLSearchParams): FakeReply {
    const mode = query.get('mode') ?? 'ci';
    if (mode !== 'ci' && mode !== 'monitoring') return refusedSnap('mode: Invalid');
    const asked = query.get('branch')?.trim();
    const problem = asked === undefined ? undefined : branchPatternProblem(asked);
    if (problem !== undefined) return refusedSnap(`branch: ${problem}`);
    const baseBranch = mode === 'ci' ? (options.snapDefaultBaseBranch ?? 'main') : undefined;
    const branch = asked ?? baseBranch;
    const build = snapBuilds.findLast(
      (candidate) =>
        candidate.projectId === projectId &&
        candidate.name === (query.get('name') ?? 'default') &&
        candidate.options.mode === mode &&
        candidate.jobStatus === 'complete' &&
        !candidate.options.subset &&
        candidate.reviewStatus !== 'rejected' &&
        (candidate.type === 'reference' || candidate.reviewStatus === 'accepted') &&
        (branch === undefined || branchMatches(branch, candidate.branch)),
    );
    return build === undefined
      ? { status: 404, body: errorBody(404, 'no build of this name can be a baseline there') }
      : { status: 200, body: snapBuildReply(build) };
  }

  function snapBuildOf(projectId: string, ulid: string): FakeSnapBuild | undefined {
    return snapBuilds.find((build) => build.projectId === projectId && build.ulid === ulid);
  }

  function createSnapBuild(projectId: string, raw: unknown): FakeReply {
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const { commit, branch, files, ciNonce, shard, runUlid, parentCommits } = body;
    const name = snapBuildNameOf(body['name'] ?? 'default');
    if (typeof commit !== 'string' || !SNAP_COMMIT.test(commit)) {
      return refusedSnap('commit: must be a full lowercase SHA');
    }
    if (typeof branch !== 'string' || branch === '') return refusedSnap('branch: Required');
    if (name === undefined) return refusedSnap('name: Invalid');
    if (!Array.isArray(files) || files.length > MAX_SNAP_ITEMS)
      return refusedSnap('files: Invalid');
    const declared = files.map((file) => (file as { sha256?: unknown } | null)?.sha256);
    if (!declared.every((digest) => typeof digest === 'string' && SNAP_SHA256.test(digest))) {
      return refusedSnap('files: every file needs a sha256');
    }
    if (
      parentCommits !== undefined &&
      (!Array.isArray(parentCommits) ||
        parentCommits.length > MAX_SNAP_PARENT_COMMITS ||
        !parentCommits.every((sha) => typeof sha === 'string' && SNAP_COMMIT.test(sha)))
    ) {
      return refusedSnap('parentCommits: at most 300 full lowercase SHAs');
    }
    if (runUlid !== undefined && (typeof runUlid !== 'string' || !runs.has(runUlid))) {
      return refusedSnap('runUlid: not a run of this project');
    }
    const requested = snapOptionsOf(body);
    if (requested.skipped && files.length > 0) {
      return refusedSnap('files: a skipped build takes no screenshots');
    }
    const { index, total } = (shard ?? {}) as { index?: unknown; total?: unknown };
    if (shard !== undefined) {
      if (typeof ciNonce !== 'string') return refusedSnap('shard: requires ciNonce');
      if (!Number.isInteger(index) || !Number.isInteger(total) || (index as number) < 0) {
        return refusedSnap('shard: Invalid');
      }
      if ((total as number) < 1 || (index as number) >= (total as number)) {
        return refusedSnap('shard.index: must be less than shard.total');
      }
    }
    const inShards = shard !== undefined && !requested.skipped;
    const shardIndex = inShards ? (index as number) : null;
    const shardTotal = inShards ? (total as number) : null;
    let build =
      typeof ciNonce === 'string'
        ? snapBuilds.find(
            (candidate) =>
              candidate.projectId === projectId &&
              candidate.name === name &&
              candidate.ciNonce === ciNonce,
          )
        : undefined;
    if (build !== undefined) {
      if (build.jobStatus !== 'pending' && !(build.options.skipped && requested.skipped)) {
        return snapConflict(`snap build is ${build.jobStatus} and takes no more uploads`, {
          jobStatus: build.jobStatus,
        });
      }
      const refusal = snapJoinRefusal(
        { commit: build.commit, 'shard.total': build.shardTotal, ...build.options },
        { commit, 'shard.total': shardTotal, ...requested },
      );
      if (refusal !== undefined) return refusal;
    } else {
      build = {
        ulid: ulidOf('SB', snapBuilds.length + 1),
        number: snapBuilds.filter((other) => other.projectId === projectId).length + 1,
        projectId,
        name,
        options: requested,
        commit,
        branch,
        baseBranch: typeof body['baseBranch'] === 'string' ? body['baseBranch'] : null,
        pullRequestNumber:
          typeof body['pullRequestNumber'] === 'number' ? body['pullRequestNumber'] : null,
        ciProvider: typeof body['ciProvider'] === 'string' ? body['ciProvider'] : null,
        ciNonce: typeof ciNonce === 'string' ? ciNonce : null,
        shardTotal,
        runUlid: typeof runUlid === 'string' ? runUlid : null,
        parentCommits: Array.isArray(parentCommits) ? (parentCommits as string[]) : null,
        type: null,
        jobStatus: requested.skipped ? 'complete' : 'pending',
        errorCode: null,
        conclusion: requested.skipped ? 'no-changes' : null,
        reviewStatus: null,
        base: null,
        diffCounts: {
          pending: 0,
          added: 0,
          removed: 0,
          unchanged: 0,
          changed: 0,
          error: 0,
          skipped: 0,
          failure: 0,
          'retried-failure': 0,
        },
        shards: [],
        screenshots: [],
      };
      snapBuilds.push(build);
    }
    if (requested.skipped) {
      return {
        status: 201,
        body: { build: snapBuildReply(build), shardUlid: null, missingFiles: [] },
      };
    }
    let joined =
      shardIndex === null ? undefined : build.shards.find((entry) => entry.index === shardIndex);
    if (joined?.screenshots !== undefined) {
      return snapConflict('The shard index is already finalized');
    }
    if (joined === undefined) {
      snapShardCount += 1;
      joined = { ulid: ulidOf('SH', snapShardCount), index: shardIndex };
      build.shards.push(joined);
    }
    return {
      status: 201,
      body: {
        build: snapBuildReply(build),
        shardUlid: joined.ulid,
        missingFiles: [...new Set(declared as string[])].filter((digest) => !snapFiles.has(digest)),
      },
    };
  }

  function uploadSnapFile(
    projectId: string,
    buildUlid: string,
    sha256: string,
    upload: FakeSnapUpload,
    raw: Buffer,
  ): FakeReply {
    const build = snapBuildOf(projectId, buildUlid);
    if (build === undefined) return { status: 404 };
    if (build.jobStatus !== 'pending') return snapConflict('The build takes no more uploads');
    const reason = snapFileProblem(raw, upload, sha256);
    if (reason !== undefined) {
      return refusedSnap('The body is not the file the path names', { reason });
    }
    const stored = !snapFiles.has(sha256);
    snapFiles.add(sha256);
    snapContents.set(sha256, raw);
    snapTypes.set(sha256, upload.type);
    return { status: 200, body: { sha256, stored } };
  }

  function finalizeSnapShard(
    projectId: string,
    buildUlid: string,
    shardUlid: string,
    raw: unknown,
  ): FakeReply {
    const build = snapBuildOf(projectId, buildUlid);
    const shard = build?.shards.find((entry) => entry.ulid === shardUlid);
    if (build === undefined || shard === undefined) return { status: 404 };
    const screenshots = (raw as { screenshots?: unknown } | null)?.screenshots;
    if (!Array.isArray(screenshots) || screenshots.length > MAX_SNAP_ITEMS) {
      return refusedSnap('screenshots: must hold at most 5000 screenshots');
    }
    const entries = screenshots as Record<string, unknown>[];
    for (const [index, { name, sha256 }] of entries.entries()) {
      if (typeof name !== 'string' || name === '' || name.length > 255) {
        return refusedSnap(`screenshots[${index}].name: Invalid`);
      }
      if (typeof sha256 !== 'string' || !SNAP_SHA256.test(sha256)) {
        return refusedSnap(`screenshots[${index}].sha256: Invalid`);
      }
      const problem = snapScreenshotProblem(entries[index] as Record<string, unknown>);
      if (problem !== undefined) return refusedSnap(`screenshots[${index}].${problem}: Invalid`);
    }
    if (shard.screenshots !== undefined) {
      return JSON.stringify(shard.screenshots) === JSON.stringify(entries)
        ? { status: 200, body: snapBuildReply(build) }
        : snapConflict('The shard is already finalized with other screenshots');
    }
    if (build.jobStatus !== 'pending') return snapConflict('The build takes no more uploads');
    const missingFiles = [
      ...new Set(entries.flatMap(({ sha256, trace }) => [sha256, trace ?? sha256] as string[])),
    ].filter((digest) => !snapFiles.has(digest));
    if (missingFiles.length > 0) {
      return snapConflict('A screenshot names a file Probara does not hold', { missingFiles });
    }
    const identities = [...build.screenshots, ...entries].map(snapIdentityOf);
    if (new Set(identities).size !== identities.length) {
      return refusedSnap('Two screenshots of the build share one identity');
    }
    const allowance = options.snapScreenshotAllowance;
    if (allowance !== undefined && snapCharged + snapChargeOf(entries) > allowance) {
      build.jobStatus = 'error';
      build.errorCode = 'screenshot_limit_reached';
      return {
        status: 409,
        body: {
          error: {
            code: 'snap_screenshot_limit_reached',
            message: 'The monthly Snap screenshot allowance of the plan is used up',
          },
        },
      };
    }
    snapCharged += snapChargeOf(entries);
    shard.screenshots = entries;
    const { testReport } = raw as { testReport?: unknown };
    if (testReport !== undefined) shard.testReport = testReport;
    build.screenshots.push(...entries);
    const finalized = build.shards.filter((entry) => entry.screenshots !== undefined).length;
    if (build.ciNonce === null || (build.shardTotal !== null && finalized >= build.shardTotal)) {
      build.jobStatus = 'progress';
    }
    return { status: 200, body: snapBuildReply(build) };
  }

  /** The comparisons of a build, one page, with the images a reader of them asks for next. */
  function listSnapDiffs(projectId: string, buildUlid: string, query: URLSearchParams): FakeReply {
    const build = snapBuildOf(projectId, buildUlid);
    if (build === undefined) return { status: 404 };
    const comparisons =
      snapComparisons.get(buildUlid) ??
      build.screenshots.map(({ name, kind }) => ({
        name: name as string,
        kind: (kind ?? 'image') as NonNullable<FakeSnapComparison['kind']>,
        status: 'added' as const,
      }));
    const takenOf = ({ name, kind = 'image' }: FakeSnapComparison) =>
      build.screenshots.find(
        (taken) => taken['name'] === name && (taken['kind'] ?? 'image') === kind,
      );
    const imageOf = (
      side: string,
      index: number,
      bytes: Uint8Array | undefined,
      comparison: FakeSnapComparison,
    ) => {
      if (bytes === undefined) return null;
      const { name, kind = 'image' } = comparison;
      const ulid = `${buildUlid}-${side}${index}`;
      snapImages.set(ulid, bytes);
      const { browser, viewport, colorMode, sha256 } = takenOf(comparison) ?? {};
      const declared = snapTypes.get(String(sha256)) ?? '';
      return {
        ulid,
        buildUlid,
        name,
        kind,
        contentType: snapFileType(Buffer.from(bytes), declared) ?? 'image/png',
        browser: browser ?? null,
        viewport: viewport ?? null,
        colorMode: colorMode ?? null,
      };
    };
    const items = comparisons.map((comparison: FakeSnapComparison, index) => {
      const { status, base, mask } = comparison;
      const bytes = snapContents.get(String(takenOf(comparison)?.['sha256']));
      imageOf('mask', index, mask, comparison);
      return {
        ulid: `${buildUlid}-mask${index}`,
        status,
        maskAvailable: mask !== undefined,
        base: imageOf('base', index, base, comparison),
        compare: status === 'removed' ? null : imageOf('compare', index, bytes, comparison),
      };
    });
    const wanted = query.get('status');
    const kept = items.filter(({ status }) => wanted === null || status === wanted);
    const start = Number(query.get('cursor') ?? '0');
    const end = start + Number(query.get('limit') ?? '50');
    return {
      status: 200,
      body: { items: kept.slice(start, end), nextCursor: end < kept.length ? String(end) : null },
    };
  }

  /** Finalizes a build with a nonce and no shard total, as both finalize routes of a build do. */
  function finalizeExplicitBuild(build: FakeSnapBuild): FakeReply {
    if (build.ciNonce === null || build.shardTotal !== null) {
      return refusedSnap('this build is finalized when its shards are finalized');
    }
    if (build.jobStatus === 'progress') return { status: 200, body: snapBuildReply(build) };
    if (build.jobStatus !== 'pending') {
      return snapConflict(`snap build is ${build.jobStatus} and takes no more uploads`);
    }
    if (!build.shards.some((shard) => shard.screenshots !== undefined)) {
      return snapConflict('finalize at least one shard before finalizing the build');
    }
    build.jobStatus = 'progress';
    return { status: 200, body: snapBuildReply(build) };
  }

  function finalizeSnapBuild(projectId: string, buildUlid: string): FakeReply {
    const build = snapBuildOf(projectId, buildUlid);
    return build === undefined ? { status: 404 } : finalizeExplicitBuild(build);
  }

  function finalizeSnapBuildByNonce(projectId: string, raw: unknown): FakeReply {
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const name = snapBuildNameOf(body['name'] ?? 'default');
    const ciNonce = typeof body['ciNonce'] === 'string' ? body['ciNonce'].trim() : undefined;
    if (name === undefined) return refusedSnap('name: Invalid');
    if (ciNonce === undefined || ciNonce === '' || ciNonce.length > MAX_SNAP_NONCE_LENGTH) {
      return refusedSnap('ciNonce: Invalid');
    }
    const build = snapBuilds.find(
      (candidate) =>
        candidate.projectId === projectId &&
        candidate.name === name &&
        candidate.ciNonce === ciNonce,
    );
    if (build === undefined) {
      return { status: 404, body: errorBody(404, 'no snap build has this name and CI nonce') };
    }
    return finalizeExplicitBuild(build);
  }

  function newRun(projectId: string, name: string, source?: unknown, created?: unknown): FakeRun {
    runCount += 1;
    const run: FakeRun = {
      ulid: ulidOf('RN', runCount),
      displayId: `R-${runCount}`,
      projectId,
      name,
      state: 'open',
      ...(source === undefined ? {} : { source }),
      ...(created === undefined ? {} : { created }),
      results: [],
      cases: [],
    };
    runs.set(run.ulid, run);
    return run;
  }

  function scripted(route: FakeRoute): FakeReply | undefined {
    const number = (counts.get(route) ?? 0) + 1;
    counts.set(route, number);
    return scripts.get(route)?.find((script) => number >= script.from && number < script.until)
      ?.reply;
  }

  function runReply(run: FakeRun) {
    return { ulid: run.ulid, displayId: run.displayId, state: run.state, name: run.name };
  }

  /** The key of the GitHub Actions run attempt a source names, or `undefined`. */
  function ciRunKeyOf(projectId: string, source: unknown): string | undefined {
    if (typeof source !== 'object' || source === null) return undefined;
    const { provider, repository, ciRunId, ciRunAttempt } = source as Record<string, unknown>;
    if (provider !== 'github_actions' || typeof repository !== 'string') return undefined;
    if (typeof ciRunId !== 'string') return undefined;
    const attempt = typeof ciRunAttempt === 'number' ? ciRunAttempt : 1;
    return JSON.stringify([projectId, repository, ciRunId, attempt]);
  }

  /** The page of `items` after `cursor` (a ULID that holds its position). */
  function pageOf<T>(projectId: string, items: readonly T[], cursor: string | null | undefined) {
    const size = stability.get(projectId)?.pageSize ?? 100;
    const start = cursor === null || cursor === undefined ? 0 : Number(cursor.slice(-10));
    const next = start + size;
    return {
      page: items.slice(start, next),
      nextCursor: next < items.length ? ulidOf('PG', next) : null,
    };
  }

  function stabilityPolicy(projectId: string, body: StabilityPolicyRequest): FakeReply {
    const project = stability.get(projectId);
    // The tests of a run the project does not have: only those quarantined by hand, as in Probara.
    const unknownRun = body.runUlid != null && !runs.has(body.runUlid);
    const quarantined = (project?.quarantined ?? []).flatMap(({ repository, ...test }) =>
      (!unknownRun || test.source === 'override') &&
      (repository === undefined || repository === body.repository)
        ? [withCombinations(test)]
        : [],
    );
    const { page, nextCursor } = pageOf(projectId, quarantined, body.cursor);
    const policy: StabilityPolicyPage = {
      quarantineEnabled: project !== undefined && project.quarantineEnabled !== false,
      quarantined: page,
      repeatNewTests: { ...REPEAT_DEFAULTS, ...project?.repeatNewTests },
      nextCursor,
    };
    return { status: 200, body: policy };
  }

  function knownTests(projectId: string, query: URLSearchParams): FakeReply {
    const known = stability.get(projectId)?.knownTests ?? [];
    const { page, nextCursor } = pageOf(projectId, known, query.get('cursor'));
    return { status: 200, body: { items: page, nextCursor } };
  }

  const catalog: ResultStatusEntry[] = [...BUILT_IN_STATUSES, ...(options.statuses ?? [])].map(
    (status) => ({
      name: status.slug,
      icon: 'circle',
      color: 'gray',
      visible: true,
      builtIn: false,
      ...status,
    }),
  );

  function report(projectId: string, body: ReportRequest): FakeReply {
    const [issue] = reportIssues(body);
    if (issue !== undefined) return { status: 422, body: errorBody(422, issue) };
    const used = [...new Set(statusesOf(body.results))];
    const unknown = used.find((slug) => !catalog.some((status) => status.slug === slug));
    if (unknown !== undefined) {
      return { status: 422, body: errorBody(422, `Unknown result status "${unknown}"`) };
    }
    let run: FakeRun;
    if ('ulid' in body.run) {
      const existing = runs.get(body.run.ulid);
      if (existing === undefined) return { status: 404 };
      if (existing.state === 'closed' && !closedByReport.has(existing.ulid)) {
        return { status: 409, body: errorBody(409, 'The run is closed') };
      }
      run = existing;
    } else {
      const key = ciRunKeyOf(projectId, body.run.source);
      const grouped = key === undefined ? undefined : ciRuns.get(key);
      const opensAgain = body.results.length > 0 || body.upload !== undefined;
      if (grouped?.state === 'closed' && !(opensAgain && closedByReport.has(grouped.ulid))) {
        return {
          status: 409,
          body: {
            error: {
              code: 'ci_run_closed',
              message: 'The run of this CI run is closed',
              details: { runUlid: grouped.ulid },
            },
          },
        };
      }
      run = grouped ?? newRun(projectId, body.run.name, body.run.source, body.run);
      if (key !== undefined) ciRuns.set(key, run);
    }
    run.state = 'open';
    closedByReport.delete(run.ulid);
    const warnings = catalog
      .filter(({ slug, visible }) => !visible && used.includes(slug))
      .map(({ slug }) => `The result status "${slug}" is hidden`);
    const keys = cases.get(projectId) ?? new Set<string>();
    cases.set(projectId, keys);
    const createMissing = body.options?.createMissingCases !== false;
    uploadCount += body.upload === undefined ? 0 : 1;
    const response: ReportResponse = {
      run: { ulid: run.ulid, displayId: run.displayId, state: run.state },
      upload: body.upload === undefined ? null : { ulid: ulidOf('UP', uploadCount) },
      results: [],
      summary: { recorded: 0, created: 0, unmatched: 0 },
    };
    for (const entry of body.results) {
      // Like the server: a case id of another project is no id of this one.
      if (entry.caseDisplayId !== undefined && !entry.caseDisplayId.startsWith(`${projectId}-`)) {
        response.results.push({ outcome: 'unmatched', reason: 'invalid_display_id' });
        response.summary.unmatched += 1;
        continue;
      }
      const key = entry.automationKey ?? '';
      const { quarantined = [], knownTests: listed = [] } = stability.get(projectId) ?? {};
      const known =
        entry.caseDisplayId !== undefined ||
        keys.has(key) ||
        [...quarantined, ...listed].some((test) => test.automationKey === key);
      if (!known && !createMissing) {
        response.results.push({ outcome: 'unmatched', reason: 'case_not_found' });
        response.summary.unmatched += 1;
        continue;
      }
      if (!known) {
        keys.add(key);
        caseCount += 1;
        response.summary.created += 1;
        // Only the entry that creates the case applies its `case`.
        createdCases.push({ projectId, automationKey: key, title: entry.title, case: entry.case });
        for (const warning of caseFieldWarnings(entry.case?.fields, options.customFields ?? [])) {
          if (!warnings.includes(warning)) warnings.push(warning);
        }
      }
      if (key !== '' && !run.cases.some((item) => item.automationKey === key)) {
        const listedCase = [...quarantined, ...listed].find((test) => test.automationKey === key);
        run.cases.push({
          caseDisplayId:
            entry.caseDisplayId ??
            listedCase?.caseDisplayId ??
            `${projectId}-${String(100 + caseCount)}`,
          automationKey: key,
        });
      }
      resultCount += 1;
      const resultUlid = ulidOf('RS', resultCount);
      stepCounts.set(resultUlid, countSteps(entry.steps));
      run.results.push(resultUlid);
      response.results.push({
        outcome: 'recorded',
        caseUlid: ulidOf('CS', caseCount),
        resultUlid,
        ...(known ? {} : { created: true as const }),
      });
      response.summary.recorded += 1;
    }
    const assignWarning = assignFailed(run, body, response);
    if (assignWarning !== undefined) warnings.unshift(assignWarning);
    if (body.options?.close === true) {
      run.state = 'closed';
      if (ciRunKeyOf(projectId, run.source) !== undefined) closedByReport.add(run.ulid);
    }
    response.run.state = run.state;
    if (warnings.length > 0) response.warnings = warnings.slice(0, MAX_WARNINGS);
    return { status: 201, body: response };
  }

  /**
   * Assigns each case whose last recorded entry of the report failed, and which has no assignee in
   * the run yet, to the next member of `options.assignFailedTo` (the turn starts again with every
   * report). Returns the warning that counts the emails that match no member.
   */
  function assignFailed(
    run: FakeRun,
    body: ReportRequest,
    response: ReportResponse,
  ): string | undefined {
    const emails = body.options?.assignFailedTo;
    if (emails === undefined) return undefined;
    const distinct = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
    const known = options.members?.map((email) => email.toLowerCase());
    const members = distinct.filter((email) => known === undefined || known.includes(email));
    const unmatched = distinct.length - members.length;
    const lastStatus = new Map<string, { status: string; entry: (typeof body.results)[number] }>();
    body.results.forEach((entry, index) => {
      if (response.results[index]?.outcome !== 'recorded') return;
      const key = entry.caseDisplayId ?? entry.automationKey ?? '';
      lastStatus.set(key, { status: entry.status, entry });
    });
    let turn = 0;
    for (const [key, { status, entry }] of lastStatus) {
      if (status !== 'failed' || members.length === 0) continue;
      const taken = assignments.some(
        (assignment) =>
          assignment.runUlid === run.ulid &&
          (assignment.caseDisplayId ?? assignment.automationKey) === key,
      );
      if (taken) continue;
      assignments.push({
        runUlid: run.ulid,
        ...(entry.caseDisplayId === undefined
          ? { automationKey: entry.automationKey ?? '' }
          : { caseDisplayId: entry.caseDisplayId }),
        email: members[turn % members.length] ?? '',
      });
      turn += 1;
    }
    return unmatched === 0
      ? undefined
      : `assignFailedTo: ${unmatched} of ${distinct.length} emails did not match a member who can be assigned in this project`;
  }

  function createRun(projectId: string, body: CreateRunRequest): FakeReply {
    const [issue] = createRunIssues(body);
    if (issue !== undefined) return { status: 422, body: errorBody(422, issue) };
    // Like the server: a run needs cases, a plan to seed them from, or `automated: true`.
    if (
      body.caseUlids === undefined &&
      body.planUlid === undefined &&
      body.plan === undefined &&
      body.automated !== true
    ) {
      return { status: 422, body: errorBody(422, CASES_REQUIRED) };
    }
    const key = ciRunKeyOf(projectId, body.source);
    const holder = key === undefined ? undefined : ciRuns.get(key);
    if (holder !== undefined) {
      return {
        status: 409,
        body: {
          error: {
            code: 'conflict',
            message: `run ${holder.displayId} already holds this CI run`,
            details: { runUlid: holder.ulid },
          },
        },
      };
    }
    const run = newRun(projectId, body.name, body.source, body);
    if (key !== undefined) ciRuns.set(key, run);
    return { status: 201, body: runReply(run) };
  }

  function closeRun(runUlid: string): FakeReply {
    const run = runs.get(runUlid);
    if (run === undefined) return { status: 404 };
    if (run.state === 'closed') return { status: 409, body: errorBody(409, 'The run is closed') };
    run.state = 'closed';
    return { status: 200, body: runReply(run) };
  }

  function stage(runUlid: string, files: readonly FakeStagedFile[]): FakeReply {
    const run = runs.get(runUlid);
    if (run === undefined) return { status: 404 };
    if (run.state === 'closed') return { status: 409, body: errorBody(409, 'The run is closed') };
    const attachments: StagedAttachment[] = files.map((file) => {
      refCount += 1;
      return {
        ulid: ulidOf('AT', refCount),
        objectKey: `staging/${refCount}`,
        mime: file.type,
        byteSize: file.size,
        originalFilename: file.name,
        disposition: 'attachment',
        thumbKey: null,
        width: null,
        height: null,
      };
    });
    return { status: 200, body: { attachments } };
  }

  /**
   * A Gherkin sync as the server answers it for the scenarios alone: a key already synced is
   * unchanged, or updated when its steps, Background or Examples differ; any other key is created.
   * A dry run answers the same and stores nothing. Two scenarios of one key are refused, like the
   * server refuses them, before anything is stored.
   */
  function gherkinSync(projectId: string, body: GherkinSyncRequest): FakeReply {
    const scenarios = body.features.flatMap((feature) =>
      feature.scenarios.map((scenario) => ({ path: feature.path, scenario })),
    );
    const keys = new Set<string>();
    for (const { scenario } of scenarios) {
      if (keys.has(scenario.automationKey)) {
        return {
          status: 422,
          body: errorBody(
            422,
            `two scenarios share the automation key "${scenario.automationKey}"`,
          ),
        };
      }
      keys.add(scenario.automationKey);
    }

    const dryRun = body.dryRun === true;
    const working = new Map(syncedScenarios.get(projectId) ?? []);
    const summary: GherkinSyncResponse['summary'] = {
      created: 0,
      updated: 0,
      moved: 0,
      restored: 0,
      archived: 0,
      unchanged: 0,
    };
    const cases: GherkinSyncCaseOutcome[] = [];
    for (const { path, scenario } of scenarios) {
      const content = JSON.stringify({
        steps: scenario.steps,
        background: scenario.background ?? null,
        examples: scenario.examples ?? null,
      });
      const known = working.get(scenario.automationKey);
      const action =
        known === undefined ? 'created' : known.content === content ? 'unchanged' : 'updated';
      summary[action] += 1;

      let stored: SyncedScenario | undefined = known;
      if (known === undefined && !dryRun) {
        syncCaseCount += 1;
        stored = {
          caseUlid: ulidOf('GS', syncCaseCount),
          caseDisplayId: `${projectId}-${syncCaseCount}`,
          content,
        };
      }
      if (action === 'updated' && stored !== undefined) {
        stored = { ...stored, content };
      }
      if (stored !== undefined && !dryRun) working.set(scenario.automationKey, stored);
      cases.push({
        action,
        automationKey: scenario.automationKey,
        previousAutomationKey: null,
        caseUlid: known?.caseUlid ?? (dryRun ? null : (stored?.caseUlid ?? null)),
        caseDisplayId: known?.caseDisplayId ?? (dryRun ? null : (stored?.caseDisplayId ?? null)),
        path,
        line: scenario.line,
      });
    }
    if (!dryRun) syncedScenarios.set(projectId, working);
    return { status: 200, body: { dryRun, summary, cases } };
  }

  function commit(resultUlid: string, body: CommitAttachmentsRequest): FakeReply {
    const { attachments } = body;
    if (attachments.length > 20) {
      return { status: 422, body: errorBody(422, 'A result holds at most 20 attachments') };
    }
    const steps = stepCounts.get(resultUlid) ?? 0;
    // Like the server: a `stepIndex` names a reported step of the result, else nothing is written.
    const wrong = attachments.find(
      (item) => typeof item.stepIndex === 'number' && item.stepIndex >= steps,
    );
    if (wrong !== undefined) {
      return {
        status: 422,
        body: errorBody(422, `stepIndex ${String(wrong.stepIndex)} is not a step of this result`),
      };
    }
    return { status: 200, body: { attachments } };
  }

  /**
   * One page of the cases of a run: `limit` (1..200, default 50) from the `cursor` of the previous
   * page, like the server's; the cursor encodes the offset of the next case.
   */
  function caseKeys(runUlid: string, query: URLSearchParams): FakeReply {
    const run = runs.get(runUlid);
    if (run === undefined) return { status: 404, body: errorBody(404, 'Run not found') };
    const limitText = query.get('limit');
    const limit = limitText === null ? DEFAULT_CASE_KEYS_PAGE : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CASE_KEYS_PAGE) {
      return { status: 422, body: errorBody(422, `limit must be an integer from 1 to 200`) };
    }
    const cursor = query.get('cursor');
    if (cursor !== null && !ULID.test(cursor)) {
      return { status: 422, body: errorBody(422, 'cursor is not a ULID') };
    }
    const prefix = `01K${CURSOR}`;
    const offset = cursor?.startsWith(prefix) === true ? Number(cursor.slice(prefix.length)) : 0;
    const items = run.cases.slice(offset, offset + limit);
    const next = offset + limit;
    return {
      status: 200,
      body: {
        items: items.map(({ caseDisplayId, automationKey, parameters }) => ({
          caseDisplayId,
          automationKey,
          parameters: Object.entries(parameters ?? {}).map(([name, value]) => ({ name, value })),
        })),
        nextCursor: next < run.cases.length ? ulidOf(CURSOR, next) : null,
      },
    };
  }

  /** An envelope of the error ingest: its header, and each item's header and JSON payload. */
  function envelopeOf(raw: Buffer): FakeEnvelope {
    const [header = '{}', ...lines] = raw.toString('utf8').split('\n');
    const items: FakeEnvelope['items'] = [];
    for (let index = 0; index + 1 < lines.length; index += 2) {
      items.push({
        header: JSON.parse(lines[index] ?? '{}') as Record<string, unknown>,
        payload: JSON.parse(lines[index + 1] ?? '{}') as Record<string, unknown>,
      });
    }
    return { header: JSON.parse(header) as Record<string, unknown>, items };
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const url = new URL(request.url ?? '/', 'http://fake');
    const path = decodeURIComponent(url.pathname);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers[name] = value;
    }
    const raw = await readBody(request);
    const contentType = headers['content-type'] ?? '';
    const json = (): unknown => JSON.parse(raw.toString('utf8')) as unknown;

    const match = (pattern: RegExp) => pattern.exec(path);
    const reportPath = match(/^\/api\/v1\/projects\/([^/]+)\/reports$/);
    const runsPath = match(/^\/api\/v1\/projects\/([^/]+)\/runs$/);
    const closePath = match(/^\/api\/v1\/runs\/([^/]+)\/close$/);
    const stagePath = match(/^\/api\/v1\/runs\/([^/]+)\/results\/([^/]+)\/attachments:stage$/);
    const commitPath = match(/^\/api\/v1\/runs\/([^/]+)\/results\/([^/]+)\/attachments$/);
    const caseKeysPath = match(/^\/api\/v1\/runs\/([^/]+)\/case-keys$/);
    const policyPath = match(/^\/api\/v1\/projects\/([^/]+)\/stability\/ci-policy$/);
    const knownTestsPath = match(/^\/api\/v1\/projects\/([^/]+)\/stability\/ci-known-tests$/);
    const statusesPath = match(/^\/api\/v1\/projects\/([^/]+)\/result-statuses$/);
    const gherkinSyncPath = match(/^\/api\/v1\/projects\/([^/]+)\/gherkin-sync$/);
    const snapBuildsPath = match(/^\/api\/v1\/projects\/([^/]+)\/snap\/builds$/);
    const snapReferencePath = match(/^\/api\/v1\/projects\/([^/]+)\/snap\/reference-build$/);
    const snapSettingsPath = match(/^\/api\/v1\/projects\/([^/]+)\/snap\/settings$/);
    const snapReadPath = match(
      /^\/api\/v1\/projects\/([^/]+)\/snap\/builds\/([^/:]+)\/(diffs|screenshots\/[^/]+\/(?:image|file)|diffs\/[^/]+\/mask)$/,
    );
    const snapBuildPath = match(/^\/api\/v1\/projects\/([^/]+)\/snap\/builds\/([^/:]+)$/);
    const snapFilePath = match(
      /^\/api\/v1\/projects\/([^/]+)\/snap\/builds\/([^/:]+)\/files\/([^/]+)$/,
    );
    const snapShardPath = match(
      /^\/api\/v1\/projects\/([^/]+)\/snap\/builds\/([^/:]+)\/shards\/([^/:]+):finalize$/,
    );
    const snapFinalizeByNoncePath = match(/^\/api\/v1\/projects\/([^/]+)\/snap\/builds:finalize$/);
    const snapFinalizePath = match(
      /^\/api\/v1\/projects\/([^/]+)\/snap\/builds\/([^/:]+):finalize$/,
    );

    let entry: FakeRequest;
    if (method === 'POST' && reportPath !== null) {
      entry = { route: 'report', method, path, headers, body: json(), projectId: reportPath[1] };
    } else if (method === 'POST' && runsPath !== null) {
      entry = { route: 'createRun', method, path, headers, body: json(), projectId: runsPath[1] };
    } else if (method === 'POST' && closePath !== null) {
      entry = { route: 'closeRun', method, path, headers, body: json(), runUlid: closePath[1] };
    } else if (method === 'POST' && stagePath !== null) {
      entry = {
        route: 'stage',
        method,
        path,
        headers,
        body: await stagedFilesOf(raw, contentType),
        runUlid: stagePath[1],
        resultUlid: stagePath[2],
      };
    } else if (method === 'PATCH' && commitPath !== null) {
      entry = {
        route: 'commit',
        method,
        path,
        headers,
        body: json(),
        runUlid: commitPath[1],
        resultUlid: commitPath[2],
      };
    } else if (method === 'POST' && policyPath !== null) {
      entry = {
        route: 'stabilityPolicy',
        method,
        path,
        headers,
        body: json(),
        projectId: policyPath[1],
      };
    } else if (method === 'POST' && url.pathname === '/api/v1/public/stability/fork-credentials') {
      entry = { route: 'forkCredential', method, path, headers, body: json() };
    } else if (method === 'GET' && knownTestsPath !== null) {
      entry = {
        route: 'knownTests',
        method,
        path,
        headers,
        body: undefined,
        projectId: knownTestsPath[1],
      };
    } else if (method === 'GET' && statusesPath !== null) {
      entry = {
        route: 'resultStatuses',
        method,
        path,
        headers,
        body: undefined,
        projectId: statusesPath[1],
      };
    } else if (method === 'POST' && gherkinSyncPath !== null) {
      entry = {
        route: 'gherkinSync',
        method,
        path,
        headers,
        body: json(),
        projectId: gherkinSyncPath[1],
      };
    } else if (method === 'GET' && snapReadPath !== null) {
      const [, projectId, buildUlid, kind = ''] = snapReadPath;
      const route =
        kind === 'diffs'
          ? 'snapListDiffs'
          : kind.endsWith('/mask')
            ? 'snapMask'
            : kind.endsWith('/file')
              ? 'snapScreenshotFile'
              : 'snapImage';
      entry = {
        route,
        method,
        path,
        headers,
        body: undefined,
        projectId,
        buildUlid,
        search: url.search,
      };
    } else if (method === 'GET' && snapReferencePath !== null) {
      const [, projectId] = snapReferencePath;
      const route = 'snapReferenceBuild';
      entry = { route, method, path, headers, body: undefined, projectId, search: url.search };
    } else if (method === 'GET' && snapSettingsPath !== null) {
      const [, projectId] = snapSettingsPath;
      entry = { route: 'snapSettings', method, path, headers, body: undefined, projectId };
    } else if (method === 'POST' && snapBuildsPath !== null) {
      const [, projectId] = snapBuildsPath;
      entry = { route: 'snapCreateBuild', method, path, headers, body: json(), projectId };
    } else if (method === 'GET' && snapBuildsPath !== null) {
      const [, projectId] = snapBuildsPath;
      entry = {
        route: 'snapListBuilds',
        method,
        path,
        headers,
        body: undefined,
        projectId,
        search: url.search,
      };
    } else if (method === 'GET' && snapBuildPath !== null) {
      const [, projectId, buildUlid] = snapBuildPath;
      entry = {
        route: 'snapGetBuild',
        method,
        path,
        headers,
        body: undefined,
        projectId,
        buildUlid,
      };
    } else if (method === 'PUT' && snapFilePath !== null) {
      const [, projectId, buildUlid, sha256] = snapFilePath;
      const length = headers['content-length'];
      const upload: FakeSnapUpload = {
        type: contentType,
        ...(length === undefined ? {} : { contentLength: Number(length) }),
        size: raw.length,
        sha256: createHash('sha256').update(raw).digest('hex'),
        ...pngSizeOf(raw),
      };
      entry = {
        route: 'snapUploadFile',
        method,
        path,
        headers,
        body: upload,
        projectId,
        buildUlid,
        sha256,
      };
    } else if (method === 'POST' && snapShardPath !== null) {
      const [, projectId, buildUlid, shardUlid] = snapShardPath;
      entry = {
        route: 'snapFinalizeShard',
        method,
        path,
        headers,
        body: json(),
        projectId,
        buildUlid,
        shardUlid,
      };
    } else if (method === 'POST' && snapFinalizeByNoncePath !== null) {
      const [, projectId] = snapFinalizeByNoncePath;
      entry = {
        route: 'snapFinalizeBuildByNonce',
        method,
        path,
        headers,
        body: json(),
        projectId,
      };
    } else if (method === 'POST' && snapFinalizePath !== null) {
      const [, projectId, buildUlid] = snapFinalizePath;
      entry = {
        route: 'snapFinalizeBuild',
        method,
        path,
        headers,
        body: undefined,
        projectId,
        buildUlid,
      };
    } else if (method === 'GET' && path === '/github-oidc') {
      const route = 'githubOidcToken';
      entry = { route, method, path, headers, body: undefined, search: url.search };
    } else if (method === 'POST' && path === '/api/v1/snap/ci-tokens/github-oidc') {
      entry = { route: 'snapOidcToken', method, path, headers, body: json() };
    } else if (method === 'POST' && path === '/api/v1/snap/ci-tokens/github-tokenless') {
      entry = { route: 'snapTokenlessToken', method, path, headers, body: json() };
    } else if (method === 'POST' && path === '/api/v1/public/errors/envelope') {
      entry = { route: 'errorEnvelope', method, path, headers, body: envelopeOf(raw) };
    } else if (method === 'GET' && caseKeysPath !== null) {
      entry = {
        route: 'caseKeys',
        method,
        path,
        headers,
        body: undefined,
        runUlid: caseKeysPath[1],
      };
    } else {
      entry = { route: 'unknown', method, path, headers, body: undefined };
    }
    requests.push(entry);

    if (entry.route === 'unknown') {
      send(response, { status: 404 });
      return;
    }
    if (entry.route === 'errorEnvelope') {
      send(response, scripted(entry.route) ?? { status: 200, body: {} });
      return;
    }
    if (entry.route === 'githubOidcToken') {
      send(response, scripted(entry.route) ?? ciTokens.idToken(headers, url.searchParams));
      return;
    }
    if (entry.route === 'snapOidcToken' || entry.route === 'snapTokenlessToken') {
      const exchanged =
        entry.route === 'snapOidcToken'
          ? () => ciTokens.oidc(entry.body)
          : () => ciTokens.tokenless(entry.body);
      send(response, scripted(entry.route) ?? exchanged());
      return;
    }
    const bearer = headers.authorization?.startsWith('Bearer ') === true;
    const granted = ciTokens.refusalOf(entry);
    if (granted.known && granted.refusal !== undefined) {
      send(response, granted.refusal);
      return;
    }
    const forkProject = [...forkProjects].find(
      (code) => headers.authorization === `Bearer probara_fork_${code}`,
    );
    if (forkProject !== undefined) {
      const allowed = FORK_ROUTES.has(entry.route) && entry.projectId === forkProject;
      if (!allowed) {
        send(response, { status: 403 });
        return;
      }
    } else if (
      !granted.known &&
      entry.route !== 'forkCredential' &&
      ((options.token !== undefined && headers.authorization !== `Bearer ${options.token}`) ||
        (entry.route === 'caseKeys' && !bearer))
    ) {
      send(response, { status: 401 });
      return;
    }
    const failure = scripted(entry.route);
    if (failure !== undefined) {
      send(response, failure);
      return;
    }
    switch (entry.route) {
      case 'report':
        send(response, report(entry.projectId ?? '', entry.body as ReportRequest));
        return;
      case 'createRun':
        send(response, createRun(entry.projectId ?? '', entry.body as CreateRunRequest));
        return;
      case 'closeRun':
        send(response, closeRun(entry.runUlid ?? ''));
        return;
      case 'stage':
        send(response, stage(entry.runUlid ?? '', entry.body as FakeStagedFile[]));
        return;
      case 'commit':
        send(response, commit(entry.resultUlid ?? '', entry.body as CommitAttachmentsRequest));
        return;
      case 'caseKeys':
        send(response, caseKeys(entry.runUlid ?? '', url.searchParams));
        return;
      case 'gherkinSync':
        send(response, gherkinSync(entry.projectId ?? '', entry.body as GherkinSyncRequest));
        return;
      case 'stabilityPolicy':
        send(
          response,
          stabilityPolicy(entry.projectId ?? '', entry.body as StabilityPolicyRequest),
        );
        return;
      case 'forkCredential': {
        const { projectCode } = entry.body as { projectCode?: string };
        send(
          response,
          forkProjects.has(projectCode ?? '')
            ? {
                status: 201,
                body: {
                  token: `probara_fork_${projectCode ?? ''}`,
                  expiresAt: Date.now() + 6 * 60 * 60 * 1000,
                },
              }
            : { status: 404 },
        );
        return;
      }
      case 'knownTests':
        send(response, knownTests(entry.projectId ?? '', url.searchParams));
        return;
      case 'resultStatuses':
        send(response, { status: 200, body: { items: catalog } });
        return;
      case 'snapCreateBuild':
        send(response, createSnapBuild(entry.projectId ?? '', entry.body));
        return;
      case 'snapGetBuild': {
        const build = snapBuildOf(entry.projectId ?? '', entry.buildUlid ?? '');
        send(
          response,
          build === undefined ? { status: 404 } : { status: 200, body: snapBuildReply(build) },
        );
        return;
      }
      case 'snapListBuilds':
        send(response, listSnapBuilds(entry.projectId ?? '', url.searchParams));
        return;
      case 'snapReferenceBuild':
        send(response, snapReferenceBuild(entry.projectId ?? '', url.searchParams));
        return;
      case 'snapUploadFile':
        send(
          response,
          uploadSnapFile(
            entry.projectId ?? '',
            entry.buildUlid ?? '',
            entry.sha256 ?? '',
            entry.body as FakeSnapUpload,
            raw,
          ),
        );
        return;
      case 'snapFinalizeShard':
        send(
          response,
          finalizeSnapShard(
            entry.projectId ?? '',
            entry.buildUlid ?? '',
            entry.shardUlid ?? '',
            entry.body,
          ),
        );
        return;
      case 'snapFinalizeBuild':
        send(response, finalizeSnapBuild(entry.projectId ?? '', entry.buildUlid ?? ''));
        return;
      case 'snapSettings': {
        const chosen = options.snapDefaultBaseBranch ?? null;
        send(response, {
          status: 200,
          body: {
            defaultBaseBranch: chosen,
            autoApprovedBranches: null,
            autoApprovalEnabled: true,
            diff: null,
            effective: {
              defaultBaseBranch: chosen ?? 'main',
              autoApprovedBranches: chosen ?? 'main',
            },
          },
        });
        return;
      }
      case 'snapListDiffs':
        send(
          response,
          listSnapDiffs(entry.projectId ?? '', entry.buildUlid ?? '', url.searchParams),
        );
        return;
      case 'snapImage':
      case 'snapScreenshotFile':
      case 'snapMask': {
        const file = snapImages.get(path.split('/').at(-2) ?? '');
        const type = file === undefined ? undefined : snapFileType(Buffer.from(file), 'text/plain');
        if (type === undefined || (entry.route === 'snapImage' && !type.startsWith('image/'))) {
          send(response, { status: 404 });
          return;
        }
        response.writeHead(200, { 'content-type': type });
        response.end(file);
        return;
      }
      case 'snapFinalizeBuildByNonce':
        send(response, finalizeSnapBuildByNonce(entry.projectId ?? '', entry.body));
        return;
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      send(response, { status: 500, body: errorBody(500, String(error)) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  address = `http://127.0.0.1:${port}`;

  return {
    baseUrl: address,
    githubOidcUrl: `${address}/github-oidc?job=1`,
    requests,
    requestsTo: (route) => requests.filter((request) => request.route === route),
    reports: () =>
      requests
        .filter((request) => request.route === 'report')
        .map((request) => request.body as ReportRequest),
    gherkinSyncs: () =>
      requests
        .filter((request) => request.route === 'gherkinSync')
        .map((request) => request.body as GherkinSyncRequest),
    stagedFiles: () =>
      requests
        .filter((request) => request.route === 'stage')
        .flatMap((request) => request.body as FakeStagedFile[]),
    run: (ulid) => runs.get(ulid),
    createdCases: () => [...createdCases],
    acceptForks(projectId) {
      forkProjects.add(projectId);
    },
    setStability(projectId, project) {
      stability.set(projectId, project);
    },
    assignments: () => [...assignments],
    runs: () => [...runs.values()],
    snapBuilds: () => [...snapBuilds],
    snapFiles: () => [...snapFiles],
    forgetSnapFile(sha256) {
      snapFiles.delete(sha256);
    },
    concludeSnapBuild(
      ulid,
      { jobStatus, type, conclusion, reviewStatus, diffCounts, errorCode, base },
    ) {
      const build = snapBuilds.find((candidate) => candidate.ulid === ulid);
      if (build === undefined) throw new Error(`The fake holds no Snap build ${ulid}`);
      build.jobStatus = jobStatus;
      if (type !== undefined) build.type = type;
      if (conclusion !== undefined) build.conclusion = conclusion;
      if (reviewStatus !== undefined) build.reviewStatus = reviewStatus;
      if (errorCode !== undefined) build.errorCode = errorCode;
      if (base !== undefined) build.base = base;
      build.diffCounts = { ...build.diffCounts, ...diffCounts };
    },
    compareSnapBuild(ulid, comparisons) {
      snapComparisons.set(ulid, comparisons);
    },
    seedRun({ projectId = 'PRB', state = 'open', ulid, cases: seeded = [] } = {}) {
      const run = newRun(projectId, 'Seeded run');
      run.state = state;
      run.cases = seeded.map(({ caseDisplayId, automationKey, parameters }) => ({
        caseDisplayId,
        automationKey,
        ...(parameters === undefined ? {} : { parameters }),
      }));
      // A case of a run is a case of its project: a report with its key matches it.
      const keys = cases.get(projectId) ?? new Set<string>();
      for (const { automationKey } of run.cases)
        if (automationKey !== null) keys.add(automationKey);
      cases.set(projectId, keys);
      if (ulid !== undefined) {
        runs.delete(run.ulid);
        run.ulid = ulid;
        runs.set(ulid, run);
      }
      return run.ulid;
    },
    fail(route, reply, { from = 1, times = Number.POSITIVE_INFINITY } = {}) {
      scripts.set(route, [...(scripts.get(route) ?? []), { reply, from, until: from + times }]);
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
      }),
  };
}
