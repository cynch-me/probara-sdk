/**
 * OpenTelemetry without a dependency on it. Its API keeps what an app registered in one global
 * object of a documented shape, the same for every copy of the API in the process: this reads the
 * span active there, or registers a tracer whose spans are those of this SDK.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  BAGGAGE_HEADER,
  NonRecordingSpan,
  RecordingSpan,
  TRACEPARENT_HEADER,
  TRACE_HEADER,
  continueTrace,
  getActiveSpan,
  getTraceData,
  parseSentryTrace,
  parseTraceparent,
  startInactiveSpan,
  startNewTrace,
  suppressTracing,
  withActiveSpan,
  type Attributes,
  type IncomingTrace,
  type Integration,
  type Span,
  type SpanLink,
  type SpanTime,
  type StartSpanOptions,
  type TraceContext,
} from '@probara/error-core';
import { isInsideModelCall } from './instrumentation/ai/model-call.js';
import { attempt, instrumentation } from './instrumentation/lifecycle.js';
import { scopeStorage } from './sdk.js';

const API = Symbol.for('opentelemetry.js.api.1');
const SPAN = Symbol.for('OpenTelemetry Context Key SPAN');
const SUPPRESSED = Symbol.for('OpenTelemetry SDK Context Key SUPPRESS_TRACING');

/** The API refuses what an older one registered, so this counts as newer than any of its major. */
const VERSION = '1.9999.0';

/** What the numbers the API gives each kind of span mean. */
const KINDS = ['internal', 'server', 'client', 'producer', 'consumer'] as const;

interface Context {
  getValue(key: symbol): unknown;
  setValue(key: symbol, value: unknown): Context;
  deleteValue(key: symbol): Context;
}

interface Registered {
  readonly version: string;
  trace?: unknown;
  context?: unknown;
  propagation?: unknown;
}

interface OtelSpanOptions {
  kind?: number;
  attributes?: Attributes;
  links?: readonly SpanLink[];
  startTime?: SpanTime;
  /** Starts a trace of its own. */
  root?: boolean;
}

type Callback = (...given: unknown[]) => unknown;

const global = globalThis as unknown as Record<symbol, Registered | undefined>;

/** The libraries that record the calls to a model which an integration of this SDK records too. */
const SELF_RECORDED = /^com\.anthropic\.sdk\b/;

/** The spans that stand for one of this SDK, by what a library was given to write to. */
const standIns = new WeakMap<object, Span>();

/** A span that writes nothing to `span`, which stays the parent of what runs inside. */
function standIn(span: Span): Span {
  const inert: Span = {
    spanContext: () => span.spanContext(),
    isRecording: () => false,
    end: () => undefined,
    recordException: () => undefined,
    setAttribute: () => inert,
    setAttributes: () => inert,
    setStatus: () => inert,
    updateName: () => inert,
    addLink: () => inert,
    addLinks: () => inert,
    addEvent: () => inert,
  };
  standIns.set(inert, span);
  return inert;
}

/** The traces that came from another service, by the span that stands for its caller. */
const remotes = new WeakMap<object, IncomingTrace>();

function contextOf(values: ReadonlyMap<symbol, unknown>): Context {
  const changed = (change: (copy: Map<symbol, unknown>) => void): Context => {
    const copy = new Map(values);
    change(copy);
    return contextOf(copy);
  };
  return {
    getValue: (key) => values.get(key),
    setValue: (key, value) => changed((copy) => copy.set(key, value)),
    deleteValue: (key) => changed((copy) => copy.delete(key)),
  };
}

const EMPTY = contextOf(new Map());

function ownSpan(value: unknown): Span | undefined {
  if (typeof value !== 'object' || value === null || remotes.has(value)) return undefined;
  const stoodFor = standIns.get(value);
  if (stoodFor !== undefined) return stoodFor;
  return value instanceof RecordingSpan || value instanceof NonRecordingSpan ? value : undefined;
}

/** The trace of a span that is not of this SDK. */
function incomingOf(value: unknown): IncomingTrace | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const known = remotes.get(value);
  if (known !== undefined) return known;
  const context = foreignContext(value);
  return context === undefined
    ? undefined
    : { sentryTrace: `${context.traceId}-${context.spanId}-${context.sampled ? '1' : '0'}` };
}

function foreignContext(
  span: unknown,
): { traceId: string; spanId: string; sampled: boolean } | undefined {
  const { traceId, spanId, traceFlags } =
    attempt(() => (span as Partial<Span> | undefined)?.spanContext?.()) ?? {};
  const named = parseSentryTrace(`${String(traceId)}-${String(spanId)}`);
  if (named?.spanId === undefined || /^0+$/.test(named.spanId)) return undefined;
  return {
    traceId: named.traceId,
    spanId: named.spanId,
    sampled: ((traceFlags ?? 0) & 1) === 1,
  };
}

/** Runs `callback` in the trace of `span`, a span of this SDK or of another service, or in none. */
function inTraceOf<T>(span: unknown, callback: () => T): T {
  const own = ownSpan(span);
  if (own !== undefined) return withActiveSpan(own, callback);
  const incoming = incomingOf(span);
  return incoming === undefined
    ? withActiveSpan(null, callback)
    : continueTrace(incoming, callback);
}

function contextManager() {
  const stored = new AsyncLocalStorage<Context>();
  const manager = {
    active(): Context {
      const context = stored.getStore() ?? EMPTY;
      const kept = context.getValue(SPAN);
      const active = getActiveSpan();
      if (active === undefined) {
        return ownSpan(kept) === undefined ? context : context.deleteValue(SPAN);
      }
      return active === ownSpan(kept) ? context : context.setValue(SPAN, active);
    },
    with(context: Context, callback: Callback, self?: unknown, ...given: unknown[]): unknown {
      const run = (): unknown => stored.run(context, () => Reflect.apply(callback, self, given));
      const traced = (): unknown => inTraceOf(context.getValue(SPAN), run);
      return context.getValue(SUPPRESSED) === true ? suppressTracing(traced) : traced();
    },
    bind(context: Context, target: unknown): unknown {
      if (typeof target !== 'function') return target;
      return function (this: unknown, ...given: unknown[]): unknown {
        return manager.with(context, target as Callback, this, ...given);
      };
    },
    /** Makes `context` active in what runs from now on, until the token is disposed of. */
    attach(context: Context): { dispose(): void } {
      const scopes = scopeStorage();
      const outer = [stored.getStore(), scopes?.getStore()] as const;
      const scope = manager.with(context, () => scopes?.getStore()) as (typeof outer)[1];
      const enter = ([entered, within]: typeof outer): void => {
        // Entering `undefined` leaves the storage empty, which its types do not say.
        stored.enterWith(entered as Context);
        scopes?.enterWith(within as NonNullable<typeof within>);
      };
      enter([context, scope]);
      let isDisposed = false;
      return {
        dispose() {
          if (isDisposed) return;
          isDisposed = true;
          enter(outer);
        },
      };
    },
    enable: () => manager,
    disable: () => manager,
  };
  return manager;
}

type ContextManager = ReturnType<typeof contextManager>;

function tracerOf(contexts: ContextManager, name: unknown, version: unknown) {
  const scope: Attributes = {
    ...(typeof name === 'string' && name !== '' ? { 'instrumentation.name': name } : {}),
    ...(typeof version === 'string' ? { 'instrumentation.version': version } : {}),
  };
  const tracer = {
    startSpan(
      spanName: string,
      options: OtelSpanOptions = {},
      context: Context = contexts.active(),
    ): Span {
      const parent = ownSpan(context.getValue(SPAN));
      const isRecorded = typeof name === 'string' && SELF_RECORDED.test(name);
      if (isRecorded && parent !== undefined && isInsideModelCall()) return standIn(parent);
      const kind = KINDS[options.kind ?? 0];
      const start = (parentSpan: Span | null): Span => {
        const asked: StartSpanOptions = {
          name: spanName,
          attributes: {
            ...scope,
            ...(kind === undefined ? {} : { 'sentry.kind': kind }),
            ...options.attributes,
          },
          parentSpan,
          ...(options.links === undefined ? {} : { links: options.links }),
          ...(options.startTime === undefined ? {} : { startTime: options.startTime }),
        };
        return startInactiveSpan(asked);
      };
      const started = (): Span => {
        if (options.root === true) return startNewTrace(() => start(null));
        return parent === undefined
          ? inTraceOf(context.getValue(SPAN), () => start(null))
          : start(parent);
      };
      return context.getValue(SUPPRESSED) === true ? suppressTracing(started) : started();
    },
    startActiveSpan(spanName: string, ...given: unknown[]): unknown {
      const callback = given.at(-1) as Callback;
      const options = given.length > 1 ? (given[0] as OtelSpanOptions | undefined) : undefined;
      const context =
        (given.length > 2 ? (given[1] as Context | undefined) : undefined) ?? contexts.active();
      const span = tracer.startSpan(spanName, options, context);
      return contexts.with(context.setValue(SPAN, span), callback, undefined, span);
    },
  };
  return tracer;
}

interface Getter {
  get(carrier: unknown, key: string): unknown;
}

interface Setter {
  set(carrier: unknown, key: string, value: string): void;
}

const propagator = {
  inject(context: Context, carrier: unknown, setter: Setter): void {
    if (context.getValue(SUPPRESSED) === true) return;
    const headers = inTraceOf(context.getValue(SPAN), getTraceData) as Record<string, string>;
    for (const [name, value] of Object.entries(headers)) setter.set(carrier, name, value);
  },
  extract(context: Context, carrier: unknown, getter: Getter): Context {
    const incoming: IncomingTrace = {
      sentryTrace: getter.get(carrier, TRACE_HEADER),
      baggage: getter.get(carrier, BAGGAGE_HEADER),
      traceparent: getter.get(carrier, TRACEPARENT_HEADER),
    };
    const caller = parseSentryTrace(incoming.sentryTrace) ?? parseTraceparent(incoming.traceparent);
    if (caller?.spanId === undefined) return context;
    const span = new NonRecordingSpan({ traceId: caller.traceId, spanId: caller.spanId });
    remotes.set(span, incoming);
    return context.setValue(SPAN, span);
  },
  fields: () => [TRACE_HEADER, BAGGAGE_HEADER, TRACEPARENT_HEADER],
};

/**
 * Registers a tracer whose spans are those of this SDK, for the code that speaks OpenTelemetry,
 * and returns what takes it back; `undefined` when the app registered one of its own.
 */
export function registerOpenTelemetry(): (() => void) | undefined {
  const known = global[API];
  if (known?.trace !== undefined || known?.context !== undefined) return undefined;
  const contexts = contextManager();
  const parts = {
    context: contexts,
    trace: {
      getTracer: (name?: unknown, version?: unknown) => tracerOf(contexts, name, version),
    },
    ...(known?.propagation === undefined ? { propagation: propagator } : {}),
  };
  const api = known ?? (global[API] = { version: VERSION });
  Object.assign(api, parts);
  return () => {
    if (known === undefined && global[API] === api) {
      global[API] = undefined;
      return;
    }
    for (const [name, part] of Object.entries(parts)) {
      const registered = api as unknown as Record<string, unknown>;
      if (registered[name] === part) registered[name] = undefined;
    }
  };
}

/** The trace of the span the app's own OpenTelemetry has active. */
function activeElsewhere(): TraceContext | undefined {
  return attempt(() => {
    const manager = global[API]?.context as Partial<ContextManager> | undefined;
    const active = foreignContext(manager?.active?.().getValue(SPAN));
    return active === undefined ? undefined : { trace_id: active.traceId, span_id: active.spanId };
  });
}

/**
 * Links errors, logs, metrics and check-ins to the span active in the OpenTelemetry the app set up
 * itself. For an app that sends its spans with an exporter, to `getOtlpTracesEndpoint` or elsewhere.
 */
export function openTelemetryIntegration(): Integration {
  return instrumentation('OpenTelemetry', (client) =>
    client.telemetry.scopes.followTrace(activeElsewhere),
  );
}
