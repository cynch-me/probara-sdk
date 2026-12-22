/** The error monitoring of `@probara/browser`, without tracing, logs nor metrics. */
export {
  DEFAULT_INTEGRATION_NAMES,
  DEFAULT_MAX_EVENTS_PER_MINUTE,
  NEVER_CAPTURED_STATUSES,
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
  traceHeadersFor,
  withMonitor,
  withScope,
} from './sdk.js';
export type {
  BrowserFeedback,
  BrowserOptions,
  CurrentHeaders,
  HttpErrorRequest,
  ReportType,
} from './sdk.js';
export { contextLinesIntegration } from './context-lines.js';
export { getReplay, replayIntegration } from './replay/integration.js';
export type { ReplayIntegration } from './replay/integration.js';
export type { ReplayOptions, ReplayRecordingEvent } from './replay/options.js';
export type { ReplayRecordingMode } from './replay/replay.js';
export { replayCanvasIntegration } from './replay/canvas.js';
export type { ReplayCanvasIntegration, ReplayCanvasOptions } from './replay/canvas.js';
export {
  MAX_FEATURE_FLAGS,
  extraErrorDataIntegration,
  rewriteFramesIntegration,
  thirdPartyErrorFilterIntegration,
  zodErrorsIntegration,
} from '@probara/error-core';
export { BAGGAGE_HEADER, TRACE_HEADER } from '@probara/error-core';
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
