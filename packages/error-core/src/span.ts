import type {
  AttributeValue,
  Attributes,
  AttributeWithUnit,
  TypedAttributes,
} from './attributes.js';
import type { Pattern } from './filters.js';
import type { DynamicSamplingContext } from './propagation.js';
import type { ActiveSpan, Scope, SpanContext } from './scope.js';
import type { DiscardReason } from './transport.js';

/** Seconds or milliseconds since the epoch, a `Date`, or the seconds and nanoseconds of `hrtime`. */
export type SpanTime = number | Date | readonly [seconds: number, nanoseconds: number];

export const STATUS_UNSET = 0;
export const STATUS_OK = 1;
export const STATUS_ERROR = 2;

export interface SpanStatus {
  /** 0 unset, 1 ok, 2 error. */
  code: 0 | 1 | 2;
  /** What went wrong, such as `not_found`; `cancelled` counts as ok. */
  message?: string;
}

export interface SpanLink {
  context: { traceId: string; spanId: string; traceFlags?: number };
  attributes?: Attributes;
}

export interface Span {
  spanContext(): SpanContext;
  /** Ends the span, now unless a time is given; only the first call counts. */
  end(endTime?: SpanTime): void;
  /** Sets an attribute, or removes it with `undefined`. */
  setAttribute(key: string, value: AttributeValue | AttributeWithUnit | undefined): this;
  setAttributes(attributes: Attributes): this;
  setStatus(status: SpanStatus): this;
  updateName(name: string): this;
  /** Whether the span will be sent once it ends. */
  isRecording(): boolean;
  addLink(link: SpanLink): this;
  addLinks(links: readonly SpanLink[]): this;
  /** Does nothing: spans have no events. */
  addEvent(...ignored: unknown[]): this;
  /** Does nothing: `captureException` reports errors, with the span they happened in. */
  recordException(...ignored: unknown[]): void;
}

/** A span as it is sent. Times are seconds since the epoch. */
export interface SpanJson {
  name: string;
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  start_timestamp: number;
  end_timestamp: number;
  /** The first span of the trace in this service. */
  is_segment: boolean;
  status: 'ok' | 'error';
  attributes: TypedAttributes;
  links?: {
    trace_id: string;
    span_id: string;
    sampled: boolean;
    attributes?: TypedAttributes;
  }[];
}

/** What `spanToJSON` reads of a span, finished or not. */
export interface SpanView {
  description?: string;
  op?: string;
  origin?: string;
  status?: string;
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  start_timestamp?: number;
  /** When it ended. */
  timestamp?: number;
  is_segment?: boolean;
  data: Attributes;
}

/** Matches a span by its name, or by all of what is given. */
export type IgnoreSpanRule =
  Pattern | { name?: Pattern; op?: Pattern; attributes?: Record<string, Pattern | AttributeValue> };

const MAX_SECONDS = 9_999_999_999;
const NANOSECONDS = 1_000_000_000;

export function secondsOf(time: SpanTime): number {
  if (typeof time === 'number') return time > MAX_SECONDS ? time / 1000 : time;
  if (time instanceof Date) return time.getTime() / 1000;
  return time[0] + time[1] / NANOSECONDS;
}

/** What the spans of a trace in this service share. */
export interface SharedTrace {
  /** The header of the envelopes and requests; what was sent once no longer changes. */
  dsc(): DynamicSamplingContext;
  freeze(): DynamicSamplingContext;
  readonly sampleRate: number | undefined;
}

export interface SpanInit {
  name: string;
  attributes: Attributes;
  links: readonly SpanLink[];
  start: number;
  now: () => number;
  traceId: string;
  spanId: string;
  parentSpanId: string | undefined;
  /** The span whose segment this one is in; none for a segment. */
  parent: RecordingSpan | undefined;
  trace: SharedTrace;
  /** Its attributes go with the span. */
  scope: Scope;
  onEnd: (span: RecordingSpan) => void;
}

/** The name an app gave a span, as text; empty when it gave something that has none. */
export function spanName(name: unknown): string {
  if (typeof name === 'string') return name;
  return typeof name === 'number' || typeof name === 'boolean' ? String(name) : '';
}

export class RecordingSpan implements Span, ActiveSpan {
  readonly parentSpanId: string | undefined;
  readonly segment: RecordingSpan;
  readonly trace: SharedTrace;
  readonly scope: Scope;
  readonly start: number;
  /** Changes when the span ends, just before it does. */
  beforeEnd: ((end: number) => number) | undefined;
  readonly #init: SpanInit;
  #name: string;
  #attributes: Attributes;
  #links: SpanLink[];
  #status: SpanStatus = { code: STATUS_UNSET };
  #end: number | undefined;

  constructor(init: SpanInit) {
    this.#init = init;
    this.#name = init.name;
    this.#attributes = { ...init.attributes };
    this.#links = [...init.links];
    this.parentSpanId = init.parentSpanId;
    this.segment = init.parent?.segment ?? this;
    this.trace = init.trace;
    this.scope = init.scope;
    this.start = init.start;
  }

  get name(): string {
    return this.#name;
  }

  get status(): SpanStatus {
    return this.#status;
  }

  get ended(): number | undefined {
    return this.#end;
  }

  get links(): readonly SpanLink[] {
    return this.#links;
  }

  get attributes(): Attributes {
    return { ...this.#attributes };
  }

  spanContext(): SpanContext {
    return { traceId: this.#init.traceId, spanId: this.#init.spanId, traceFlags: 1 };
  }

  dynamicSamplingContext(): DynamicSamplingContext {
    return this.trace.dsc();
  }

  end(endTime?: SpanTime): void {
    if (this.#end !== undefined) return;
    const { beforeEnd } = this;
    this.beforeEnd = undefined;
    const asked = endTime === undefined ? this.#init.now() : secondsOf(endTime);
    const end = Math.max(this.start, Number.isFinite(asked) ? asked : this.#init.now());
    const changed = beforeEnd?.(end) ?? end;
    this.#end = changed;
    this.#init.onEnd(this);
  }

  setAttribute(key: string, value: AttributeValue | AttributeWithUnit | undefined): this {
    this.#attributes[key] = value;
    return this;
  }

  setAttributes(attributes: Attributes): this {
    Object.assign(this.#attributes, attributes);
    return this;
  }

  setStatus(status: SpanStatus): this {
    this.#status = { ...status };
    return this;
  }

  updateName(name: string): this {
    this.#name = spanName(name);
    return this;
  }

  isRecording(): boolean {
    return this.#end === undefined;
  }

  addLink(link: SpanLink): this {
    this.#links.push(link);
    return this;
  }

  addLinks(links: readonly SpanLink[]): this {
    this.#links.push(...links);
    return this;
  }

  addEvent(): this {
    return this;
  }

  recordException(): void {
    return;
  }
}

/** A span that is never sent. */
export class NonRecordingSpan implements Span, ActiveSpan {
  /** Why its trace is dropped, and its children with it; `undefined` when only it is left out. */
  readonly dropped: DiscardReason | undefined;
  /** The span the children of one left out belong to. */
  readonly standsFor: RecordingSpan | undefined;
  readonly #context: SpanContext;

  constructor(
    ids: { traceId: string; spanId: string },
    fate: { dropped?: DiscardReason | undefined; standsFor?: RecordingSpan | undefined } = {},
  ) {
    this.#context = { ...ids, traceFlags: 0 };
    this.dropped = fate.dropped;
    this.standsFor = fate.standsFor;
  }

  spanContext(): SpanContext {
    return { ...this.#context };
  }

  dynamicSamplingContext(): undefined {
    return undefined;
  }

  end(): void {
    return;
  }

  setAttribute(): this {
    return this;
  }

  setAttributes(): this {
    return this;
  }

  setStatus(): this {
    return this;
  }

  updateName(): this {
    return this;
  }

  isRecording(): boolean {
    return false;
  }

  addLink(): this {
    return this;
  }

  addLinks(): this {
    return this;
  }

  addEvent(): this {
    return this;
  }

  recordException(): void {
    return;
  }
}

function statusText({ code, message }: SpanStatus): string | undefined {
  if (code === STATUS_UNSET) return undefined;
  return code === STATUS_OK ? 'ok' : (message ?? 'internal_error');
}

export function spanToJSON(span: Span): SpanView {
  const { traceId, spanId } = span.spanContext();
  if (!(span instanceof RecordingSpan)) return { trace_id: traceId, span_id: spanId, data: {} };
  const data = span.attributes;
  const op = data['sentry.op'];
  const origin = data['sentry.origin'];
  const status = statusText(span.status);
  return {
    description: span.name,
    ...(typeof op === 'string' ? { op } : {}),
    ...(typeof origin === 'string' ? { origin } : {}),
    ...(status === undefined ? {} : { status }),
    trace_id: traceId,
    span_id: spanId,
    ...(span.parentSpanId === undefined ? {} : { parent_span_id: span.parentSpanId }),
    start_timestamp: span.start,
    ...(span.ended === undefined ? {} : { timestamp: span.ended }),
    is_segment: span.segment === span,
    data,
  };
}

const HTTP_STATUSES: Readonly<Record<number, string>> = /* @__PURE__ */ Object.freeze({
  401: 'unauthenticated',
  403: 'permission_denied',
  404: 'not_found',
  409: 'already_exists',
  413: 'failed_precondition',
  429: 'resource_exhausted',
  499: 'cancelled',
  501: 'unimplemented',
  503: 'unavailable',
  504: 'deadline_exceeded',
});

/** The status of a span whose request was answered with the HTTP `status`. */
export function spanStatusOfHttp(status: number): SpanStatus {
  if (status >= 100 && status < 400) return { code: STATUS_OK };
  const usual = status >= 500 ? 'internal_error' : 'invalid_argument';
  return { code: STATUS_ERROR, message: HTTP_STATUSES[status] ?? usual };
}

/** Records on `span` the HTTP `status` its request was answered with. */
export function setHttpStatus(span: Span, status: number): void {
  span.setAttribute('http.response.status_code', status);
  span.setStatus(spanStatusOfHttp(status));
}
