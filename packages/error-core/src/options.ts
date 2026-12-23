import type { Attributes } from './attributes.js';
import type { DataCollectionOptions } from './data-collection.js';
import type { Pattern } from './filters.js';
import type { Log } from './logs.js';
import type { Metric } from './metrics.js';
import type { IgnoreSpanRule, SpanJson } from './span.js';
import type { RequestInfo } from './types.js';

/** What `tracesSampler` reads to decide on a trace. */
export interface SamplingContext {
  /** The name of the span that starts the trace here. */
  name: string;
  attributes: Attributes;
  /** The decision of the service that started the trace. */
  parentSampled?: boolean;
  parentSampleRate?: number;
  normalizedRequest?: RequestInfo;
  /** The page's `location`, in a browser. */
  location?: unknown;
  /** The rate of the service that started the trace, else its decision, else `fallback`. */
  inheritOrSampleWith: (fallback: number) => number;
}

export type TracesSampler = (context: SamplingContext) => number | boolean;

export interface TelemetryOptions {
  /** The share of traces sent, from 0 to 1. Tracing is off without this nor `tracesSampler`. */
  tracesSampleRate?: number;
  /** Decides on each trace, with a rate or `true` or `false`, instead of `tracesSampleRate`. */
  tracesSampler?: TracesSampler;
  /**
   * The URLs whose requests carry the trace: strings match any part of the URL, ignoring case. In
   * a browser, requests to the page's own origin unless given; on a server, all of them.
   */
  tracePropagationTargets?: readonly Pattern[];
  /** Adds the W3C `traceparent` header beside `sentry-trace`. Off unless true. */
  propagateTraceparent?: boolean;
  /** Starts a new trace for a request that does not name the same organization. Off unless true. */
  strictTraceContinuation?: boolean;
  /** The organization traces belong to; the `o<id>.` label of the DSN's host unless given. */
  orgId?: string | number;
  /** Children of a span become children of its root: on in a browser, off on a server. */
  parentSpanIsAlwaysRootSpan?: boolean;
  /** Spans never sent; ignoring the first span of a trace ignores its children too. */
  ignoreSpans?: readonly IgnoreSpanRule[];
  /** Changes a span before it is sent; it cannot drop it. A span it throws on is left out. */
  beforeSendSpan?: (span: SpanJson) => SpanJson;
  /** Changes a log before it is sent, or drops it with `null`. */
  beforeSendLog?: (log: Log) => Log | null;
  /** Changes a metric before it is sent, or drops it with `null`. */
  beforeSendMetric?: (metric: Metric) => Metric | null;
  /**
   * The share of sessions profiled, from 0 to 1: page loads in a browser, processes on a server. It
   * is drawn once, as the SDK starts, and needs the profiling integration. 0 unless given.
   */
  profileSessionSampleRate?: number;
  /**
   * When a profiled session records: between `startProfiler` and `stopProfiler` with `manual`, the
   * default, or while a sampled trace is open with `trace`, which needs tracing.
   */
  profileLifecycle?: 'manual' | 'trace';
  /** What the SDK collects by itself; nothing personal nor any content unless asked for. */
  dataCollection?: DataCollectionOptions;
}

const TELEMETRY_OPTIONS = [
  'tracesSampleRate',
  'tracesSampler',
  'tracePropagationTargets',
  'propagateTraceparent',
  'strictTraceContinuation',
  'orgId',
  'parentSpanIsAlwaysRootSpan',
  'ignoreSpans',
  'beforeSendSpan',
  'beforeSendLog',
  'beforeSendMetric',
  'dataCollection',
  'profileSessionSampleRate',
  'profileLifecycle',
] as const satisfies readonly (keyof TelemetryOptions)[];

/** Those of `options` named in `keys` that have a value. */
export function optionsGiven<T extends object, K extends keyof T>(
  options: T,
  keys: readonly K[],
): { [Key in K]?: Exclude<T[Key], undefined> } {
  return Object.fromEntries(
    keys.filter((key) => options[key] !== undefined).map((key) => [key, options[key]]),
  ) as { [Key in K]?: Exclude<T[Key], undefined> };
}

/** The telemetry options given in `options`. */
export function telemetryOptions(options: TelemetryOptions): TelemetryOptions {
  return optionsGiven(options, TELEMETRY_OPTIONS);
}

/** Whether spans are recorded: a rate of 0 counts as on. */
export function isTracingEnabled(options: TelemetryOptions): boolean {
  return options.tracesSampleRate !== undefined || options.tracesSampler !== undefined;
}
