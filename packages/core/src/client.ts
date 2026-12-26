/**
 * HTTP transport of reports, run creations and closes, attachments, run case keys and Gherkin
 * syncs: auth, idempotency, timeouts, retries.
 */
import { randomUUID } from 'node:crypto';
import type {
  CloseRunResponse,
  CommitAttachmentsRequest,
  CommitAttachmentsResponse,
  CreateRunRequest,
  CreateRunResponse,
  CreateSnapBuildRequest,
  CreateSnapBuildResponse,
  FinalizeSnapBuildByNonceRequest,
  FinalizeSnapShardRequest,
  GherkinSyncRequest,
  GherkinSyncResponse,
  ReportRequest,
  ReportResponse,
  ListSnapBuildDiffsQuery,
  ResultStatusCatalog,
  ListSnapBuildsQuery,
  RunCaseKeysPage,
  SnapBuild,
  SnapBuildPage,
  SnapDiffPage,
  SnapReferenceBuildQuery,
  SnapSettingsResponse,
  StabilityKnownTestsPage,
  ForkCredential,
  ForkCredentialRequest,
  StabilityPolicyPage,
  StabilityPolicyRequest,
  StageAttachmentsResponse,
  UploadSnapFileResponse,
} from './api.js';
import { IDEMPOTENCY_KEY_PATTERN, MAX_IDEMPOTENCY_KEY_LENGTH } from './limits.js';
import { redact, silentLogger, type Logger } from './logger.js';
import { VERSION } from './version.js';
import {
  isVis,
  isVisAccess,
  isVisAsset,
  isVisPage,
  isVisRecordingLink,
  isVisRecordingLinkPage,
  isVisSettings,
  isVisUploadPart,
  isVisUploadSession,
  type CreateVisRequest,
  type FinalizeVisRequest,
  type CreateVisRecordingLinkRequest,
  type ListVisesQuery,
  type ListVisRecordingLinksQuery,
  type StartVisUploadRequest,
  type UpdateVisRecordingLinkRequest,
  type UpdateVisRequest,
  type Vis,
  type VisAccess,
  type VisAccessMode,
  type VisAsset,
  type VisAssetKind,
  type VisPage,
  type VisRecordingLink,
  type VisRecordingLinkPage,
  type VisSettings,
  type VisUploadPart,
  type VisUploadSession,
} from './vis.js';

export interface ClientOptions {
  /** Such as `https://app.probara.net`. */
  baseUrl: string;
  /**
   * The token, or what gives it before each attempt: a token that is renewed, or the credential of a
   * project (a pull request from a fork has one that only reads the stability of that project and
   * sends its reports).
   */
  apiToken: string | ((projectId: string) => Promise<string>);
  /** More text no error or log line may show. */
  secrets?: readonly string[];
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Timeout of one attempt, including reading its body: an integer from 1 to 600000. Defaults to 30000. */
  timeoutMs?: number;
  /** Retries after the first attempt: an integer from 0 to 10. Defaults to 4. */
  maxRetries?: number;
  /**
   * Waits between attempts. Gets the caller's signal, if any, and should end the wait early once it
   * aborts (the abort is then thrown). Defaults to a `setTimeout` that the signal cancels.
   */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Source of the backoff jitter, in `[0, 1)`. Defaults to `Math.random`. */
  random?: () => number;
  /** Clock (epoch ms) an HTTP-date `Retry-After` is read against. Defaults to `Date.now`. */
  now?: () => number;
  /** The adapter, such as `probara-playwright/0.1.0`, first in the User-Agent. */
  clientName?: string;
  logger?: Logger;
}

/** Options of one request of {@link ProbaraClient}. */
export interface RequestOptions {
  /** The same key on every attempt of one request, so a retry is replayed, never applied twice. */
  idempotencyKey: string;
  /** Aborts the request, a wait between attempts included; an abort is never retried. */
  signal?: AbortSignal;
}

/** Options of {@link ProbaraClient.submitReport}. */
export type SubmitReportOptions = RequestOptions;

/** Options of {@link ProbaraClient.syncGherkin}. */
export type SyncGherkinOptions = RequestOptions;

/** Options of {@link ProbaraClient.stageResultAttachments}: the server ignores idempotency keys there. */
export interface StageAttachmentsOptions {
  /** Aborts the upload, a wait between attempts included; an abort is never retried. */
  signal?: AbortSignal;
}

/** Options of {@link ProbaraClient.listRunCaseKeys}: the page to read. */
export interface ListRunCaseKeysPageOptions {
  /** Cases per page, 1..200. The server's default (50) when unset. */
  limit?: number;
  /** The `nextCursor` of the previous page; none for the first page. */
  cursor?: string;
  /** Aborts the request, a wait between attempts included; an abort is never retried. */
  signal?: AbortSignal;
}

/** Options of a read or an upload without an idempotency key. */
export interface SignalOptions {
  /** Aborts the request, a wait between attempts included; an abort is never retried. */
  signal?: AbortSignal;
}

/** Options of {@link ProbaraClient.putVisAsset}. */
export interface PutVisAssetOptions extends SignalOptions {
  /** `gzip` for the replay and the diagnostics streams, sent as `Content-Encoding`. */
  contentEncoding?: 'gzip';
}

/** One file to stage: the name it is stored under and its content, typed (`Blob.type`). */
export interface AttachmentUpload {
  name: string;
  /** Read on every attempt: a `Blob` of `fs.openAsBlob` streams the file each time. */
  content: Blob;
}

export interface ProbaraClient {
  /**
   * Sends one report (`POST /api/v1/projects/{projectId}/reports`), retrying transient failures.
   *
   * @throws ProbaraApiError on an error response or an invalid `201` body.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   * @throws TypeError on an invalid `idempotencyKey`; the caller's abort reason on an abort.
   *
   * Error messages, `details` strings and network causes never hold the API token.
   */
  submitReport(
    projectId: string,
    body: ReportRequest,
    options: SubmitReportOptions,
  ): Promise<ReportResponse>;

  /**
   * Creates a run (`POST /api/v1/projects/{projectId}/runs`), retrying transient failures like
   * {@link submitReport} under one idempotency key: a retry after a response that got lost is
   * replayed, never a second run. The server does not store a 5xx answer, so a retry after one runs
   * the creation again.
   *
   * @throws ProbaraApiError on an error response, or a `201` body that is not a run.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   * @throws TypeError on an invalid `idempotencyKey`; the caller's abort reason on an abort.
   */
  createRun(
    projectId: string,
    body: CreateRunRequest,
    options: RequestOptions,
  ): Promise<CreateRunResponse>;

  /**
   * Closes a run (`POST /api/v1/runs/{runUlid}/close`), retrying transient failures like
   * {@link submitReport}. A run that is already closed or aborted answers 409 `conflict` (without
   * `Retry-After`: with it, the 409 is an in-flight duplicate and is retried), an unknown one 404
   * `not_found`.
   *
   * @throws ProbaraApiError on an error response, or a `200` body that is not a closed run.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   * @throws TypeError on an invalid `idempotencyKey`; the caller's abort reason on an abort.
   */
  closeRun(runUlid: string, options: RequestOptions): Promise<CloseRunResponse>;

  /**
   * Stages files for a result (`POST /api/v1/runs/{runUlid}/results/{resultUlid}/attachments:stage`),
   * as one multipart `file` part each, and resolves one staged ref per file, in order. Nothing is
   * attached until the refs are committed.
   *
   * The server ignores an `Idempotency-Key` on a multipart body, so none is sent: a retry stages the
   * files again, which is safe (unreferenced staged files expire). The body is rebuilt on every
   * attempt, and each attempt may take `max(timeoutMs, 120000)` ms, so a large upload on a slow
   * link is not cut off by the timeout of a JSON request.
   *
   * @throws ProbaraApiError on an error response (409 `conflict` once the run is closed, 422 for an
   * empty, oversized or denied file) or a `200` body without one ref per file.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   */
  stageResultAttachments(
    runUlid: string,
    resultUlid: string,
    files: readonly AttachmentUpload[],
    options?: StageAttachmentsOptions,
  ): Promise<StageAttachmentsResponse>;

  /**
   * Commits the attachment list of a result (`PATCH /api/v1/runs/{runUlid}/results/{resultUlid}/attachments`).
   * The body replaces the whole list: resend each existing attachment as `{ ulid, position }` to
   * keep it. Retries reuse `idempotencyKey`.
   *
   * @throws ProbaraApiError on an error response (409 `staging_already_committed`, 413
   * `storage_quota_exceeded`, 422 beyond 20 attachments or for an expired ref) or an invalid body.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   * @throws TypeError on an invalid `idempotencyKey`; the caller's abort reason on an abort.
   */
  commitResultAttachments(
    runUlid: string,
    resultUlid: string,
    body: CommitAttachmentsRequest,
    options: RequestOptions,
  ): Promise<CommitAttachmentsResponse>;

  /**
   * Reads one page of the cases of a run (`GET /api/v1/runs/{runUlid}/case-keys`): each case's
   * display id and automation key, and the `nextCursor` of the next page (`null` on the last).
   * The one read an app token may make. A read has no body and no idempotency key; transient
   * failures are retried like {@link submitReport}.
   *
   * @throws ProbaraApiError on an error response (404 `not_found` for a run of another
   * organization) or a `200` body that is not a page.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   */
  listRunCaseKeys(runUlid: string, options?: ListRunCaseKeysPageOptions): Promise<RunCaseKeysPage>;

  /**
   * Exchanges the token of a GitHub Actions job for a credential
   * (`POST /api/v1/public/stability/fork-credentials`). Sent without the token of the client, and
   * never to where an answer redirects.
   *
   * @throws ProbaraApiError on an error response: `404` whatever the reason of a refusal.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   */
  createForkCredential(
    body: ForkCredentialRequest,
    options?: SignalOptions,
  ): Promise<ForkCredential>;

  /**
   * Reads one page of the stability policy of a project
   * (`POST /api/v1/projects/{projectId}/stability/ci-policy`): the tests quarantined where the
   * results belong, and how new tests are repeated. It changes nothing, so it takes no idempotency
   * key; transient failures are retried like {@link submitReport}.
   *
   * @throws ProbaraApiError on an error response or a `200` body that is not a policy.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   */
  readStabilityPolicy(
    projectId: string,
    body: StabilityPolicyRequest,
    options?: SignalOptions,
  ): Promise<StabilityPolicyPage>;

  /**
   * Reads one page of the tests a project knows
   * (`GET /api/v1/projects/{projectId}/stability/ci-known-tests`), like
   * {@link readStabilityPolicy}.
   */
  listStabilityKnownTests(
    projectId: string,
    options?: SignalOptions & { cursor?: string },
  ): Promise<StabilityKnownTestsPage>;

  /**
   * Reads the result statuses the organization of a project has
   * (`GET /api/v1/projects/{projectId}/result-statuses`), like {@link readStabilityPolicy}.
   */
  listResultStatuses(projectId: string, options?: SignalOptions): Promise<ResultStatusCatalog>;

  /**
   * Syncs the Gherkin scenarios of a project (`POST /api/v1/projects/{projectId}/gherkin-sync`),
   * retrying transient failures under one idempotency key: a retry after a response that got lost
   * is replayed, never applied twice. `body.dryRun` answers the outcome with nothing written.
   *
   * @throws ProbaraApiError on an error response (422 `validation_failed`, nothing written), or a
   * `200` body that is not a sync answer.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   * @throws TypeError on an invalid `idempotencyKey`; the caller's abort reason on an abort.
   */
  syncGherkin(
    projectId: string,
    body: GherkinSyncRequest,
    options: SyncGherkinOptions,
  ): Promise<GherkinSyncResponse>;

  /**
   * Reads one page of the organization's Vises (`GET /api/v1/vises`), newest first, with the
   * filters of `query`. Transient failures are retried.
   *
   * @throws ProbaraApiError on an error response (403 without Vis on the plan) or a body that is
   * not a page.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   */
  listVises(query?: ListVisesQuery, options?: SignalOptions): Promise<VisPage>;

  /** Reads a Vis by its ULID (`GET /api/v1/vises/{visUlid}`); 404 `not_found` when unseen. */
  getVis(visUlid: string, options?: SignalOptions): Promise<Vis>;

  /** Reads a Vis by its display ID, such as `VIS-12` (`GET /api/v1/vises/by-display-id/{id}`). */
  getVisByDisplayId(displayId: string, options?: SignalOptions): Promise<Vis>;

  /** Creates a `pending` Vis (`POST /api/v1/vises`), retried under one idempotency key. */
  createVis(body: CreateVisRequest, options: RequestOptions): Promise<Vis>;

  /** Changes the title or description of a Vis, or moves it (`PATCH /api/v1/vises/{visUlid}`). */
  updateVis(visUlid: string, body: UpdateVisRequest, options: RequestOptions): Promise<Vis>;

  /** Makes a Vis public or private (`PATCH /api/v1/vises/{visUlid}/access`). */
  updateVisAccess(
    visUlid: string,
    body: { mode: VisAccessMode },
    options: RequestOptions,
  ): Promise<VisAccess>;

  /** Deletes a Vis and all its media (`DELETE /api/v1/vises/{visUlid}`, `204`). */
  deleteVis(visUlid: string, options: RequestOptions): Promise<void>;

  /** Starts a chunked upload of a video or a replay (`POST /api/v1/vises/{visUlid}/uploads`). */
  startVisUpload(
    visUlid: string,
    body: StartVisUploadRequest,
    options: RequestOptions,
  ): Promise<VisUploadSession>;

  /**
   * Uploads one part of a chunked upload (`PUT …/uploads/{uploadUlid}/parts/{partNumber}`), its
   * raw bytes read anew on every attempt. Sending a part again replaces it, so a transient failure
   * is retried as is, the parts sent before untouched; each attempt may take
   * `max(timeoutMs, 120000)` ms.
   */
  uploadVisPart(
    visUlid: string,
    uploadUlid: string,
    partNumber: number,
    content: Blob,
    options?: SignalOptions,
  ): Promise<VisUploadPart>;

  /** Joins the parts into the asset (`POST …/uploads/{uploadUlid}/complete`). */
  completeVisUpload(
    visUlid: string,
    uploadUlid: string,
    options: RequestOptions,
  ): Promise<VisAsset>;

  /** Abandons a chunked upload (`DELETE …/uploads/{uploadUlid}`, `204`). */
  abortVisUpload(visUlid: string, uploadUlid: string, options: RequestOptions): Promise<void>;

  /**
   * Uploads an image or a diagnostics stream in one request (`PUT /api/v1/vises/{visUlid}/assets/{kind}`),
   * typed by `content.type`. Retried like a part: an upload of a kind replaces the stored one.
   */
  putVisAsset(
    visUlid: string,
    kind: VisAssetKind,
    content: Blob,
    options?: PutVisAssetOptions,
  ): Promise<VisAsset>;

  /** Moves a `pending` Vis to `ready` (`POST /api/v1/vises/{visUlid}/finalize`). */
  finalizeVis(visUlid: string, body: FinalizeVisRequest, options: RequestOptions): Promise<Vis>;

  /**
   * Reads the organization's Vis settings and the plan's Vis limits (`GET /api/v1/vis-settings`).
   * Any member may read them. `limits` is absent when the server does not answer it.
   *
   * @throws ProbaraApiError on an error response or a body that is not the settings.
   * @throws ProbaraNetworkError when every attempt failed to get a response.
   */
  getVisSettings(options?: SignalOptions): Promise<VisSettings>;

  /**
   * Reads one page of the recording links the caller manages
   * (`GET /api/v1/vis-recording-links`), newest first: their own, or every link for an owner or
   * an admin.
   */
  listVisRecordingLinks(
    query?: ListVisRecordingLinksQuery,
    options?: SignalOptions,
  ): Promise<VisRecordingLinkPage>;

  /** Reads a recording link (`GET /api/v1/vis-recording-links/{linkUlid}`); 404 when unseen. */
  getVisRecordingLink(linkUlid: string, options?: SignalOptions): Promise<VisRecordingLink>;

  /**
   * Creates a recording link (`POST /api/v1/vis-recording-links`), retried under one idempotency
   * key; 409 `vis_recording_link_limit_exceeded` past the plan's links per month.
   */
  createVisRecordingLink(
    body: CreateVisRecordingLinkRequest,
    options: RequestOptions,
  ): Promise<VisRecordingLink>;

  /** Changes a recording link (`PATCH /api/v1/vis-recording-links/{linkUlid}`); 409 once revoked. */
  updateVisRecordingLink(
    linkUlid: string,
    body: UpdateVisRecordingLinkRequest,
    options: RequestOptions,
  ): Promise<VisRecordingLink>;

  /** Stops a recording link for good (`POST /api/v1/vis-recording-links/{linkUlid}/revoke`). */
  revokeVisRecordingLink(linkUlid: string, options: RequestOptions): Promise<VisRecordingLink>;

  /**
   * Starts a Probara Snap upload (`POST /api/v1/projects/{projectId}/snap/builds`), retried under
   * one idempotency key: the build (created, or joined by its name and `ciNonce`), the shard this
   * upload finalizes, and the declared digests Probara does not hold yet.
   *
   * @throws ProbaraApiError on an error response (409 `conflict` for a build that takes no more
   *   uploads) or an invalid `201` body; ProbaraNetworkError when every attempt failed.
   */
  createSnapBuild(
    projectId: string,
    body: CreateSnapBuildRequest,
    options: RequestOptions,
  ): Promise<CreateSnapBuildResponse>;

  /**
   * Uploads one file of a build under its SHA-256
   * (`PUT /api/v1/projects/{projectId}/snap/builds/{buildUlid}/files/{sha256}`), retried like any
   * request: the server verifies the digest, so a repeated upload stores nothing twice. The type of
   * `content` is sent with it: Probara tells an image and a trace (a ZIP file) by their bytes, and takes a text only
   * with a text type, such as `text/plain`.
   */
  uploadSnapFile(
    projectId: string,
    buildUlid: string,
    sha256: string,
    content: Blob,
    options?: SignalOptions,
  ): Promise<UploadSnapFileResponse>;

  /**
   * Records the screenshots of a shard
   * (`POST .../snap/builds/{buildUlid}/shards/{shardUlid}:finalize`).
   *
   * @throws ProbaraApiError 409 `conflict` with `details.missingFiles` when a screenshot names a
   *   file Probara does not hold (upload those, then finalize again), and 409
   *   `snap_screenshot_limit_reached` when the shard does not fit in the plan's monthly allowance.
   */
  finalizeSnapShard(
    projectId: string,
    buildUlid: string,
    shardUlid: string,
    body: FinalizeSnapShardRequest,
    options: RequestOptions,
  ): Promise<SnapBuild>;

  /**
   * Finalizes a build created with a `ciNonce` and no shard total, once every job finalized its
   * shard (`POST .../snap/builds/{buildUlid}:finalize`).
   */
  finalizeSnapBuild(
    projectId: string,
    buildUlid: string,
    options: RequestOptions,
  ): Promise<SnapBuild>;

  /**
   * Finalizes the build of a name and a `ciNonce`, for a job that never saw its ULID
   * (`POST /api/v1/projects/{projectId}/snap/builds:finalize`): 404 when no build has them.
   */
  finalizeSnapBuildByNonce(
    projectId: string,
    body: FinalizeSnapBuildByNonceRequest,
    options: RequestOptions,
  ): Promise<SnapBuild>;

  /** Reads a Snap build (`GET /api/v1/projects/{projectId}/snap/builds/{buildUlid}`). */
  getSnapBuild(projectId: string, buildUlid: string, options?: SignalOptions): Promise<SnapBuild>;

  /**
   * Lists the Snap builds of a project that match the filters of `query`, newest first
   * (`GET /api/v1/projects/{projectId}/snap/builds`). Transient failures are retried.
   */
  listSnapBuilds(
    projectId: string,
    query?: ListSnapBuildsQuery,
    options?: SignalOptions,
  ): Promise<SnapBuildPage>;

  /**
   * Reads the build the next one is compared with (`GET /api/v1/projects/{projectId}/snap/reference-build`):
   * of a build name, on a branch or a pattern, in `ci` or `monitoring` mode; 404 when none can be the baseline.
   */
  getSnapReferenceBuild(
    projectId: string,
    query?: SnapReferenceBuildQuery,
    options?: SignalOptions,
  ): Promise<SnapBuild>;

  /** Reads the Snap settings of a project (`GET /api/v1/projects/{projectId}/snap/settings`). */
  getSnapSettings(projectId: string, options?: SignalOptions): Promise<SnapSettingsResponse>;

  /**
   * Lists the comparisons of a build (`GET .../snap/builds/{buildUlid}/diffs`), a page at a time.
   */
  listSnapBuildDiffs(
    projectId: string,
    buildUlid: string,
    query?: ListSnapBuildDiffsQuery,
    options?: SignalOptions,
  ): Promise<SnapDiffPage>;

  /**
   * The file of a screenshot, in the type it was uploaded (`GET .../snap/builds/{buildUlid}/screenshots/{screenshotUlid}/image`).
   */
  getSnapScreenshotImage(
    projectId: string,
    buildUlid: string,
    screenshotUlid: string,
    options?: SignalOptions,
  ): Promise<Uint8Array>;

  /**
   * Any screenshot of a build whole, a text or ARIA snapshot too
   * (`GET .../snap/builds/{buildUlid}/screenshots/{screenshotUlid}/file`).
   */
  getSnapScreenshotFile(
    projectId: string,
    buildUlid: string,
    screenshotUlid: string,
    options?: SignalOptions,
  ): Promise<Uint8Array>;

  /**
   * The PNG that marks what changed in a comparison
   * (`GET .../snap/builds/{buildUlid}/diffs/{diffUlid}/mask`).
   */
  getSnapDiffMask(
    projectId: string,
    buildUlid: string,
    diffUlid: string,
    options?: SignalOptions,
  ): Promise<Uint8Array>;

  /**
   * Deletes a recording link (`DELETE /api/v1/vis-recording-links/{linkUlid}`, `204`); the
   * Vises it received are kept.
   */
  deleteVisRecordingLink(linkUlid: string, options: RequestOptions): Promise<void>;
}

export interface ProbaraApiErrorInit {
  status: number;
  /** The API error code, `http_<status>` without an error body, `invalid_response` on a bad success body. */
  code: string;
  details?: unknown;
  /** Whether the failure was transient (the retries ran out). */
  retryable: boolean;
  /** The response was replayed from the idempotency store (`Idempotency-Replayed: true`). */
  replayed?: boolean;
}

/** Probara answered with an error, or with a success body of the wrong shape. */
export class ProbaraApiError extends Error {
  override readonly name = 'ProbaraApiError';
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly retryable: boolean;
  declare readonly replayed?: boolean;

  constructor(message: string, init: ProbaraApiErrorInit) {
    super(message);
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.retryable = init.retryable;
    if (init.replayed !== undefined) this.replayed = init.replayed;
  }
}

/**
 * No response from Probara: the connection failed or every attempt timed out. `cause` describes
 * the last failure (name, message, `code` and nested causes) with the API token redacted.
 */
export class ProbaraNetworkError extends Error {
  override readonly name = 'ProbaraNetworkError';
}

/** A fresh `Idempotency-Key` for one request. */
export function createIdempotencyKey(): string {
  return randomUUID();
}

const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * The shortest timeout of one upload attempt. A stage request carries up to 64 MiB, which takes
 * about 110 s at 5 Mbit/s: under the 30 s of a JSON request it would time out and be resent whole
 * on every retry.
 */
const MIN_UPLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_RETRIES = 4;
/** The largest `timeoutMs` a client accepts (10 minutes). */
export const MAX_TIMEOUT_MS = 600_000;
/** The most `maxRetries` a client accepts. */
export const MAX_RETRIES = 10;
const MAX_CAUSE_DEPTH = 5;
const BASE_DELAY_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const MAX_RETRY_AFTER_MS = 120_000;
const JITTER = 0.2;
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);
const HEADER_SAFE_TOKEN = /^[\x21-\x7E]+$/;

type Attempt =
  | { kind: 'response'; response: Response; body: string | Uint8Array | undefined }
  | { kind: 'network'; error: unknown; timedOut: boolean };

/** Waits `ms`, or less when `signal` aborts first. */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether Probara asks to try the request again. */
export function isRetryableStatus(response: Response): boolean {
  if (RETRYABLE_STATUSES.has(response.status)) return true;
  // An in-flight duplicate of the same idempotency key.
  return response.status === 409 && response.headers.has('retry-after');
}

/** The `Retry-After` delay in ms (seconds or an HTTP date), capped; `undefined` when absent. */
export function retryAfterMs(response: Response, now: number): number | undefined {
  const value = response.headers.get('retry-after')?.trim();
  if (value === undefined || value === '') return undefined;
  // Delta seconds, a decimal one (`1.5`) included, never reach `Date.parse`.
  const ms = /^\d+(?:\.\d+)?$/.test(value)
    ? Math.round(Number(value) * 1000)
    : Date.parse(value) - now;
  if (Number.isNaN(ms)) return undefined;
  return Math.min(Math.max(0, ms), MAX_RETRY_AFTER_MS);
}

function isReportResponse(value: unknown): value is ReportResponse {
  if (typeof value !== 'object' || value === null) return false;
  const { run, results, summary } = value as Record<string, unknown>;
  return (
    typeof run === 'object' &&
    run !== null &&
    typeof (run as Record<string, unknown>).ulid === 'string' &&
    Array.isArray(results) &&
    typeof summary === 'object' &&
    summary !== null
  );
}

function isCreateRunResponse(value: unknown): value is CreateRunResponse {
  if (typeof value !== 'object' || value === null) return false;
  const { ulid, displayId, state } = value as Record<string, unknown>;
  return (
    typeof ulid === 'string' &&
    typeof displayId === 'string' &&
    (state === 'open' || state === 'closed')
  );
}

function isCloseRunResponse(value: unknown): value is CloseRunResponse {
  if (typeof value !== 'object' || value === null) return false;
  const { ulid, displayId, state } = value as Record<string, unknown>;
  // A close that answers a run still open did not close it.
  return typeof ulid === 'string' && typeof displayId === 'string' && state === 'closed';
}

const GHERKIN_SYNC_COUNTS = ['created', 'updated', 'moved', 'restored', 'archived', 'unchanged'];

/** Whether `value` is a sync answer: its `dryRun` flag, the six counts of its summary and its cases. */
function isGherkinSyncResponse(value: unknown): value is GherkinSyncResponse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { dryRun, summary, cases } = value as Record<string, unknown>;
  if (typeof summary !== 'object' || summary === null) return false;
  return (
    typeof dryRun === 'boolean' &&
    Array.isArray(cases) &&
    GHERKIN_SYNC_COUNTS.every((name) =>
      isIntegerIn((summary as Record<string, unknown>)[name], 0, Number.MAX_SAFE_INTEGER),
    )
  );
}

/** Whether `value` is `{ attachments: [...] }` whose items all have a string `ulid`. */
function isAttachmentList(value: unknown): value is { attachments: { ulid: string }[] } {
  if (typeof value !== 'object' || value === null) return false;
  const { attachments } = value as Record<string, unknown>;
  return (
    Array.isArray(attachments) &&
    attachments.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).ulid === 'string',
    )
  );
}

function isRunCaseKeysPage(value: unknown): value is RunCaseKeysPage {
  if (typeof value !== 'object' || value === null) return false;
  const { items, nextCursor } = value as Record<string, unknown>;
  return (
    Array.isArray(items) &&
    items.every((item) => {
      if (typeof item !== 'object' || item === null) return false;
      const { caseDisplayId, automationKey } = item as Record<string, unknown>;
      return (
        typeof caseDisplayId === 'string' &&
        (typeof automationKey === 'string' || automationKey === null)
      );
    }) &&
    (typeof nextCursor === 'string' || nextCursor === null)
  );
}

/** Whether `value` names a test: a case, and its automation key or none. */
function isKnownTest(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { caseDisplayId, automationKey } = value as Record<string, unknown>;
  return (
    typeof caseDisplayId === 'string' &&
    (typeof automationKey === 'string' || automationKey === null)
  );
}

function isStabilityKnownTestsPage(value: unknown): value is StabilityKnownTestsPage {
  if (typeof value !== 'object' || value === null) return false;
  const { items, nextCursor } = value as Record<string, unknown>;
  return (
    Array.isArray(items) &&
    items.every(isKnownTest) &&
    (typeof nextCursor === 'string' || nextCursor === null)
  );
}

const STATUS_OUTCOMES: ReadonlySet<unknown> = new Set(['success', 'failure', 'none']);

function isResultStatusCatalog(value: unknown): value is ResultStatusCatalog {
  if (typeof value !== 'object' || value === null) return false;
  const { items } = value as Record<string, unknown>;
  return (
    Array.isArray(items) &&
    items.every((item: unknown) => {
      const { slug, outcome, visible } = (item ?? {}) as Record<string, unknown>;
      return (
        typeof slug === 'string' && STATUS_OUTCOMES.has(outcome) && typeof visible === 'boolean'
      );
    })
  );
}

function isQuarantinedTest(value: unknown): boolean {
  if (!isKnownTest(value)) return false;
  const { parameters, parameterNames, exceptParameters } = value as Record<string, unknown>;
  // Without them a combination nobody quarantined could be excused.
  if (!Array.isArray(parameterNames) || !parameterNames.every((name) => typeof name === 'string')) {
    return false;
  }
  return parameters === null
    ? Array.isArray(exceptParameters) && exceptParameters.every(isObject)
    : isObject(parameters);
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRepeatPolicy(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { enabled, failOnFlaky, steps, faultyMinTests, faultyPercent } = value as Record<
    string,
    unknown
  >;
  return (
    typeof enabled === 'boolean' &&
    typeof failOnFlaky === 'boolean' &&
    typeof faultyMinTests === 'number' &&
    typeof faultyPercent === 'number' &&
    Array.isArray(steps) &&
    steps.every((step) => {
      if (typeof step !== 'object' || step === null) return false;
      const { underMs, repeats } = step as Record<string, unknown>;
      return typeof underMs === 'number' && typeof repeats === 'number';
    })
  );
}

function isStabilityPolicyPage(value: unknown): value is StabilityPolicyPage {
  if (typeof value !== 'object' || value === null) return false;
  const { quarantineEnabled, quarantined, repeatNewTests, nextCursor } = value as Record<
    string,
    unknown
  >;
  return (
    typeof quarantineEnabled === 'boolean' &&
    Array.isArray(quarantined) &&
    quarantined.every(isQuarantinedTest) &&
    isRepeatPolicy(repeatNewTests) &&
    (typeof nextCursor === 'string' || nextCursor === null)
  );
}

function isSnapBuild(value: unknown): value is SnapBuild {
  if (typeof value !== 'object' || value === null) return false;
  const { ulid, number, url, jobStatus } = value as Record<string, unknown>;
  return (
    typeof ulid === 'string' &&
    Number.isInteger(number) &&
    typeof url === 'string' &&
    typeof jobStatus === 'string'
  );
}

function isSnapBuildPage(value: unknown): value is SnapBuildPage {
  if (typeof value !== 'object' || value === null) return false;
  const { items, page, pageSize, total } = value as Record<string, unknown>;
  return (
    Array.isArray(items) &&
    items.every(isSnapBuild) &&
    [page, pageSize, total].every((count) => typeof count === 'number' && Number.isInteger(count))
  );
}

function isCreateSnapBuildResponse(value: unknown): value is CreateSnapBuildResponse {
  if (typeof value !== 'object' || value === null) return false;
  const { build, shardUlid, missingFiles } = value as Record<string, unknown>;
  return (
    isSnapBuild(build) &&
    (shardUlid === null || typeof shardUlid === 'string') &&
    Array.isArray(missingFiles) &&
    missingFiles.every((digest) => typeof digest === 'string')
  );
}

function isSnapSettings(value: unknown): value is SnapSettingsResponse {
  if (typeof value !== 'object' || value === null) return false;
  const { defaultBaseBranch, effective } = value as Record<string, unknown>;
  return (
    (defaultBaseBranch === null || typeof defaultBaseBranch === 'string') &&
    typeof effective === 'object' &&
    effective !== null &&
    typeof (effective as Record<string, unknown>)['defaultBaseBranch'] === 'string'
  );
}

function isSnapDiffPage(value: unknown): value is SnapDiffPage {
  if (typeof value !== 'object' || value === null) return false;
  const { items, nextCursor } = value as Record<string, unknown>;
  return (
    Array.isArray(items) &&
    items.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>)['ulid'] === 'string',
    ) &&
    (nextCursor === null || typeof nextCursor === 'string')
  );
}

function isUploadSnapFileResponse(value: unknown): value is UploadSnapFileResponse {
  if (typeof value !== 'object' || value === null) return false;
  const { sha256, stored } = value as Record<string, unknown>;
  return typeof sha256 === 'string' && typeof stored === 'boolean';
}

/** One kind of request: how it is named in messages and what its success body must be. */
interface Operation<T> {
  /** Such as `report`, in `Sending report <key>` and `Could not send the report`. */
  readonly name: string;
  /** What a success body is, in the `invalid_response` message. */
  readonly expected: string;
  readonly isResponse: (value: unknown) => value is T;
  /** The success body is a file: `isResponse` gets its bytes, not a JSON value. */
  readonly bytes?: true;
}

const COMMIT_ATTACHMENTS: Operation<CommitAttachmentsResponse> = {
  name: 'attachment commit',
  expected: 'an attachment list',
  isResponse: (value): value is CommitAttachmentsResponse => isAttachmentList(value),
};

/** The stage operation of `count` files: its body must hold one ref per file. */
function stageAttachments(count: number): Operation<StageAttachmentsResponse> {
  return {
    name: 'attachment upload',
    expected: `a list of ${count} staged attachments`,
    isResponse: (value): value is StageAttachmentsResponse =>
      isAttachmentList(value) && value.attachments.length === count,
  };
}

const CREATE_SNAP_BUILD: Operation<CreateSnapBuildResponse> = {
  name: 'Snap build creation',
  expected: 'a Snap build with its shard and missing files',
  isResponse: isCreateSnapBuildResponse,
};

const UPLOAD_SNAP_FILE: Operation<UploadSnapFileResponse> = {
  name: 'Snap file upload',
  expected: 'a stored Snap file',
  isResponse: isUploadSnapFileResponse,
};

function snapBuild(name: string): Operation<SnapBuild> {
  return { name, expected: 'a Snap build', isResponse: isSnapBuild };
}

const SNAP_BUILD_PAGE: Operation<SnapBuildPage> = {
  name: 'Snap build list request',
  expected: 'a page of Snap builds',
  isResponse: isSnapBuildPage,
};

const VIS: Operation<Vis> = { name: 'Vis request', expected: 'a Vis', isResponse: isVis };

const VIS_PAGE: Operation<VisPage> = {
  name: 'Vis list request',
  expected: 'a page of Vises',
  isResponse: isVisPage,
};

const VIS_ACCESS: Operation<VisAccess> = {
  name: 'Vis access change',
  expected: 'the access of a Vis',
  isResponse: isVisAccess,
};

const VIS_UPLOAD: Operation<VisUploadSession> = {
  name: 'Vis upload start',
  expected: 'an upload',
  isResponse: isVisUploadSession,
};

const VIS_PART: Operation<VisUploadPart> = {
  name: 'Vis part upload',
  expected: 'an uploaded part',
  isResponse: isVisUploadPart,
};

const VIS_ASSET: Operation<VisAsset> = {
  name: 'Vis asset upload',
  expected: 'a Vis asset',
  isResponse: isVisAsset,
};

const VIS_RECORDING_LINK: Operation<VisRecordingLink> = {
  name: 'Vis recording link request',
  expected: 'a recording link',
  isResponse: isVisRecordingLink,
};

const VIS_SETTINGS: Operation<VisSettings> = {
  name: 'Vis settings request',
  expected: 'the Vis settings',
  isResponse: isVisSettings,
};

const VIS_RECORDING_LINK_PAGE: Operation<VisRecordingLinkPage> = {
  name: 'Vis recording link list request',
  expected: 'a page of recording links',
  isResponse: isVisRecordingLinkPage,
};

/** `?name=value&...` of the fields of `query` that are set, or nothing. */
function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query) as [string, string | number | undefined][]) {
    if (value !== undefined) search.set(name, String(value));
  }
  return search.size === 0 ? '' : `?${search.toString()}`;
}

const SNAP_SETTINGS: Operation<SnapSettingsResponse> = {
  name: 'Snap settings request',
  expected: 'the Snap settings of a project',
  isResponse: isSnapSettings,
};

const SNAP_DIFF_PAGE: Operation<SnapDiffPage> = {
  name: 'Snap comparison list request',
  expected: 'a page of Snap comparisons',
  isResponse: isSnapDiffPage,
};

const SNAP_IMAGE: Operation<Uint8Array> = {
  name: 'Snap image download',
  expected: 'an image',
  isResponse: (value): value is Uint8Array => value instanceof Uint8Array && value.length > 0,
  bytes: true,
};

const SNAP_FILE_DOWNLOAD: Operation<Uint8Array> = {
  ...SNAP_IMAGE,
  name: 'Snap file download',
  expected: 'a file',
};

/** A request answered `204` with no body. */
function noContent(name: string): Operation<void> {
  return {
    name,
    expected: 'an empty answer',
    isResponse: (value): value is void => value === undefined,
  };
}

/** One request, whatever its route: the body is built anew for every attempt. */
interface RequestSpec {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly path: string;
  /** The project a credential of its own is enough for; none for any other request. */
  readonly projectId?: string;
  /** Whether it carries a secret in its body instead of the token of the client. */
  readonly anonymous?: true;
  /**
   * Content-Type, Content-Encoding and body of one attempt; none for a read. A multipart body lets
   * fetch write its Content-Type.
   */
  readonly body?: () => {
    contentType?: string;
    contentEncoding?: string;
    body: NonNullable<RequestInit['body']>;
  };
  /** Sent as `Idempotency-Key` on every attempt; none for a multipart upload. */
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs: number;
}

const SUBMIT_REPORT: Operation<ReportResponse> = {
  name: 'report',
  expected: 'a report response',
  isResponse: isReportResponse,
};

const CREATE_RUN: Operation<CreateRunResponse> = {
  name: 'run creation',
  expected: 'a created run',
  isResponse: isCreateRunResponse,
};

const LIST_RUN_CASE_KEYS: Operation<RunCaseKeysPage> = {
  name: 'run case keys request',
  expected: 'a page of run case keys',
  isResponse: isRunCaseKeysPage,
};

const STABILITY_POLICY: Operation<StabilityPolicyPage> = {
  name: 'stability policy request',
  expected: 'a stability policy',
  isResponse: isStabilityPolicyPage,
};

const STABILITY_KNOWN_TESTS: Operation<StabilityKnownTestsPage> = {
  name: 'known tests request',
  expected: 'a page of known tests',
  isResponse: isStabilityKnownTestsPage,
};

const RESULT_STATUSES: Operation<ResultStatusCatalog> = {
  name: 'result statuses request',
  expected: 'the result statuses',
  isResponse: isResultStatusCatalog,
};

const FORK_CREDENTIAL: Operation<ForkCredential> = {
  name: 'credential request',
  expected: 'a credential',
  isResponse: (value): value is ForkCredential => {
    const { token, expiresAt } = (value ?? {}) as Record<string, unknown>;
    return (
      typeof token === 'string' && HEADER_SAFE_TOKEN.test(token) && typeof expiresAt === 'number'
    );
  },
};

const GHERKIN_SYNC: Operation<GherkinSyncResponse> = {
  name: 'Gherkin sync',
  expected: 'a Gherkin sync answer',
  isResponse: isGherkinSyncResponse,
};

const CLOSE_RUN: Operation<CloseRunResponse> = {
  name: 'close request',
  expected: 'a closed run',
  isResponse: isCloseRunResponse,
};

function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The `{ error: { code, message, details } }` body of an error response, when it has one. */
function errorBodyOf(
  value: unknown,
): { code: string; message: string | undefined; details: unknown } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { error } = value as Record<string, unknown>;
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, message, details } = error as Record<string, unknown>;
  if (typeof code !== 'string') return undefined;
  return { code, message: typeof message === 'string' ? message : undefined, details };
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/** `value` with `clean` applied to every string in it, arrays and plain objects included. */
function redactStrings(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map((item) => redactStrings(item, clean));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactStrings(item, clean)]),
    );
  }
  return value;
}

/** A copy of a failure (name, message, `code`, nested causes) with `clean` applied to its text. */
function redactedCause(error: unknown, clean: (text: string) => string, depth = 0): unknown {
  if (!(error instanceof Error)) return clean(String(error));
  const nested =
    error.cause === undefined || depth >= MAX_CAUSE_DEPTH
      ? {}
      : { cause: redactedCause(error.cause, clean, depth + 1) };
  const copy = new Error(clean(error.message), nested);
  copy.name = clean(error.name);
  const { code } = error as { code?: unknown };
  if (typeof code === 'string' || typeof code === 'number') {
    Object.assign(copy, { code: typeof code === 'string' ? clean(code) : code });
  }
  return copy;
}

/** Creates a client of the Probara report API: reports, runs and result attachments. */
export function createClient(options: ClientOptions): ProbaraClient {
  const { apiToken } = options;
  const secrets = [...(options.secrets ?? [])];
  const checkedToken = (token: unknown): string => {
    if (typeof token !== 'string' || !HEADER_SAFE_TOKEN.test(token)) {
      throw new TypeError('apiToken must be visible ASCII characters without spaces');
    }
    if (!secrets.includes(token)) secrets.push(token);
    return token;
  };
  if (typeof apiToken !== 'function') checkedToken(apiToken);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!isIntegerIn(timeoutMs, 1, MAX_TIMEOUT_MS)) {
    throw new TypeError(`timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
  }
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  if (!isIntegerIn(maxRetries, 0, MAX_RETRIES)) {
    throw new TypeError(`maxRetries must be an integer from 0 to ${MAX_RETRIES}`);
  }
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const logger = options.logger ?? silentLogger;
  const clientName = options.clientName?.replace(/[^\x20-\x7E]/g, '').trim() ?? '';
  const userAgent = `${clientName === '' ? '' : `${clientName} `}probara-core/${VERSION} node/${process.versions.node}`;
  const clean = (text: string) => redact(text, secrets);

  /** The token of one attempt, from what gives the ones of a project. */
  async function tokenGivenBy(
    give: (projectId: string) => Promise<string>,
    projectId: string | undefined,
  ): Promise<string> {
    if (projectId === undefined) {
      throw new ProbaraApiError('A pull request from a fork cannot make this request', {
        status: 403,
        code: 'forbidden',
        retryable: false,
      });
    }
    return checkedToken(await give(projectId));
  }

  function backoffMs(retry: number): number {
    const base = Math.min(BASE_DELAY_MS * 2 ** retry, MAX_BACKOFF_MS);
    return Math.round(base * (1 + JITTER * random()));
  }

  async function attempt(
    url: string,
    init: RequestInit,
    callerSignal: AbortSignal | undefined,
    attemptTimeoutMs: number,
    bytes = false,
  ): Promise<Attempt> {
    const timeout = AbortSignal.timeout(attemptTimeoutMs);
    const signal = callerSignal === undefined ? timeout : AbortSignal.any([callerSignal, timeout]);
    try {
      const response = await fetchImpl(url, { ...init, signal });
      // A success body is read under the same timeout: a body that fails to arrive is a network
      // failure, retried under the same idempotency key (the server replays what it stored).
      if (!response.ok) return { kind: 'response', response, body: undefined };
      const body = bytes ? new Uint8Array(await response.arrayBuffer()) : await response.text();
      return { kind: 'response', response, body };
    } catch (error) {
      if (callerSignal?.aborted === true) throw callerSignal.reason;
      return { kind: 'network', error, timedOut: timeout.aborted };
    }
  }

  async function toApiError(response: Response, retryable: boolean): Promise<ProbaraApiError> {
    const parsed = errorBodyOf(parseJson(await response.text().catch(() => '')));
    const code = parsed?.code ?? `http_${response.status}`;
    const detail = parsed?.message === undefined ? '' : `: ${parsed.message}`;
    return new ProbaraApiError(clean(`Probara answered ${response.status} ${code}${detail}`), {
      status: response.status,
      code,
      details: redactStrings(parsed?.details, clean),
      retryable,
      ...(response.headers.get('idempotency-replayed') === 'true' ? { replayed: true } : {}),
    });
  }

  function toResponse<T>(
    operation: Operation<T>,
    response: Response,
    body: string | Uint8Array,
  ): T {
    const parsed = typeof body === 'string' ? parseJson(body) : body;
    if (operation.isResponse(parsed)) return parsed;
    throw new ProbaraApiError(
      `Probara answered ${response.status} with a body that is not ${operation.expected}`,
      { status: response.status, code: 'invalid_response', retryable: false },
    );
  }

  function checkIdempotencyKey(idempotencyKey: string): void {
    if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new TypeError(
        `idempotencyKey must be 1 to ${MAX_IDEMPOTENCY_KEY_LENGTH} visible ASCII characters`,
      );
    }
  }

  /** A JSON request of `body`, sent under `idempotencyKey` with the timeout of the client. */
  function jsonRequest(
    method: RequestSpec['method'],
    path: string,
    body: unknown,
    { idempotencyKey, signal }: RequestOptions,
  ): RequestSpec {
    checkIdempotencyKey(idempotencyKey);
    const text = JSON.stringify(body);
    return {
      method,
      path,
      body: () => ({ contentType: 'application/json', body: text }),
      idempotencyKey,
      signal,
      timeoutMs,
    };
  }

  /** Sends `spec`, retrying transient failures; every attempt gets a fresh body. */
  async function send<T>(operation: Operation<T>, spec: RequestSpec): Promise<T> {
    const { idempotencyKey, signal } = spec;
    const url = `${baseUrl}${spec.path}`;
    const attempts = maxRetries + 1;
    const title = capitalize(operation.name);
    const label =
      idempotencyKey === undefined ? operation.name : `${operation.name} ${idempotencyKey}`;

    for (let number = 1; ; number += 1) {
      signal?.throwIfAborted();
      logger.debug(clean(`Sending ${label} (attempt ${number} of ${attempts})`));
      const { contentType, contentEncoding, body } = spec.body?.() ?? {};
      const token =
        typeof apiToken === 'string' || spec.anonymous === true
          ? apiToken
          : await tokenGivenBy(apiToken, spec.projectId);
      const init: RequestInit = {
        method: spec.method,
        headers: {
          ...(typeof token === 'string' && spec.anonymous !== true
            ? { Authorization: `Bearer ${token}` }
            : {}),
          ...(contentType === undefined ? {} : { 'Content-Type': contentType }),
          ...(contentEncoding === undefined ? {} : { 'Content-Encoding': contentEncoding }),
          Accept: 'application/json',
          ...(idempotencyKey === undefined ? {} : { 'Idempotency-Key': idempotencyKey }),
          'User-Agent': userAgent,
        },
        ...(body === undefined ? {} : { body }),
        ...(spec.anonymous === true ? { redirect: 'error' as const } : {}),
      };
      const outcome = await attempt(url, init, signal, spec.timeoutMs, operation.bytes);
      const last = number >= attempts;

      if (outcome.kind === 'response') {
        const { response } = outcome;
        if (response.ok) return toResponse(operation, response, outcome.body ?? '');
        const retryable = isRetryableStatus(response);
        if (!retryable || last) throw await toApiError(response, retryable);
        const delay = retryAfterMs(response, now()) ?? backoffMs(number - 1);
        await response.body?.cancel().catch(() => undefined);
        logger.warn(
          clean(
            `${title} attempt ${number} of ${attempts} got ${response.status}; retrying in ${delay} ms`,
          ),
        );
        await sleep(delay, signal);
        continue;
      }

      const reason = outcome.timedOut
        ? `timed out after ${spec.timeoutMs} ms`
        : `failed: ${errorMessage(outcome.error)}`;
      if (last) {
        throw new ProbaraNetworkError(
          clean(
            `Could not send the ${operation.name} after ${attempts} attempts: the last one ${reason}`,
          ),
          { cause: redactedCause(outcome.error, clean) },
        );
      }
      const delay = backoffMs(number - 1);
      logger.warn(
        clean(`${title} attempt ${number} of ${attempts} ${reason}; retrying in ${delay} ms`),
      );
      await sleep(delay, signal);
    }
  }

  const visPath = (visUlid: string) => `/api/v1/vises/${encodeURIComponent(visUlid)}`;
  const RECORDING_LINKS = '/api/v1/vis-recording-links';
  const linkPath = (linkUlid: string) => `${RECORDING_LINKS}/${encodeURIComponent(linkUlid)}`;
  const uploadPath = (visUlid: string, uploadUlid: string) =>
    `${visPath(visUlid)}/uploads/${encodeURIComponent(uploadUlid)}`;

  const snapBuildsPath = (projectId: string) =>
    `/api/v1/projects/${encodeURIComponent(projectId)}/snap/builds`;
  const snapBuildPath = (projectId: string, buildUlid: string) =>
    `${snapBuildsPath(projectId)}/${encodeURIComponent(buildUlid)}`;

  const resultPath = (runUlid: string, resultUlid: string) =>
    `/api/v1/runs/${encodeURIComponent(runUlid)}/results/${encodeURIComponent(resultUlid)}`;

  return {
    async submitReport(projectId, body, options) {
      const path = `/api/v1/projects/${encodeURIComponent(projectId)}/reports`;
      return send(SUBMIT_REPORT, { ...jsonRequest('POST', path, body, options), projectId });
    },
    async createRun(projectId, body, options) {
      const path = `/api/v1/projects/${encodeURIComponent(projectId)}/runs`;
      return send(CREATE_RUN, jsonRequest('POST', path, body, options));
    },
    async closeRun(runUlid, options) {
      // The route takes no fields, but its body must be JSON (415 otherwise).
      const path = `/api/v1/runs/${encodeURIComponent(runUlid)}/close`;
      return send(CLOSE_RUN, jsonRequest('POST', path, {}, options));
    },
    async stageResultAttachments(runUlid, resultUlid, files, options = {}) {
      return send(stageAttachments(files.length), {
        method: 'POST',
        path: `${resultPath(runUlid, resultUlid)}/attachments:stage`,
        body: () => {
          const form = new FormData();
          for (const file of files) form.append('file', file.content, file.name);
          return { body: form };
        },
        signal: options.signal,
        timeoutMs: Math.max(timeoutMs, MIN_UPLOAD_TIMEOUT_MS),
      });
    },
    async commitResultAttachments(runUlid, resultUlid, body, options) {
      const path = `${resultPath(runUlid, resultUlid)}/attachments`;
      return send(COMMIT_ATTACHMENTS, jsonRequest('PATCH', path, body, options));
    },
    async listRunCaseKeys(runUlid, { limit, cursor, signal } = {}) {
      const query = new URLSearchParams();
      if (limit !== undefined) query.set('limit', String(limit));
      if (cursor !== undefined) query.set('cursor', cursor);
      const search = query.size === 0 ? '' : `?${query.toString()}`;
      return send(LIST_RUN_CASE_KEYS, {
        method: 'GET',
        path: `/api/v1/runs/${encodeURIComponent(runUlid)}/case-keys${search}`,
        signal,
        timeoutMs,
      });
    },
    async createForkCredential(body, { signal } = {}) {
      const text = JSON.stringify(body);
      return send(FORK_CREDENTIAL, {
        method: 'POST',
        path: '/api/v1/public/stability/fork-credentials',
        anonymous: true,
        body: () => ({ contentType: 'application/json', body: text }),
        signal,
        timeoutMs,
      });
    },
    async readStabilityPolicy(projectId, body, { signal } = {}) {
      const text = JSON.stringify(body);
      return send(STABILITY_POLICY, {
        method: 'POST',
        path: `/api/v1/projects/${encodeURIComponent(projectId)}/stability/ci-policy`,
        projectId,
        body: () => ({ contentType: 'application/json', body: text }),
        signal,
        timeoutMs,
      });
    },
    async listStabilityKnownTests(projectId, { cursor, signal } = {}) {
      const search = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
      return send(STABILITY_KNOWN_TESTS, {
        method: 'GET',
        path: `/api/v1/projects/${encodeURIComponent(projectId)}/stability/ci-known-tests${search}`,
        projectId,
        signal,
        timeoutMs,
      });
    },
    async listResultStatuses(projectId, { signal } = {}) {
      return send(RESULT_STATUSES, {
        method: 'GET',
        path: `/api/v1/projects/${encodeURIComponent(projectId)}/result-statuses`,
        projectId,
        signal,
        timeoutMs,
      });
    },
    async syncGherkin(projectId, body, options) {
      const path = `/api/v1/projects/${encodeURIComponent(projectId)}/gherkin-sync`;
      return send(GHERKIN_SYNC, jsonRequest('POST', path, body, options));
    },
    async createSnapBuild(projectId, body, options) {
      return send(CREATE_SNAP_BUILD, {
        ...jsonRequest('POST', snapBuildsPath(projectId), body, options),
        projectId,
      });
    },
    async uploadSnapFile(projectId, buildUlid, sha256, content, { signal } = {}) {
      return send(UPLOAD_SNAP_FILE, {
        method: 'PUT',
        path: `${snapBuildPath(projectId, buildUlid)}/files/${encodeURIComponent(sha256)}`,
        projectId,
        body: () => ({ contentType: content.type, body: content }),
        signal,
        timeoutMs: Math.max(timeoutMs, MIN_UPLOAD_TIMEOUT_MS),
      });
    },
    async finalizeSnapShard(projectId, buildUlid, shardUlid, body, options) {
      const path = `${snapBuildPath(projectId, buildUlid)}/shards/${encodeURIComponent(shardUlid)}:finalize`;
      return send(snapBuild('Snap shard finalize'), {
        ...jsonRequest('POST', path, body, options),
        projectId,
      });
    },
    async finalizeSnapBuild(projectId, buildUlid, options) {
      const path = `${snapBuildPath(projectId, buildUlid)}:finalize`;
      return send(snapBuild('Snap build finalize'), {
        ...jsonRequest('POST', path, {}, options),
        projectId,
      });
    },
    async finalizeSnapBuildByNonce(projectId, body, options) {
      const path = `${snapBuildsPath(projectId)}:finalize`;
      return send(snapBuild('Snap build finalize'), {
        ...jsonRequest('POST', path, body, options),
        projectId,
      });
    },
    async getSnapBuild(projectId, buildUlid, { signal } = {}) {
      const path = snapBuildPath(projectId, buildUlid);
      return send(snapBuild('Snap build request'), {
        method: 'GET',
        path,
        projectId,
        signal,
        timeoutMs,
      });
    },
    async listSnapBuilds(projectId, query = {}, { signal } = {}) {
      const path = `${snapBuildsPath(projectId)}${searchOf(query)}`;
      return send(SNAP_BUILD_PAGE, { method: 'GET', path, projectId, signal, timeoutMs });
    },
    async getSnapReferenceBuild(projectId, query = {}, { signal } = {}) {
      const path = `/api/v1/projects/${encodeURIComponent(projectId)}/snap/reference-build${searchOf(query)}`;
      return send(snapBuild('Snap reference build request'), {
        method: 'GET',
        path,
        projectId,
        signal,
        timeoutMs,
      });
    },
    async getSnapSettings(projectId, { signal } = {}) {
      const path = `/api/v1/projects/${encodeURIComponent(projectId)}/snap/settings`;
      return send(SNAP_SETTINGS, { method: 'GET', path, projectId, signal, timeoutMs });
    },
    async listSnapBuildDiffs(projectId, buildUlid, query = {}, { signal } = {}) {
      const path = `${snapBuildPath(projectId, buildUlid)}/diffs${searchOf(query)}`;
      return send(SNAP_DIFF_PAGE, { method: 'GET', path, projectId, signal, timeoutMs });
    },
    async getSnapScreenshotImage(projectId, buildUlid, screenshotUlid, { signal } = {}) {
      const path = `${snapBuildPath(projectId, buildUlid)}/screenshots/${encodeURIComponent(screenshotUlid)}/image`;
      return send(SNAP_IMAGE, { method: 'GET', path, projectId, signal, timeoutMs });
    },
    async getSnapScreenshotFile(projectId, buildUlid, screenshotUlid, { signal } = {}) {
      const path = `${snapBuildPath(projectId, buildUlid)}/screenshots/${encodeURIComponent(screenshotUlid)}/file`;
      return send(SNAP_FILE_DOWNLOAD, { method: 'GET', path, projectId, signal, timeoutMs });
    },
    async getSnapDiffMask(projectId, buildUlid, diffUlid, { signal } = {}) {
      const path = `${snapBuildPath(projectId, buildUlid)}/diffs/${encodeURIComponent(diffUlid)}/mask`;
      return send(SNAP_IMAGE, { method: 'GET', path, projectId, signal, timeoutMs });
    },
    async listVises(query = {}, { signal } = {}) {
      const path = `/api/v1/vises${searchOf(query)}`;
      return send(VIS_PAGE, { method: 'GET', path, signal, timeoutMs });
    },
    async getVis(visUlid, { signal } = {}) {
      return send(VIS, { method: 'GET', path: visPath(visUlid), signal, timeoutMs });
    },
    async getVisByDisplayId(displayId, { signal } = {}) {
      const path = `/api/v1/vises/by-display-id/${encodeURIComponent(displayId)}`;
      return send(VIS, { method: 'GET', path, signal, timeoutMs });
    },
    async createVis(body, options) {
      return send(VIS, jsonRequest('POST', '/api/v1/vises', body, options));
    },
    async updateVis(visUlid, body, options) {
      return send(VIS, jsonRequest('PATCH', visPath(visUlid), body, options));
    },
    async updateVisAccess(visUlid, body, options) {
      return send(VIS_ACCESS, jsonRequest('PATCH', `${visPath(visUlid)}/access`, body, options));
    },
    async deleteVis(visUlid, { idempotencyKey, signal }) {
      checkIdempotencyKey(idempotencyKey);
      return send(noContent('Vis deletion'), {
        method: 'DELETE',
        path: visPath(visUlid),
        idempotencyKey,
        signal,
        timeoutMs,
      });
    },
    async startVisUpload(visUlid, body, options) {
      const path = `${visPath(visUlid)}/uploads`;
      return send(VIS_UPLOAD, jsonRequest('POST', path, body, options));
    },
    async uploadVisPart(visUlid, uploadUlid, partNumber, content, { signal } = {}) {
      return send(VIS_PART, {
        method: 'PUT',
        path: `${uploadPath(visUlid, uploadUlid)}/parts/${String(partNumber)}`,
        body: () => ({ contentType: 'application/octet-stream', body: content }),
        signal,
        timeoutMs: Math.max(timeoutMs, MIN_UPLOAD_TIMEOUT_MS),
      });
    },
    async completeVisUpload(visUlid, uploadUlid, options) {
      const path = `${uploadPath(visUlid, uploadUlid)}/complete`;
      return send(VIS_ASSET, jsonRequest('POST', path, {}, options));
    },
    async abortVisUpload(visUlid, uploadUlid, { idempotencyKey, signal }) {
      checkIdempotencyKey(idempotencyKey);
      return send(noContent('Vis upload abort'), {
        method: 'DELETE',
        path: uploadPath(visUlid, uploadUlid),
        idempotencyKey,
        signal,
        timeoutMs,
      });
    },
    async putVisAsset(visUlid, kind, content, { contentEncoding, signal } = {}) {
      return send(VIS_ASSET, {
        method: 'PUT',
        path: `${visPath(visUlid)}/assets/${encodeURIComponent(kind)}`,
        body: () => ({
          contentType: content.type,
          ...(contentEncoding === undefined ? {} : { contentEncoding }),
          body: content,
        }),
        signal,
        timeoutMs: Math.max(timeoutMs, MIN_UPLOAD_TIMEOUT_MS),
      });
    },
    async finalizeVis(visUlid, body, options) {
      return send(VIS, jsonRequest('POST', `${visPath(visUlid)}/finalize`, body, options));
    },
    async getVisSettings({ signal } = {}) {
      return send(VIS_SETTINGS, { method: 'GET', path: '/api/v1/vis-settings', signal, timeoutMs });
    },
    async listVisRecordingLinks(query = {}, { signal } = {}) {
      const path = `${RECORDING_LINKS}${searchOf(query)}`;
      return send(VIS_RECORDING_LINK_PAGE, { method: 'GET', path, signal, timeoutMs });
    },
    async getVisRecordingLink(linkUlid, { signal } = {}) {
      const path = linkPath(linkUlid);
      return send(VIS_RECORDING_LINK, { method: 'GET', path, signal, timeoutMs });
    },
    async createVisRecordingLink(body, options) {
      return send(VIS_RECORDING_LINK, jsonRequest('POST', RECORDING_LINKS, body, options));
    },
    async updateVisRecordingLink(linkUlid, body, options) {
      return send(VIS_RECORDING_LINK, jsonRequest('PATCH', linkPath(linkUlid), body, options));
    },
    async revokeVisRecordingLink(linkUlid, options) {
      const path = `${linkPath(linkUlid)}/revoke`;
      return send(VIS_RECORDING_LINK, jsonRequest('POST', path, {}, options));
    },
    async deleteVisRecordingLink(linkUlid, { idempotencyKey, signal }) {
      checkIdempotencyKey(idempotencyKey);
      return send(noContent('Vis recording link deletion'), {
        method: 'DELETE',
        path: linkPath(linkUlid),
        idempotencyKey,
        signal,
        timeoutMs,
      });
    },
  };
}
