/** What is added to every event captured: user, tags, contexts, extra, level, fingerprint, breadcrumbs. */
import type { Attributes, AttributeValue, AttributeWithUnit } from './attributes.js';
import type { EventProcessor } from './integration.js';
import { withFeatureFlag, type FeatureFlag } from './integrations.js';
import type { DynamicSamplingContext, PropagationContext } from './propagation.js';
import type { Attachment, Breadcrumb, Level, ProbaraEvent, RequestInfo, User } from './types.js';

/** The ids of a span; `traceFlags` is 1 when it is recorded. */
export interface SpanContext {
  traceId: string;
  spanId: string;
  traceFlags: 0 | 1;
}

/** What a scope knows of the span it holds. */
export interface ActiveSpan {
  readonly parentSpanId?: string | undefined;
  spanContext(): SpanContext;
  /** What the headers of the requests made inside say about the trace. */
  dynamicSamplingContext(): DynamicSamplingContext | undefined;
}

export interface ScopeData {
  user?: User;
  tags?: Record<string, string>;
  contexts?: Record<string, Record<string, unknown>>;
  extra?: Record<string, unknown>;
  level?: Level;
  fingerprint?: string[];
  request?: RequestInfo;
  /** What the events happened in, such as the route `POST /orders/:id`. */
  transaction?: string;
  /** Sent with every span, log and metric. */
  attributes?: Attributes;
}

const USER_KEYS = ['id', 'username', 'segment', 'email', 'ip_address'] as const;

function userOf(user: User): User {
  const out: User = {};
  for (const key of USER_KEYS) {
    const value = user[key] as unknown;
    if (typeof value === 'string' || typeof value === 'number') out[key] = String(value);
  }
  return out;
}

export class Scope {
  #user: User | undefined;
  #tags: Record<string, string> = {};
  #contexts: Record<string, Record<string, unknown>> = {};
  #extra: Record<string, unknown> = {};
  #level: Level | undefined;
  #fingerprint: string[] | undefined;
  #breadcrumbs: Breadcrumb[] = [];
  #request: RequestInfo | undefined;
  #attachments: Attachment[] = [];
  #transaction: string | undefined;
  #processors: EventProcessor[] = [];
  #flags: FeatureFlag[] = [];
  #attributes: Attributes = {};
  #propagation: PropagationContext | undefined;
  #span: ActiveSpan | null | undefined;
  #tracingSuppressed = false;

  constructor(data: ScopeData = {}) {
    if (data.user !== undefined) this.setUser(data.user);
    if (data.tags !== undefined) this.setTags(data.tags);
    for (const [name, context] of Object.entries(data.contexts ?? {}))
      this.setContext(name, context);
    for (const [key, value] of Object.entries(data.extra ?? {})) this.setExtra(key, value);
    if (data.level !== undefined) this.setLevel(data.level);
    if (data.fingerprint !== undefined) this.setFingerprint(data.fingerprint);
    if (data.request !== undefined) this.setRequest(data.request);
    if (data.transaction !== undefined) this.setTransactionName(data.transaction);
    if (data.attributes !== undefined) this.setAttributes(data.attributes);
  }

  /** Sends `value` with every span, log and metric captured with this scope. */
  setAttribute(key: string, value: AttributeValue | AttributeWithUnit | undefined): this {
    this.#attributes[key] = value;
    return this;
  }

  setAttributes(attributes: Attributes): this {
    Object.assign(this.#attributes, attributes);
    return this;
  }

  removeAttribute(key: string): this {
    Reflect.deleteProperty(this.#attributes, key);
    return this;
  }

  getAttributes(): Attributes {
    return { ...this.#attributes };
  }

  clearAttributes(): this {
    this.#attributes = {};
    return this;
  }

  /** The trace of what this scope captures outside a span; the client's unless set. */
  setPropagationContext(context: PropagationContext): this {
    this.#propagation = { ...context };
    return this;
  }

  getPropagationContext(): PropagationContext | undefined {
    return this.#propagation === undefined ? undefined : { ...this.#propagation };
  }

  /** The span what this scope captures belongs to: `null` for none, `undefined` for the page's. */
  setActiveSpan(span: ActiveSpan | null | undefined): this {
    this.#span = span;
    return this;
  }

  getActiveSpan(): ActiveSpan | null | undefined {
    return this.#span;
  }

  setTracingSuppressed(suppressed: boolean): this {
    this.#tracingSuppressed = suppressed;
    return this;
  }

  isTracingSuppressed(): boolean {
    return this.#tracingSuppressed;
  }

  /** Names what the events captured with this scope happened in, such as a route; unless an event names it. */
  setTransactionName(name: string | undefined): this {
    this.#transaction = name;
    return this;
  }

  getTransactionName(): string | undefined {
    return this.#transaction;
  }

  /** Sets the user, or clears it with `null`; `email` and `ip_address` leave only with `sendDefaultPii`. */
  setUser(user: User | null): this {
    this.#user = user === null ? undefined : userOf(user);
    return this;
  }

  getUser(): User | undefined {
    return this.#user === undefined ? undefined : { ...this.#user };
  }

  setTag(key: string, value: string | number | boolean): this {
    this.#tags[key] = String(value);
    return this;
  }

  setTags(tags: Record<string, string | number | boolean>): this {
    for (const [key, value] of Object.entries(tags)) this.setTag(key, value);
    return this;
  }

  /** Sets a named context, or removes it with `null`. */
  setContext(name: string, context: Record<string, unknown> | null): this {
    if (context === null) Reflect.deleteProperty(this.#contexts, name);
    else this.#contexts[name] = { ...context };
    return this;
  }

  setExtra(key: string, value: unknown): this {
    this.#extra[key] = value;
    return this;
  }

  setExtras(extras: Record<string, unknown>): this {
    for (const [key, value] of Object.entries(extras)) this.setExtra(key, value);
    return this;
  }

  /** Every event captured with this scope gets this level. */
  setLevel(level: Level): this {
    this.#level = level;
    return this;
  }

  getLevel(): Level | undefined {
    return this.#level;
  }

  /** Groups the events captured with this scope by these parts; `{{ default }}` stands for the usual grouping. */
  setFingerprint(fingerprint: string[]): this {
    this.#fingerprint = [...fingerprint];
    return this;
  }

  /** The request the events captured with this scope happened in, or none with `null`. */
  setRequest(request: RequestInfo | null): this {
    this.#request =
      request === null
        ? undefined
        : {
            ...request,
            ...(request.headers === undefined ? {} : { headers: { ...request.headers } }),
          };
    return this;
  }

  /** Runs `processor` on the events captured with this scope, after the client's processors. */
  addEventProcessor(processor: EventProcessor): this {
    this.#processors.push(processor);
    return this;
  }

  /**
   * Records that the feature flag `name` evaluated to `result`: the events captured with this scope
   * list the last 100 flags evaluated in `contexts.flags.values`, the latest last.
   */
  addFeatureFlag(name: string, result: boolean): this {
    this.#flags = withFeatureFlag(this.#flags, name, result);
    return this;
  }

  getEventProcessors(): EventProcessor[] {
    return [...this.#processors];
  }

  getRequest(): RequestInfo | undefined {
    return this.#request === undefined ? undefined : { ...this.#request };
  }

  /**
   * Keeps `breadcrumb` in timestamp order, after those with the same timestamp, and the newest
   * `max` at most.
   */
  addBreadcrumb(breadcrumb: Breadcrumb, max: number): this {
    let index = this.#breadcrumbs.length;
    const at = breadcrumb.timestamp;
    while (at !== undefined && index > 0) {
      const before = this.#breadcrumbs[index - 1]?.timestamp;
      if (before === undefined || before <= at) break;
      index -= 1;
    }
    this.#breadcrumbs.splice(index, 0, breadcrumb);
    if (this.#breadcrumbs.length > max) this.#breadcrumbs.splice(0, this.#breadcrumbs.length - max);
    return this;
  }

  clearBreadcrumbs(): this {
    this.#breadcrumbs = [];
    return this;
  }

  /** Sends `attachment` with every later event captured with this scope. */
  addAttachment(attachment: Attachment): this {
    this.#attachments.push({ ...attachment });
    return this;
  }

  clearAttachments(): this {
    this.#attachments = [];
    return this;
  }

  getAttachments(): Attachment[] {
    return [...this.#attachments];
  }

  clone(): Scope {
    const copy = new Scope({
      tags: this.#tags,
      contexts: this.#contexts,
      extra: this.#extra,
      attributes: this.#attributes,
      ...(this.#user === undefined ? {} : { user: this.#user }),
      ...(this.#level === undefined ? {} : { level: this.#level }),
      ...(this.#fingerprint === undefined ? {} : { fingerprint: this.#fingerprint }),
      ...(this.#request === undefined ? {} : { request: this.#request }),
      ...(this.#transaction === undefined ? {} : { transaction: this.#transaction }),
    });
    copy.#breadcrumbs = [...this.#breadcrumbs];
    copy.#attachments = [...this.#attachments];
    copy.#processors = [...this.#processors];
    copy.#flags = [...this.#flags];
    copy.#propagation = this.#propagation;
    copy.#span = this.#span;
    copy.#tracingSuppressed = this.#tracingSuppressed;
    return copy;
  }

  /** `event` with the scope added; what the event sets itself wins, but the scope's level. */
  applyTo(event: ProbaraEvent): ProbaraEvent {
    const out: ProbaraEvent = { ...event };
    const tags = { ...this.#tags, ...event.tags };
    if (Object.keys(tags).length > 0) out.tags = tags;
    const flags =
      this.#flags.length === 0
        ? {}
        : { flags: { values: this.#flags.map((flag) => ({ ...flag })) } };
    const contexts = { ...this.#contexts, ...flags, ...event.contexts };
    if (Object.keys(contexts).length > 0) out.contexts = contexts;
    const extra = { ...this.#extra, ...event.extra };
    if (Object.keys(extra).length > 0) out.extra = extra;
    const user = event.user ?? this.#user;
    if (user !== undefined) out.user = userOf(user);
    if (this.#level !== undefined) out.level = this.#level;
    const fingerprint = event.fingerprint ?? this.#fingerprint;
    if (fingerprint !== undefined) out.fingerprint = [...fingerprint];
    if (out.transaction === undefined && this.#transaction !== undefined) {
      out.transaction = this.#transaction;
    }
    const request = event.request ?? this.#request;
    if (request !== undefined) out.request = request;
    const breadcrumbs = [...this.#breadcrumbs, ...(event.breadcrumbs?.values ?? [])];
    if (breadcrumbs.length > 0) out.breadcrumbs = { values: breadcrumbs };
    return out;
  }
}
