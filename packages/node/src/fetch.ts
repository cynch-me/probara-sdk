/**
 * Outgoing `fetch` requests as breadcrumbs that carry the current trace, and failed requests to the configured targets as
 * events. 400, 401 and 404 are never events.
 */
import {
  BAGGAGE_HEADER,
  RESPONSE_EXCERPT_MAX_LENGTH,
  httpClientErrorEvent,
  TRACE_HEADER,
  isTextContentType,
  matchesPropagationTarget,
  responseExcerpt,
  traceHeaders,
  type Client,
  type Level,
  type Pattern,
} from '@probara/error-core';
import { scrubUrl } from './privacy.js';

/** HTTP statuses never sent as events, whatever `httpErrors` says. */
export const NEVER_CAPTURED_STATUSES: readonly number[] = Object.freeze([400, 401, 404]);

export interface HttpErrorRules {
  /** URLs whose failed responses are sent as events: prefixes or regular expressions. */
  targets: readonly Pattern[];
  /** Statuses or ranges sent: 500–599 unless given. */
  statuses?: readonly (number | readonly [number, number])[];
  /**
   * Adds an excerpt of the response body to the event as `contexts.response.data`: JSON, XML and
   * text bodies only, at most 4096 characters (`data_truncated` when cut), read from a clone so
   * the app's own read is unchanged. Off unless true.
   */
  captureResponseBody?: boolean;
}

function levelOf(status: number | null): Level {
  if (status === null || status >= 500) return 'error';
  return status >= 400 ? 'warning' : 'info';
}

function statusMatches(
  status: number,
  statuses: readonly (number | readonly [number, number])[],
): boolean {
  if (NEVER_CAPTURED_STATUSES.includes(status)) return false;
  return statuses.some((rule) =>
    typeof rule === 'number' ? rule === status : status >= rule[0] && status <= rule[1],
  );
}

function isTarget(url: string, targets: readonly Pattern[]): boolean {
  return targets.some((target) => {
    if (typeof target === 'string') return url.startsWith(target);
    target.lastIndex = 0;
    return target.test(url);
  });
}

function describeRequest(input: Parameters<typeof fetch>[0], init?: RequestInit) {
  if (input instanceof Request) return { url: input.url, method: init?.method ?? input.method };
  return { url: String(input), method: init?.method ?? 'GET' };
}

/** The first `length` characters of `response`'s body; the rest is never read, and cancelled. */
async function readUpTo(response: Response, length: number): Promise<string> {
  const body = response.body;
  if (body === null) return '';
  const reader = (body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < length) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      text += decoder.decode(value, { stream: true });
    }
    return text.slice(0, length);
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

/** `init` with the current trace added to the headers of the request. */
function withTrace(
  client: Client,
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
): RequestInit | undefined {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));
  const added = Object.entries(
    traceHeaders(client, {
      sentryTrace: headers.get(TRACE_HEADER) ?? undefined,
      baggage: headers.get(BAGGAGE_HEADER) ?? undefined,
    }),
  ) as [string, string][];
  if (added.length === 0) return init;
  for (const [name, value] of added) headers.append(name, value);
  return { ...init, headers };
}

/** Wraps the global `fetch`; returns what puts the original back. */
export function instrumentFetch(
  client: () => Client | undefined,
  rules: HttpErrorRules | undefined,
  ingest: string,
): () => void {
  const original = globalThis.fetch;
  if (typeof original !== 'function') return () => undefined;

  function record(url: string, method: string, response: Response | null): void {
    try {
      report(url, method, response);
    } catch {
      // Recording a request never breaks it.
    }
  }

  async function excerptOf(response: Response) {
    if (rules?.captureResponseBody !== true) return undefined;
    if (!isTextContentType(response.headers.get('content-type'))) return undefined;
    try {
      const text = await readUpTo(response.clone(), RESPONSE_EXCERPT_MAX_LENGTH + 1);
      return responseExcerpt(text, (kept) => kept);
    } catch {
      return undefined;
    }
  }

  function report(url: string, method: string, response: Response | null): void {
    const current = client();
    if (current === undefined) return;
    const status = response?.status ?? null;
    const safeUrl = scrubUrl(url, current.telemetry.dataCollection.urlQueryParams);
    const upper = method.toUpperCase();
    current.addBreadcrumb({
      type: 'http',
      category: 'fetch',
      level: levelOf(status),
      data: { method: upper, url: safeUrl, status_code: status },
    });
    if (rules === undefined || response === null || status === null) return;
    if (!statusMatches(status, rules.statuses ?? [[500, 599]])) return;
    if (!isTarget(url, rules.targets)) return;
    const send = (excerpt: Awaited<ReturnType<typeof excerptOf>>): void => {
      current.captureEvent(
        httpClientErrorEvent(
          {
            url: safeUrl,
            method: upper,
            status,
            ...(excerpt === undefined ? {} : { response: excerpt }),
          },
          'http.client',
        ),
        { mechanism: { type: 'http.client', handled: false } },
      );
    };
    if (rules.captureResponseBody !== true) {
      send(undefined);
      return;
    }
    void excerptOf(response).then(send, () => {
      send(undefined);
    });
  }

  function traced(
    url: string,
    input: Parameters<typeof fetch>[0],
    init: RequestInit | undefined,
  ): RequestInit | undefined {
    try {
      const current = client();
      if (current === undefined || url.startsWith(ingest)) return init;
      const targets = current.telemetry.options.tracePropagationTargets;
      if (targets !== undefined && !matchesPropagationTarget(url, targets)) return init;
      return withTrace(current, input, init);
    } catch {
      return init;
    }
  }

  const wrapped: typeof fetch = async (input, init) => {
    let described: { url: string; method: string } | undefined;
    try {
      described = describeRequest(input, init);
    } catch {
      described = undefined;
    }
    try {
      const response = await original(
        input,
        described === undefined ? init : traced(described.url, input, init),
      );
      if (described !== undefined) record(described.url, described.method, response);
      return response;
    } catch (error) {
      if (described !== undefined) record(described.url, described.method, null);
      throw error;
    }
  };
  globalThis.fetch = wrapped;
  return () => {
    if (globalThis.fetch === wrapped) globalThis.fetch = original;
  };
}
