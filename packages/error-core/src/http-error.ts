/**
 * The event of a failed HTTP request an SDK made (browser fetch and XHR, Angular's HttpClient,
 * Node's fetch): titled and grouped by its method, its path template and its status.
 */
import type { TraceContext } from './propagation.js';
import type { ProbaraEvent } from './types.js';

/** The longest response excerpt an event carries. */
export const RESPONSE_EXCERPT_MAX_LENGTH = 4096;
/** The most of a response body read before it is scrubbed and cut. */
export const RESPONSE_READ_MAX_LENGTH = 64 * 1024;

const ID_SEGMENTS = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9A-HJKMNP-TV-Z]{26}$/i,
  /^[0-9a-f]{8,}$/i,
];

function isIdSegment(segment: string): boolean {
  if (ID_SEGMENTS.some((pattern) => pattern.test(segment))) return true;
  return segment.length >= 16 && /[A-Za-z]/.test(segment) && /\d/.test(segment);
}

/**
 * The path of `url` without origin, query or fragment, each segment that is an id (digits, a UUID,
 * a ULID, hex of 8 characters or more, or 16 characters or more mixing letters and digits) as
 * `{id}`.
 */
export function httpPathTemplate(url: string): string {
  const withoutOrigin = url.replace(/^(?:[a-z][a-z\d+.-]*:)?\/\/[^/?#]*/i, '');
  const path = (withoutOrigin.split(/[?#]/)[0] ?? '').replace(/^(?!\/)/, '/');
  const template = path
    .split('/')
    .map((segment) => (segment !== '' && isIdSegment(segment) ? '{id}' : segment))
    .join('/');
  return template === '' ? '/' : template;
}

/** JSON, XML and text: the response bodies an excerpt is read from. */
export function isTextContentType(contentType: string | null | undefined): boolean {
  const mime = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    mime === 'application/json' ||
    mime.endsWith('+json') ||
    mime.startsWith('text/') ||
    mime === 'application/xml' ||
    mime.endsWith('+xml')
  );
}

/** `contexts.response` additions: the scrubbed excerpt, and whether it was cut. */
export interface ResponseExcerpt {
  data: string;
  data_truncated?: true;
}

/** `text` scrubbed and cut to `RESPONSE_EXCERPT_MAX_LENGTH`; `undefined` for an empty body. */
export function responseExcerpt(
  text: string,
  scrub: (text: string) => string,
  truncated = false,
): ResponseExcerpt | undefined {
  if (text === '') return undefined;
  const clean = scrub(text.slice(0, RESPONSE_READ_MAX_LENGTH));
  const cut =
    truncated ||
    text.length > RESPONSE_READ_MAX_LENGTH ||
    clean.length > RESPONSE_EXCERPT_MAX_LENGTH;
  return cut
    ? { data: clean.slice(0, RESPONSE_EXCERPT_MAX_LENGTH), data_truncated: true }
    : { data: clean };
}

export interface HttpClientError {
  /** Already redacted. */
  url: string;
  method: string;
  status: number;
  response?: ResponseExcerpt;
  /** The trace and span the request was sent with. */
  trace?: TraceContext;
}

/** The event of a failed request: `POST /pm_upload_bulk → 500`, grouped by method, path and status. */
export function httpClientErrorEvent(error: HttpClientError, mechanism: string): ProbaraEvent {
  const method = error.method.toUpperCase();
  const path = httpPathTemplate(error.url);
  const transaction = `${method} ${path}`;
  const status = String(error.status);
  return {
    level: 'error',
    exception: {
      values: [
        {
          type: 'Error',
          value: `${transaction} → ${status}`,
          mechanism: { type: mechanism, handled: false, synthetic: true },
        },
      ],
    },
    transaction,
    fingerprint: ['{{ default }}', method, path, status],
    request: { url: error.url, method },
    contexts: {
      response: { status_code: error.status, ...error.response },
      ...(error.trace === undefined ? {} : { trace: { ...error.trace } }),
    },
  };
}
