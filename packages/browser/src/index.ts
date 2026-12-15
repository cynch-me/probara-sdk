/**
 * `@probara/browser`: Probara error monitoring for the browser. `init({ dsn })` once; uncaught
 * errors and unhandled rejections are then sent with breadcrumbs, context and, when enabled, a
 * replay of the last minute. Importing it does nothing by itself.
 */
export {
  DEFAULT_INTEGRATION_NAMES,
  DEFAULT_MAX_EVENTS_PER_MINUTE,
  NEVER_CAPTURED_STATUSES,
  REPLAY_IDLE_MS,
  REPLAY_LOOKBACK_MS,
  REPLAY_MAX_DURATION_MS,
  REPLAY_SEGMENT_INTERVAL_MS,
  SDK_NAME,
  addAttachment,
  addBreadcrumb,
  addEventProcessor,
  addFeatureFlag,
  addIntegration,
  attachFeedbackTo,
  captureEvent,
  captureException,
  captureFeedback,
  captureHttpError,
  captureCheckIn,
  captureMessage,
  close,
  createOpenFeatureHook,
  flush,
  getCurrentScope,
  getDefaultIntegrations,
  getIsolationScope,
  init,
  lastEventId,
  openFeedback,
  setContext,
  setExtra,
  setExtras,
  setFingerprint,
  setLevel,
  setTag,
  setTags,
  setUser,
  showReportDialog,
  traceHeaderFor,
  withMonitor,
  withScope,
} from './sdk.js';
export type { BrowserFeedback, BrowserOptions, HttpErrorRequest, ReportType } from './sdk.js';
export { contextLinesIntegration } from './context-lines.js';
export {
  MAX_FEATURE_FLAGS,
  extraErrorDataIntegration,
  rewriteFramesIntegration,
  thirdPartyErrorFilterIntegration,
  zodErrorsIntegration,
} from '@probara/error-core';
export {
  REPLAY_EVENT_HEADER,
  REPLAY_ID_HEADER,
  TRACE_HEADER,
  parseReplayLinkId,
} from '@probara/error-core';
export type { FeedbackLocale } from './feedback-i18n.js';
export type { FeedbackPosition } from './feedback-widget.js';
export type { Transport, TransportFactory, TransportOptions } from './transport.js';
export { VERSION } from './version.js';
export type {
  Attachment,
  Breadcrumb,
  CheckIn,
  CrontabSchedule,
  EventHint,
  EventProcessor,
  ExceptionValue,
  FeatureFlag,
  Integration,
  IntegrationsOption,
  IntervalSchedule,
  IntervalUnit,
  Level,
  Mechanism,
  MonitorConfig,
  MonitorSchedule,
  Pattern,
  ProbaraEvent,
  Scope,
  ScopeData,
  StackFrame,
  TransportResponse,
  User,
} from '@probara/error-core';
