/**
 * `@probara/error-core`: the platform-neutral core of the Probara error monitoring SDKs. Private:
 * bundled into `@probara/browser` and `@probara/node`, never published or depended on.
 */
export {
  DEFAULT_MAX_BREADCRUMBS,
  DEFAULT_RETRY_AFTER_MS,
  MAX_ATTACHMENT_BYTES,
  MAX_EVENT_ATTACHMENT_BYTES,
  RATE_LIMIT_EVENTS,
  RATE_LIMIT_WINDOW_MS,
  REPLAY_OFFER_RETRY_DELAYS_MS,
  createClient,
} from './client.js';
export type {
  Client,
  ClientOptions,
  ReplayProvider,
  ReplaySegment,
  ReplaySegmentOutcome,
  ScopeIsolation,
} from './client.js';
export {
  DEFAULT_RATE_LIMIT_MS,
  MAX_IN_FLIGHT_ENVELOPES,
  MAX_QUEUED_BYTES,
  MAX_QUEUED_ENVELOPES,
  MAX_SEND_ATTEMPTS,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  createMemoryStore,
  parseRateLimits,
} from './transport.js';
export type {
  DataCategory,
  DiscardReason,
  DiscardedEvents,
  EnvelopeStore,
  Schedule,
  SendRequest,
  StoredEnvelope,
  TransportResponse,
} from './transport.js';
export { DEFAULT_NORMALIZE_DEPTH, normalize } from './normalize.js';
export { builtIn, resolveIntegrations } from './integration.js';
export {
  MAX_FEATURE_FLAGS,
  extraErrorDataIntegration,
  openFeatureHook,
  rewriteFramesIntegration,
  thirdPartyErrorFilterIntegration,
  zodErrorsIntegration,
} from './integrations.js';
export type { FeatureFlag } from './integrations.js';
export type { EventProcessor, Integration, IntegrationsOption } from './integration.js';
export { parseDsn } from './dsn.js';
export { checkInIdOf } from './check-in.js';
export type {
  CheckIn,
  CheckInPayload,
  CheckInStatus,
  CrontabSchedule,
  FinishedCheckIn,
  HeartbeatCheckIn,
  InProgressCheckIn,
  IntervalSchedule,
  IntervalUnit,
  MonitorConfig,
  MonitorSchedule,
} from './check-in.js';
export {
  MAX_FEEDBACK_EMAIL_LENGTH,
  MAX_FEEDBACK_MESSAGE_LENGTH,
  MAX_FEEDBACK_NAME_LENGTH,
} from './feedback.js';
export type { FeedbackInput, FeedbackPayload, FeedbackSource } from './feedback.js';
export type { Dsn } from './dsn.js';
export { serializeEnvelope, utf8 } from './envelope.js';
export type { EnvelopeItem } from './envelope.js';
export { MAX_EXCEPTION_CAUSES, exceptionValues } from './exception.js';
export { DEFAULT_DENY_URLS, DEFAULT_IGNORE_ERRORS, matches } from './filters.js';
export type { Pattern } from './filters.js';
export { randomId, randomUuid } from './ids.js';
export { injectedRelease } from './release.js';
export { Scope } from './scope.js';
export {
  MAX_TEST_AUTOMATION_KEY_LENGTH,
  TEST_CONTEXT_HEADER,
  parseTestContext,
  parseTestContextHeader,
  withTestContext,
} from './test-context.js';
export type { TestContext } from './test-context.js';
export {
  RESPONSE_EXCERPT_MAX_LENGTH,
  RESPONSE_READ_MAX_LENGTH,
  httpClientErrorEvent,
  httpPathTemplate,
  isTextContentType,
  responseExcerpt,
} from './http-error.js';
export type { HttpClientError, ResponseExcerpt } from './http-error.js';
export {
  TRACE_HEADER,
  newSpanId,
  newTrace,
  newTraceId,
  parseTraceHeader,
  traceFromHeader,
  traceHeaderValue,
} from './trace.js';
export type { TraceContext } from './trace.js';
export { REPLAY_EVENT_HEADER, REPLAY_ID_HEADER, parseReplayLinkId } from './replay-link.js';
export { createSessionAggregator, createSessionTracker, sessionErrorOf } from './session.js';
export type {
  RequestOutcome,
  Session,
  SessionAggregate,
  SessionAggregator,
  SessionStatus,
  SessionTracker,
} from './session.js';
export type { ScopeData } from './scope.js';
export { MAX_STACK_FRAMES, isInApp, parseStackTrace } from './stack.js';
export type {
  Attachment,
  Breadcrumb,
  DebugImage,
  EventHint,
  ExceptionValue,
  Level,
  Mechanism,
  Platform,
  ProbaraEvent,
  RequestInfo,
  SdkInfo,
  StackFrame,
  User,
} from './types.js';
