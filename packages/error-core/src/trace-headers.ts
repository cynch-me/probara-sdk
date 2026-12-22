import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import {
  BAGGAGE_HEADER,
  TRACEPARENT_HEADER,
  TRACE_HEADER,
  baggageAddition,
  newSpanId,
  sentryTraceHeader,
  traceparentHeader,
} from './propagation.js';
import type { ActiveSpan } from './scope.js';

export interface TraceData {
  'sentry-trace'?: string;
  baggage?: string;
  traceparent?: string;
}

/**
 * The headers to append to a request to carry the trace of `span`, the active one unless given;
 * `current` are those it already has, and nothing is added when it carries a trace,
 * nor while tracing is suppressed.
 */
export function traceHeaders(
  client: Client,
  current: { sentryTrace?: string | undefined; baggage?: string | undefined } = {},
  span?: ActiveSpan,
): TraceData {
  const scope = client.scope;
  if (current.sentryTrace !== undefined || scope.isTracingSuppressed()) return {};
  const { options, scopes, dynamicSamplingContext } = client.telemetry;
  const active = span ?? scopes.activeSpan(scope);
  const context = active?.spanContext();
  const recorded = context?.traceFlags === 1;
  const propagation = scopes.propagationOf(scope);
  const traceId = recorded ? context.traceId : propagation.traceId;
  const spanId = recorded ? context.spanId : newSpanId();
  const sampled = recorded ? true : propagation.sampled;
  const dsc =
    (recorded ? active?.dynamicSamplingContext() : undefined) ?? dynamicSamplingContext(scope);
  const baggage = baggageAddition(dsc, current.baggage);
  return {
    [TRACE_HEADER]: sentryTraceHeader(traceId, spanId, sampled),
    ...(baggage === undefined ? {} : { [BAGGAGE_HEADER]: baggage }),
    ...(options.propagateTraceparent === true
      ? { [TRACEPARENT_HEADER]: traceparentHeader(traceId, spanId, sampled) }
      : {}),
  };
}

/** The headers that carry the current trace, for a request the SDK does not make by itself. */
export function getTraceData(): TraceData {
  const client = getCurrentClient();
  return client === undefined ? {} : traceHeaders(client);
}

const ESCAPED: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '"': '&quot;',
  '<': '&lt;',
  '>': '&gt;',
};

/** The current trace as `<meta>` tags, for the page a server renders to continue it. */
export function getTraceMetaTags(): string {
  return Object.entries(getTraceData() as Record<string, string>)
    .map(([name, value]) => {
      const content = value.replace(/[&"<>]/g, (character) => ESCAPED[character] ?? character);
      return `<meta name="${name}" content="${content}"/>`;
    })
    .join('\n');
}
