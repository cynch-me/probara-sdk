import type { Pattern } from './filters.js';
import { randomId } from './ids.js';

/** The request header that names the trace, the span and whether the trace is sampled. */
export const TRACE_HEADER = 'sentry-trace';
/** The W3C header that carries what the service that started the trace says about it. */
export const BAGGAGE_HEADER = 'baggage';
/** The W3C trace header, added with `propagateTraceparent`. */
export const TRACEPARENT_HEADER = 'traceparent';
export const MAX_BAGGAGE_LENGTH = 8192;

const BAGGAGE_PREFIX = 'sentry-';
const SENTRY_TRACE = /^[ \t]*([0-9a-f]{32})(?:-([0-9a-f]{16}))?(?:-([01]))?[ \t]*$/;
const TRACEPARENT = /^[ \t]*[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(?:-.*)?[ \t]*$/;
const NO_ID = /^0+$/;
const RANDOM_DIGITS = 6;

/** `contexts.trace` of an event. */
export interface TraceContext {
  /** 32 lowercase hex characters. */
  trace_id: string;
  /** 16 lowercase hex characters. */
  span_id: string;
  /** The span this one continues, such as the browser request a server event happened in. */
  parent_span_id?: string;
}

/** What every service of a trace knows about it, by its `sentry-` baggage key. */
export type DynamicSamplingContext = Readonly<Record<string, string>>;

/** The trace a scope is in, and what an incoming request said about it. */
export interface PropagationContext {
  traceId: string;
  /** The span events carry while no span is active. */
  spanId: string;
  /** The span of the caller. */
  parentSpanId?: string;
  /** The decision taken for the trace, when one was. */
  sampled?: boolean;
  /** The decision was taken here, so the next spans of the trace follow it. */
  decided?: boolean;
  /** The number from 0 to 1 every service of the trace compares its rate with. */
  sampleRand: number;
  /** Frozen: what the service that started the trace said. */
  dsc?: DynamicSamplingContext;
}

export interface IncomingTrace {
  sentryTrace?: unknown;
  baggage?: unknown;
  traceparent?: unknown;
}

export interface TraceParent {
  traceId: string;
  spanId?: string;
  sampled?: boolean;
}

export function newTraceId(): string {
  return randomId();
}

export function newSpanId(): string {
  return randomId().slice(0, 16);
}

function roundedDown(value: number): number {
  const scale = 10 ** RANDOM_DIGITS;
  return Math.floor(value * scale) / scale;
}

export function newPropagationContext(random: () => number = Math.random): PropagationContext {
  return { traceId: newTraceId(), spanId: newSpanId(), sampleRand: roundedDown(random()) };
}

function headerText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? value.join(',') : undefined;
}

export function parseSentryTrace(value: unknown): TraceParent | undefined {
  const [, traceId, spanId, sampled] = SENTRY_TRACE.exec(headerText(value) ?? '') ?? [];
  if (traceId === undefined || NO_ID.test(traceId)) return undefined;
  return {
    traceId,
    ...(spanId === undefined ? {} : { spanId }),
    ...(sampled === undefined ? {} : { sampled: sampled === '1' }),
  };
}

export function parseTraceparent(value: unknown): TraceParent | undefined {
  const [, traceId, spanId, flags] = TRACEPARENT.exec(headerText(value) ?? '') ?? [];
  if (traceId === undefined || spanId === undefined || flags === undefined) return undefined;
  if (NO_ID.test(traceId) || NO_ID.test(spanId)) return undefined;
  return { traceId, spanId, sampled: (Number.parseInt(flags, 16) & 1) === 1 };
}

/** The trace and span a `sentry-trace` header names, as an event's `contexts.trace`. */
export function parseTraceHeader(value: unknown): TraceContext | undefined {
  const parent = parseSentryTrace(value);
  return parent?.spanId === undefined
    ? undefined
    : { trace_id: parent.traceId, span_id: parent.spanId };
}

export function sentryTraceHeader(traceId: string, spanId: string, sampled?: boolean): string {
  return sampled === undefined
    ? `${traceId}-${spanId}`
    : `${traceId}-${spanId}-${sampled ? '1' : '0'}`;
}

export function traceparentHeader(traceId: string, spanId: string, sampled?: boolean): string {
  return `00-${traceId}-${spanId}-${sampled === true ? '01' : '00'}`;
}

function decoded(text: string): string | undefined {
  try {
    return decodeURIComponent(text.trim());
  } catch {
    return undefined;
  }
}

/** The `sentry-` entries of a `baggage` header, without the prefix; `undefined` without any. */
export function parseBaggage(value: unknown): DynamicSamplingContext | undefined {
  const entries: [string, string][] = [];
  for (const member of (headerText(value) ?? '').split(',')) {
    const [pair = ''] = member.split(';');
    const at = pair.indexOf('=');
    if (at === -1) continue;
    const key = decoded(pair.slice(0, at));
    const text = decoded(pair.slice(at + 1));
    if (key?.startsWith(BAGGAGE_PREFIX) !== true || text === undefined) continue;
    entries.push([key.slice(BAGGAGE_PREFIX.length), text]);
  }
  return entries.length === 0 ? undefined : Object.freeze(Object.fromEntries(entries));
}

/**
 * The entries to append to the `baggage` header `current`, as much as its size allows;
 * `undefined` when it already carries a trace.
 */
export function baggageAddition(dsc: DynamicSamplingContext, current?: string): string | undefined {
  if (parseBaggage(current) !== undefined) return undefined;
  let room = MAX_BAGGAGE_LENGTH - (current === undefined ? 0 : current.length + 2);
  const members: string[] = [];
  for (const [key, value] of Object.entries(dsc)) {
    const member = `${BAGGAGE_PREFIX}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
    if (member.length > room) continue;
    members.push(member);
    room -= member.length + 1;
  }
  return members.length === 0 ? undefined : members.join(',');
}

function numberOf(text: string | undefined, max: number): number | undefined {
  if (text === undefined || text.trim() === '') return undefined;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= max ? value : undefined;
}

/** The rate the service that started the trace sampled it with. */
export function sampleRateOf(dsc: DynamicSamplingContext | undefined): number | undefined {
  return numberOf(dsc?.['sample_rate'], 1);
}

function continuedRandom(
  dsc: DynamicSamplingContext | undefined,
  sampled: boolean | undefined,
  random: () => number,
): number {
  const given = numberOf(dsc?.['sample_rand'], 1);
  if (given !== undefined && given < 1) return given;
  const rate = sampleRateOf(dsc);
  if (rate === undefined || sampled === undefined) return roundedDown(random());
  return roundedDown(sampled ? random() * rate : rate + random() * (1 - rate));
}

/** The trace an incoming request continues; a new one without a valid header or for another organization. */
export function continuedPropagationContext(
  incoming: IncomingTrace,
  options: { orgId?: string | undefined; strict?: boolean | undefined; random?: () => number } = {},
): PropagationContext {
  const random = options.random ?? Math.random;
  const parent = parseSentryTrace(incoming.sentryTrace) ?? parseTraceparent(incoming.traceparent);
  if (parent === undefined) return newPropagationContext(random);
  const baggage = parseBaggage(incoming.baggage);
  const dsc = baggage?.['trace_id'] === parent.traceId ? baggage : undefined;
  const theirs = dsc?.['org_id'];
  const ours = options.orgId;
  const known = theirs !== undefined && ours !== undefined;
  if (known ? theirs !== ours : options.strict === true && theirs !== ours) {
    return newPropagationContext(random);
  }
  return {
    traceId: parent.traceId,
    spanId: newSpanId(),
    sampleRand: continuedRandom(dsc, parent.sampled, random),
    ...(parent.spanId === undefined ? {} : { parentSpanId: parent.spanId }),
    ...(parent.sampled === undefined ? {} : { sampled: parent.sampled }),
    ...(dsc === undefined ? {} : { dsc }),
  };
}

/** Whether `url` is one of `targets`: a string matches any part of it, ignoring case. */
export function matchesPropagationTarget(url: string, targets: readonly Pattern[]): boolean {
  return targets.some((target) =>
    typeof target === 'string'
      ? url.toLowerCase().includes(target.toLowerCase())
      : new RegExp(target.source, `${target.flags.replace(/[giy]/g, '')}i`).test(url),
  );
}
