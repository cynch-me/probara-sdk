import type { Attributes } from './attributes.js';
import { isThenable } from './check-in.js';
import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import { isTracingEnabled } from './options.js';
import {
  continuedPropagationContext,
  newPropagationContext,
  newSpanId,
  newTraceId,
  type IncomingTrace,
  type PropagationContext,
} from './propagation.js';
import { decideSampling, decidedContext, isIgnoredSpan } from './sampling.js';
import { Scope, type ActiveSpan } from './scope.js';
import {
  NonRecordingSpan,
  RecordingSpan,
  STATUS_ERROR,
  secondsOf,
  spanName,
  type SharedTrace,
  type Span,
  type SpanLink,
  type SpanTime,
} from './span.js';
import { spanSenderOf, type SpanListener } from './span-sender.js';

export interface StartSpanOptions {
  name: string;
  /** What kind of work it is, such as `http.client` or `db.query`. */
  op?: string;
  attributes?: Attributes;
  /** When it started, now unless given. */
  startTime?: SpanTime;
  /** The active span unless given; `null` for none. */
  parentSpan?: Span | null;
  /** Runs with a copy of this scope instead of the current one. */
  scope?: Scope;
  /** Makes it the first span of its own, even inside another. */
  forceTransaction?: boolean;
  /** Records it only inside another span. */
  onlyIfParent?: boolean;
  links?: readonly SpanLink[];
}

export interface CreatedSpan {
  span: RecordingSpan | NonRecordingSpan;
  /** The trace of what runs in it, but the span itself. */
  propagation: PropagationContext;
}

/** The span `parent` holds the place of. */
function held(parent: ActiveSpan | Span | undefined): ActiveSpan | Span | undefined {
  return parent instanceof NonRecordingSpan && parent.dropped === undefined
    ? parent.standsFor
    : parent;
}

function parentsAreRoots({ telemetry }: Client): boolean {
  const { parentSpanIsAlwaysRootSpan, platform } = telemetry.options;
  return parentSpanIsAlwaysRootSpan ?? platform === 'browser';
}

/** A span of `scope`, or one that is never sent when tracing, sampling or the options say so. */
export function createSpan(client: Client, options: StartSpanOptions, scope: Scope): CreatedSpan {
  const host = client.telemetry;
  const implicit = options.parentSpan === undefined;
  const parent = held(implicit ? host.scopes.activeSpan(scope) : (options.parentSpan ?? undefined));
  const inside = parent instanceof RecordingSpan || parent instanceof NonRecordingSpan;
  const propagation = inside
    ? host.scopes.propagationOf(scope)
    : host.scopes.rootPropagation(scope);
  const traceId = inside ? parent.spanContext().traceId : propagation.traceId;
  const never = (
    fate: ConstructorParameters<typeof NonRecordingSpan>[1],
    changed = propagation,
  ): CreatedSpan => ({
    span: new NonRecordingSpan({ traceId, spanId: newSpanId() }, fate),
    propagation: changed,
  });

  if (scope.isTracingSuppressed() || !isTracingEnabled(host.options)) return never({});
  if (parent instanceof NonRecordingSpan) {
    host.record(parent.dropped ?? 'sample_rate', 'span', 1);
    return never({ dropped: parent.dropped });
  }
  const from = parent instanceof RecordingSpan ? parent : undefined;
  const recorded = implicit && parentsAreRoots(client) ? from?.segment : from;
  if (recorded === undefined && options.onlyIfParent === true) {
    host.record('no_parent_span', 'span', 1);
    return never({});
  }

  const name = spanName(options.name);
  const attributes: Attributes = {
    'sentry.origin': 'manual',
    ...options.attributes,
    ...(options.op === undefined ? {} : { 'sentry.op': options.op }),
  };
  const described = { name, attributes };
  const isSegment = recorded === undefined || options.forceTransaction === true;
  const refused = (rate?: number): PropagationContext => {
    const decision = { sampled: false, ...(rate === undefined ? {} : { rate }) };
    return {
      ...propagation,
      traceId,
      sampled: false,
      decided: true,
      dsc: propagation.dsc ?? decidedContext(host, propagation, decision, described),
    };
  };
  if (isIgnoredSpan(host.options.ignoreSpans, described)) {
    host.record('ignored', 'span', 1);
    return isSegment ? never({ dropped: 'ignored' }, refused()) : never({ standsFor: recorded });
  }

  let trace = recorded?.trace;
  if (trace === undefined) {
    const decision = decideSampling(host, scope, propagation, described);
    if (!decision.sampled) {
      host.record('sample_rate', 'span', 1);
      return never({ dropped: 'sample_rate' }, refused(decision.rate));
    }
    let frozen = propagation.dsc;
    const dsc: SharedTrace['dsc'] = () =>
      frozen ??
      decidedContext(host, propagation, decision, { name: span.name, attributes: span.attributes });
    trace = { dsc, freeze: () => (frozen ??= dsc()), sampleRate: decision.rate };
  }
  if (isSegment) attributes['sentry.sample_rate'] = trace.sampleRate;
  const sender = spanSenderOf(client);
  const span: RecordingSpan = new RecordingSpan({
    name,
    attributes,
    links: options.links ?? [],
    start: options.startTime === undefined ? host.timestamp() : secondsOf(options.startTime),
    now: () => host.timestamp(),
    traceId,
    spanId: newSpanId(),
    parentSpanId: recorded?.spanContext().spanId ?? propagation.parentSpanId,
    parent: isSegment ? undefined : recorded,
    trace,
    scope,
    onEnd: (ended) => {
      sender.ended(ended);
    },
  });
  sender.started(span);
  return { span, propagation };
}

function offSpan(): NonRecordingSpan {
  return new NonRecordingSpan({ traceId: newTraceId(), spanId: newSpanId() });
}

function markFailed(span: RecordingSpan | NonRecordingSpan): void {
  if (span instanceof RecordingSpan && span.status.code !== STATUS_ERROR) {
    span.setStatus({ code: STATUS_ERROR, message: 'internal_error' });
  }
}

function runInSpan<T>(options: StartSpanOptions, ends: boolean, callback: (span: Span) => T): T {
  const client = getCurrentClient();
  if (client === undefined) return callback(offSpan());
  const { scopes } = client.telemetry;
  const scope = options.scope === undefined ? scopes.forkThrough() : scopes.fork(options.scope);
  const { span, propagation } = createSpan(client, options, scope);
  if (propagation !== scopes.propagationOf(scope)) scope.setPropagationContext(propagation);
  const active = held(span) as ActiveSpan | undefined;
  if (active !== undefined) scope.setActiveSpan(active);
  return scopes.run(scope, () => {
    let result: T;
    try {
      result = callback(span);
    } catch (error) {
      markFailed(span);
      if (ends) span.end();
      throw error;
    }
    if (!isThenable(result)) {
      if (ends) span.end();
      return result;
    }
    const release = active === undefined ? () => undefined : scopes.holdSpan(active);
    return result.then(
      (value) => {
        release();
        if (ends) span.end();
        return value;
      },
      (error: unknown) => {
        release();
        markFailed(span);
        if (ends) span.end();
        throw error;
      },
    ) as T;
  });
}

/**
 * Runs `callback` in a new span, the active one meanwhile, and ends it when it returns or its
 * promise settles; an error marks it as failed and goes on.
 */
export function startSpan<T>(options: StartSpanOptions, callback: (span: Span) => T): T {
  return runInSpan(options, true, callback);
}

/** As `startSpan`, for a span `callback` ends itself with `finish`. */
export function startSpanManual<T>(
  options: StartSpanOptions,
  callback: (span: Span, finish: () => void) => T,
): T {
  return runInSpan(options, false, (span) =>
    callback(span, () => {
      span.end();
    }),
  );
}

/** A new span that never becomes the active one; the caller ends it. */
export function startInactiveSpan(options: StartSpanOptions): Span {
  const client = getCurrentClient();
  if (client === undefined) return offSpan();
  return createSpan(client, options, options.scope ?? client.scope).span;
}

export function getActiveSpan(): Span | undefined {
  const client = getCurrentClient();
  if (client === undefined) return undefined;
  const span = client.telemetry.scopes.activeSpan(client.scope);
  return span instanceof RecordingSpan || span instanceof NonRecordingSpan ? span : undefined;
}

/** The first span of the trace `span` is in, in this service. */
export function getRootSpan(span: Span): Span {
  return span instanceof RecordingSpan ? span.segment : span;
}

/** Runs `callback` with `span` as the active one, or none with `null`. */
export function withActiveSpan<T>(span: Span | null, callback: (scope: Scope) => T): T {
  return inFork((scope) => {
    scope.setActiveSpan(span === null ? null : ((held(span) as ActiveSpan | undefined) ?? null));
  }, callback);
}

function inFork<T>(prepare: (scope: Scope, client: Client) => void, run: (scope: Scope) => T): T {
  const client = getCurrentClient();
  if (client === undefined) return run(new Scope());
  const { scopes } = client.telemetry;
  const scope = scopes.forkThrough();
  prepare(scope, client);
  return scopes.run(scope, () => run(scope));
}

/** Runs `callback` without recording the spans started in it. */
export function suppressTracing<T>(callback: () => T): T {
  return inFork((scope) => {
    scope.setTracingSuppressed(true);
  }, callback);
}

/** Whether the spans started now are left out, as while the SDK itself sends. */
export function isTracingSuppressed(): boolean {
  return getCurrentClient()?.scope.isTracingSuppressed() ?? false;
}

/** Runs `callback` in a trace of its own. */
export function startNewTrace<T>(callback: () => T): T {
  return inFork((scope, client) => {
    scope.setActiveSpan(null).setPropagationContext(newPropagationContext(client.telemetry.random));
  }, callback);
}

/** The trace the headers of a request or the meta tags of a page name, as the options say. */
export function propagationContextOf(client: Client, incoming: IncomingTrace): PropagationContext {
  const { options, orgId, random } = client.telemetry;
  return continuedPropagationContext(incoming, {
    orgId,
    strict: options.strictTraceContinuation,
    random,
  });
}

/** Runs `callback` in the trace of the request whose headers are given, or in a new one. */
export function continueTrace<T>(incoming: IncomingTrace, callback: () => T): T {
  return inFork((scope, client) => {
    scope.setActiveSpan(null).setPropagationContext(propagationContextOf(client, incoming));
  }, callback);
}

/** Names `span` for good: no instrumentation renames it later. */
export function updateSpanName(span: Span, name: string): void {
  span.updateName(name);
  span.setAttribute('sentry.segment.name.source', 'custom');
}

/** Records a number on the first span of the active trace. */
export function setMeasurement(
  name: string,
  value: number,
  unit: string,
  span: Span | undefined = getActiveSpan(),
): void {
  if (span !== undefined) getRootSpan(span).setAttribute(name, { value, unit });
}

/** Calls `listener` with each span of `client` that starts, until the function returned is called. */
export function onSpanStart(client: Client, listener: SpanListener): () => void {
  return spanSenderOf(client).on('start', listener);
}

/** Calls `listener` with each span of `client` that ends, until the function returned is called. */
export function onSpanEnd(client: Client, listener: SpanListener): () => void {
  return spanSenderOf(client).on('end', listener);
}
