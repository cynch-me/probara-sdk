/**
 * What the requests this process makes have in common, whatever client makes them: which are left
 * alone, the span of each, and the trace headers they carry.
 */
import {
  BAGGAGE_HEADER,
  TRACEPARENT_HEADER,
  TRACE_HEADER,
  RecordingSpan,
  isTracingSuppressed,
  matchesPropagationTarget,
  startInactiveSpan,
  traceHeaders,
  type Attributes,
  type Client,
} from '@probara/error-core';
import { urlAttributes } from '../privacy.js';
import { ingestUrls } from '../sdk.js';
import { attempt } from './lifecycle.js';

export interface OutgoingOptions {
  /** Requests that get no span nor trace headers: called with their URL. */
  ignoreOutgoingRequests?: (url: string, request: { method: string }) => boolean;
  /** Hands the trace to the services called, as `tracePropagationTargets` says: on unless false. */
  tracePropagation?: boolean;
  /** Records a span for each request: on unless false. */
  spans?: boolean;
}

export interface OutgoingRequest {
  method: string;
  url: string;
  origin: string;
  attributes?: Attributes;
}

const METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'DELETE',
  'CONNECT',
  'OPTIONS',
  'TRACE',
  'PATCH',
  'QUERY',
]);

/** Whether the SDK leaves the request alone: one of its own, or one the options leave out. */
export function isLeftAlone(options: OutgoingOptions, method: string, url: string): boolean {
  if (isTracingSuppressed() || ingestUrls().some((ingest) => url.startsWith(ingest))) return true;
  return attempt(() => options.ignoreOutgoingRequests?.(url, { method })) === true;
}

/** A span for the request inside the active one; nothing when there is none, or none is recorded. */
export function outgoingSpan(
  client: Client,
  options: OutgoingOptions,
  { method, url, origin, attributes }: OutgoingRequest,
): RecordingSpan | undefined {
  if (options.spans === false) return undefined;
  const known = method.toUpperCase();
  const parsed = attempt(() => new URL(url));
  const port = parsed?.port ?? '';
  const span = startInactiveSpan({
    name: `${known} ${parsed?.hostname ?? ''}`.trim(),
    op: 'http.client',
    onlyIfParent: true,
    attributes: {
      'sentry.origin': origin,
      'sentry.kind': 'client',
      'http.request.method': METHODS.has(known) ? known : '_OTHER',
      'http.request.method_original': METHODS.has(method) ? undefined : method,
      ...urlAttributes(url, client.telemetry.dataCollection.urlQueryParams),
      'url.domain': parsed?.hostname,
      'server.address': parsed?.hostname,
      'server.port':
        port !== '' ? Number(port) : parsed?.protocol === 'https:' ? 443 : parsed && 80,
      ...attributes,
    },
  });
  return span instanceof RecordingSpan ? span : undefined;
}

/**
 * The headers that hand the trace to the service called, whole values that replace those the
 * request has; none when it already names a trace or its URL is not a propagation target.
 */
export function propagatedHeaders(
  client: Client,
  options: OutgoingOptions,
  url: string,
  current: (name: string) => string | undefined,
  span: RecordingSpan | undefined,
): [name: string, value: string][] {
  if (options.tracePropagation === false) return [];
  const targets = client.telemetry.options.tracePropagationTargets;
  if (targets !== undefined && !matchesPropagationTarget(url, targets)) return [];
  const baggage = current(BAGGAGE_HEADER);
  const added = traceHeaders(client, { sentryTrace: current(TRACE_HEADER), baggage }, span);
  return (Object.entries(added) as [string, string][]).flatMap(([name, value]) => {
    if (name === TRACEPARENT_HEADER && current(name) !== undefined) return [];
    return [
      [name, name === BAGGAGE_HEADER && baggage !== undefined ? `${baggage},${value}` : value],
    ];
  });
}

/** Marks `span` with what its request failed with; giving up on a request is not a failure. */
export function failSpan(span: RecordingSpan | undefined, error: unknown): void {
  if (span === undefined || isAbort(error)) return;
  span.setStatus({
    code: 2,
    message: error instanceof Error && error.message !== '' ? error.message : 'internal_error',
  });
}

function isAbort(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return name === 'AbortError' || code === 'ABORT_ERR' || code === 'UND_ERR_ABORTED';
}

export function sizeOf(header: unknown): number | undefined {
  const size = typeof header === 'string' ? Number(header) : Number.NaN;
  return Number.isInteger(size) && size >= 0 ? size : undefined;
}
