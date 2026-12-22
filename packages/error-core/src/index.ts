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
  createClient,
} from './client.js';
export type { Client, ClientListener, ClientOptions } from './client.js';
export type { ReplayEvent, ReplayLink, ReplayOutcome } from './replay.js';
export type { ScopeIsolation, Scopes } from './scopes.js';
export type { TelemetryHost } from './telemetry-host.js';
export { getCurrentClient, setCurrentClient } from './current.js';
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
export { getOtlpTracesEndpoint, parseDsn } from './dsn.js';
export type { OtlpEndpoint } from './dsn.js';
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
export { DEFAULT_DENY_URLS, DEFAULT_IGNORE_ERRORS, matches, messagesOf } from './filters.js';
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
  BAGGAGE_HEADER,
  MAX_BAGGAGE_LENGTH,
  TRACEPARENT_HEADER,
  TRACE_HEADER,
  baggageAddition,
  continuedPropagationContext,
  matchesPropagationTarget,
  newPropagationContext,
  newSpanId,
  newTraceId,
  parseBaggage,
  parseSentryTrace,
  parseTraceHeader,
  parseTraceparent,
  sampleRateOf,
} from './propagation.js';
export type {
  DynamicSamplingContext,
  IncomingTrace,
  PropagationContext,
  TraceContext,
  TraceParent,
} from './propagation.js';
export { getTraceData, getTraceMetaTags, traceHeaders } from './trace-headers.js';
export type { TraceData } from './trace-headers.js';
export { contextAttributes } from './attributes.js';
export type {
  AttributeValue,
  AttributeWithUnit,
  Attributes,
  TypedAttribute,
  TypedAttributes,
} from './attributes.js';
export { DEFAULT_FRAME_CONTEXT_LINES, collects, resolveDataCollection } from './data-collection.js';
export type {
  CollectBehavior,
  DataCollection,
  DataCollectionOptions,
  HttpBodyTarget,
} from './data-collection.js';
export { isTracingEnabled, optionsGiven, telemetryOptions } from './options.js';
export type { SamplingContext, TelemetryOptions, TracesSampler } from './options.js';
export {
  NonRecordingSpan,
  RecordingSpan,
  setHttpStatus,
  spanStatusOfHttp,
  spanToJSON,
} from './span.js';
export type {
  IgnoreSpanRule,
  Span,
  SpanJson,
  SpanLink,
  SpanStatus,
  SpanTime,
  SpanView,
} from './span.js';
export type { SpanListener } from './span-sender.js';
export {
  continueTrace,
  getActiveSpan,
  getRootSpan,
  isTracingSuppressed,
  onSpanEnd,
  onSpanStart,
  propagationContextOf,
  setMeasurement,
  startInactiveSpan,
  startNewTrace,
  startSpan,
  startSpanManual,
  suppressTracing,
  updateSpanName,
  withActiveSpan,
} from './tracing.js';
export type { StartSpanOptions } from './tracing.js';
export { startIdleSpan } from './idle-span.js';
export type { IdleSpan, IdleSpanFinishReason, IdleSpanOptions } from './idle-span.js';
export { captureLog, logger } from './logs.js';
export type { FormattedMessage, Log, LogInput, LogLevel, LogMethod, Logger } from './logs.js';
export { watchConsole } from './console-logs.js';
export type { ConsoleLogLevel } from './console-logs.js';
export { createConsolaReporter } from './consola.js';
export type { ConsolaLog, ConsolaReporter, ConsolaReporterOptions } from './consola.js';
export { LOG_LEVELS, ownFields, sendLibraryLog } from './library-logs.js';
export { metrics } from './metrics.js';
export type { Metric, MetricOptions, MetricType } from './metrics.js';
export { PROFILE_CHUNK_MS, linkToProfile, profiler, startProfiling } from './profiling.js';
export type { Measurement, Profile, ProfileFrame, ProfilerEngine, Profiling } from './profiling.js';
export { createSessionAggregator, createSessionTracker, sessionErrorOf } from './session.js';
export type {
  RequestOutcome,
  Session,
  SessionAggregate,
  SessionAggregator,
  SessionStatus,
  SessionTracker,
} from './session.js';
export type { ActiveSpan, ScopeData, SpanContext } from './scope.js';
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
