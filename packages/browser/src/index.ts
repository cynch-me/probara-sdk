/**
 * `@probara/browser`: Probara error monitoring for the browser. `init({ dsn })` once; uncaught
 * errors and unhandled rejections are then sent with breadcrumbs and context. `replayIntegration`
 * sends session replays, and `startSpan`, `logger` and `metrics` send traces, logs and metrics; an
 * app that does not import them does not carry their code. Importing it does nothing by itself.
 */
export * from './errors.js';
export { getGlobalScope, setAttribute, setAttributes } from './sdk.js';
export {
  browserTracingIntegration,
  reportPageLoaded,
  setBrowserTracingRoute,
  startBrowserTracingNavigationSpan,
  startBrowserTracingPageLoadSpan,
} from './tracing/browser-tracing.js';
export type { BrowserTracingOptions } from './tracing/browser-tracing.js';
export type { LinkPreviousTrace } from './tracing/previous-trace.js';
export type { RequestTracingOptions } from './tracing/requests.js';
export type { FinalWebVital } from './tracing/web-vitals.js';
export { consoleLoggingIntegration } from './console-logs.js';
export type { ConsoleLoggingOptions } from './console-logs.js';
export { createConsolaReporter } from '@probara/error-core';
export type {
  ConsolaLog,
  ConsolaReporter,
  ConsolaReporterOptions,
  ConsoleLogLevel,
} from '@probara/error-core';
export { browserProfilingIntegration, uiProfiler } from './profiling.js';
export { elementTimingIntegration } from './tracing/element-timing.js';
export { interactionsIntegration } from './tracing/interactions.js';
export { userTimingIntegration } from './tracing/user-timing.js';
export {
  continueTrace,
  getActiveSpan,
  getRootSpan,
  getTraceData,
  getTraceMetaTags,
  logger,
  metrics,
  setHttpStatus,
  setMeasurement,
  spanToJSON,
  startInactiveSpan,
  startNewTrace,
  startSpan,
  startSpanManual,
  suppressTracing,
  updateSpanName,
  withActiveSpan,
} from '@probara/error-core';
export type {
  AttributeValue,
  AttributeWithUnit,
  Attributes,
  CollectBehavior,
  DataCollectionOptions,
  FormattedMessage,
  IgnoreSpanRule,
  IncomingTrace,
  Log,
  LogLevel,
  Logger,
  Metric,
  MetricOptions,
  MetricType,
  SamplingContext,
  Span,
  SpanJson,
  SpanLink,
  SpanStatus,
  SpanTime,
  SpanView,
  StartSpanOptions,
  TelemetryOptions,
  TraceData,
  TracesSampler,
  TypedAttribute,
  TypedAttributes,
} from '@probara/error-core';
