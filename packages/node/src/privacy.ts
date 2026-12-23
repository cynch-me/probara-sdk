/**
 * What leaves the server about a request: no credentials, cookies or client IP addresses, and no
 * secrets in query strings.
 */
import {
  collects,
  type Attributes,
  type CollectBehavior,
  type DataCollection,
  type RequestInfo,
} from '@probara/error-core';

/** What the request of an event may carry. */
export type RequestCollection = Pick<
  DataCollection,
  'userInfo' | 'cookies' | 'httpHeaders' | 'urlQueryParams'
>;

/** What replaces a secret value. */
export const FILTERED = '[Filtered]';

const SECRET_QUERY_KEY =
  /pass|pwd|secret|token|api[-_]?key|auth|session|signature|credential|jwt|^(?:sig|sid|code|key|otp|state|ticket)$/i;

const SECRET_HEADER =
  /authorization|cookie|token|secret|password|api[-_]?key|session|auth|signature|csrf|xsrf/i;

/** Headers that carry the client's IP address. */
const IP_HEADERS = new Set([
  'x-forwarded-for',
  'x-real-ip',
  'forwarded',
  'cf-connecting-ip',
  'true-client-ip',
  'x-client-ip',
  'x-cluster-client-ip',
  'fastly-client-ip',
]);

/**
 * `url` with the values of secret query parameters, and of those `collected` leaves out, replaced
 * by `[Filtered]`; without its query string when it collects none, nor a fragment with values, as
 * the one that hands a token to a page.
 */
export function scrubUrl(url: string, collected: CollectBehavior = true): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.replace(/[?#].*$/s, '');
  }
  let changed = false;
  if (collected === false && parsed.search !== '') {
    parsed.search = '';
    changed = true;
  }
  if (parsed.hash.includes('=')) {
    parsed.hash = '';
    changed = true;
  }
  for (const key of new Set(parsed.searchParams.keys())) {
    if (!SECRET_QUERY_KEY.test(key) && collects(collected, key)) continue;
    parsed.searchParams.set(key, FILTERED);
    changed = true;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    parsed.username = '';
    parsed.password = '';
    changed = true;
  }
  return changed ? parsed.toString() : url;
}

type HeaderSource = Headers | Record<string, string | string[] | number | undefined>;

const VALUES = /[?#]\S*=|\/\/[^/\s]*@/;

/** `text` without the secrets of the URL it is, when it is one, such as `referer` or `location`. */
function scrubHeaderUrl(text: string, collected: CollectBehavior): string {
  return VALUES.test(text) ? scrubUrl(text, collected) : text;
}

/** `header` with the values of the cookies `collected` leaves out replaced by `[Filtered]`. */
function scrubCookies(header: string, collected: CollectBehavior): string {
  return header
    .split(';')
    .map((part) => {
      const [name = '', ...value] = part.trim().split('=');
      return collects(collected, name) ? [name, ...value].join('=') : `${name}=${FILTERED}`;
    })
    .join('; ');
}

/**
 * The headers safe to send: never credentials; cookies and the client's IP address only when
 * collected, and the values of the headers left out by a list replaced by `[Filtered]`.
 */
function scrubHeaders(
  headers: HeaderSource,
  { userInfo, cookies, httpHeaders, urlQueryParams }: RequestCollection,
  direction: 'request' | 'response' = 'request',
): Record<string, string> {
  const collected = httpHeaders[direction];
  const entries: [string, unknown][] =
    headers instanceof Headers ? [...headers.entries()] : Object.entries(headers);
  const out: Record<string, string> = {};
  for (const [rawName, value] of entries) {
    const name = rawName.toLowerCase();
    if (value === undefined) continue;
    const text = Array.isArray(value)
      ? value.join(name === 'cookie' ? '; ' : ', ')
      : typeof value === 'string' || typeof value === 'number'
        ? String(value)
        : undefined;
    if (text === undefined) continue;
    if (name === 'cookie') {
      if (cookies !== false) out[name] = scrubCookies(text, cookies);
    } else if (IP_HEADERS.has(name)) {
      if (userInfo) out[name] = text;
    } else if (collected !== false && !SECRET_HEADER.test(name)) {
      out[name] = collects(collected, name) ? scrubHeaderUrl(text, urlQueryParams) : FILTERED;
    }
  }
  return out;
}

/** The headers of a request or response as `http.<direction>.header.<name>`, scrubbed. */
export function headerAttributes(
  direction: 'request' | 'response',
  headers: HeaderSource,
  collection: RequestCollection,
): Attributes {
  const out: Attributes = {};
  for (const [name, value] of Object.entries(scrubHeaders(headers, collection, direction))) {
    if (!name.startsWith(':')) out[`http.${direction}.header.${name}`] = [value];
  }
  return out;
}

/** The address of the client the proxies in front of this server name, when they do. */
export function clientAddress(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  for (const name of IP_HEADERS) {
    const value = headers[name];
    const text = Array.isArray(value) ? value[0] : value;
    const first = text?.split(/[,;]/)[0]?.trim().replace(/^for=/i, '').replace(/"/g, '');
    if (first !== undefined && first !== '') return first;
  }
  return undefined;
}

/** `url` as the `url.*` attributes of a span, scrubbed; `data:` URLs without their content. */
export function urlAttributes(url: string, collected: CollectBehavior): Attributes {
  if (url.startsWith('data:')) {
    return { 'url.full': url.split(',')[0] ?? 'data:', 'url.scheme': 'data' };
  }
  const full = scrubUrl(url, collected);
  let parsed: URL;
  try {
    parsed = new URL(full);
  } catch {
    return { 'url.full': full };
  }
  return {
    'url.full': full,
    'url.scheme': parsed.protocol.replace(':', ''),
    'url.path': parsed.pathname,
    'url.query': parsed.search === '' ? undefined : parsed.search.slice(1),
    'url.fragment': parsed.hash === '' ? undefined : parsed.hash.slice(1),
  };
}

/** `url` split into the URL without query string and fragment, and the query string. */
function splitUrl(url: string): { url: string; query?: string } {
  const withoutFragment = url.split('#')[0] ?? '';
  const at = withoutFragment.indexOf('?');
  if (at === -1) return { url: withoutFragment };
  const query = withoutFragment.slice(at + 1);
  return query === ''
    ? { url: withoutFragment.slice(0, at) }
    : { url: withoutFragment.slice(0, at), query };
}

/** The request of an event: its method, its URL, its query string and its headers, scrubbed. */
export function requestInfo(
  method: string,
  url: string,
  headers: HeaderSource,
  collection: RequestCollection,
): RequestInfo {
  const split = splitUrl(scrubUrl(url, collection.urlQueryParams));
  return {
    method: method.toUpperCase(),
    url: split.url,
    ...(split.query === undefined ? {} : { query_string: split.query }),
    headers: scrubHeaders(headers, collection),
  };
}

/** How much of a request body events carry: none, 1000 or 10,000 characters, or all of it. */
export type RequestBodySize = 'none' | 'small' | 'medium' | 'always';

export const REQUEST_BODY_LIMITS: Readonly<Record<RequestBodySize, number>> = Object.freeze({
  none: 0,
  small: 1000,
  medium: 10_000,
  always: Number.POSITIVE_INFINITY,
});

const SECRET_DATA_KEY =
  /pass|secret|token|api[-_]?key|auth|session|signature|credential|jwt|cvv|cvc|card[-_]?number|^pin$/i;

const MAX_DATA_DEPTH = 10;

function scrubData(value: unknown, depth: number): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_DATA_DEPTH) return '[Object]';
  if (Array.isArray(value)) return value.map((item) => scrubData(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SECRET_DATA_KEY.test(key) ? FILTERED : scrubData(item, depth + 1);
  }
  return out;
}

function parsedText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return text;
  }
}

/**
 * The body an event carries: an object or array with the values of secret-named keys replaced by
 * `[Filtered]`, or text; cut to the characters `size` allows. Nothing for binary bodies or `none`.
 */
export function requestData(body: unknown, size: RequestBodySize): unknown {
  const limit = REQUEST_BODY_LIMITS[size];
  if (limit === 0 || body === undefined || body === null || body === '') return undefined;
  if (body instanceof Uint8Array || body instanceof ArrayBuffer) return undefined;
  const value = scrubData(typeof body === 'string' ? parsedText(body) : body, 0);
  if (typeof value === 'string') return value.length > limit ? value.slice(0, limit) : value;
  if (typeof value !== 'object') return value;
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return undefined;
  }
  return text.length > limit ? text.slice(0, limit) : value;
}
