/**
 * The trace that links a browser's request to the server event it caused: the browser sends
 * `probara-trace: <trace_id>-<span_id>` and every event carries `contexts.trace`.
 */
import { randomId } from './ids.js';

/** The request header the browser adds and `@probara/node` reads. */
export const TRACE_HEADER = 'probara-trace';

/** `contexts.trace` of an event. */
export interface TraceContext {
  /** 32 lowercase hex characters. */
  trace_id: string;
  /** 16 lowercase hex characters. */
  span_id: string;
  /** The span of the browser request a server event continues. */
  parent_span_id?: string;
}

const HEADER = /^([0-9a-f]{32})-([0-9a-f]{16})$/;

export function newTraceId(): string {
  return randomId();
}

export function newSpanId(): string {
  return randomId().slice(0, 16);
}

/** A new trace with its own span. */
export function newTrace(): TraceContext {
  return { trace_id: newTraceId(), span_id: newSpanId() };
}

/** The value of the `probara-trace` header. */
export function traceHeaderValue(traceId: string, spanId: string): string {
  return `${traceId}-${spanId}`;
}

/** The trace and span a `probara-trace` header names, or `undefined` when it is not valid. */
export function parseTraceHeader(value: unknown): TraceContext | undefined {
  if (typeof value !== 'string') return undefined;
  const match = HEADER.exec(value);
  if (match === null) return undefined;
  return { trace_id: match[1] ?? '', span_id: match[2] ?? '' };
}

/** The trace of a server request: the incoming one continued with a new span, or a new one. */
export function traceFromHeader(value: unknown): TraceContext {
  const incoming = parseTraceHeader(value);
  if (incoming === undefined) return newTrace();
  return { trace_id: incoming.trace_id, parent_span_id: incoming.span_id, span_id: newSpanId() };
}
