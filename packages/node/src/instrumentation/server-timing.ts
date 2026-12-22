/** The `Server-Timing` header that lets the page a server answers with continue its trace. */
import type { TraceData } from '@probara/error-core';
import { attempt } from './lifecycle.js';

/** The headers of a response, over HTTP or HTTP/2. */
interface HeadedResponse {
  readonly headersSent: boolean;
  getHeader(name: string): unknown;
  setHeader(name: string, value: string): unknown;
}

const HEADER = 'server-timing';

/** Headers that only tell the caches between the server and the visitor what to keep. */
const CDN_HEADERS = [
  'cdn-cache-control',
  'cloudflare-cdn-cache-control',
  'netlify-cdn-cache-control',
  'vercel-cdn-cache-control',
  'surrogate-control',
];

const KEPT =
  /\b(?:public|immutable|stale-while-revalidate|stale-if-error|(?:s-maxage|max-age)=0*[1-9])/i;
const NOT_KEPT = /\b(?:private|no-store|no-cache)\b/i;

type Read = (name: string) => string;

/** Whether a cache may answer another visit with the same response, and so with its trace. */
function mayBeKept(read: Read): boolean {
  if (CDN_HEADERS.some((name) => read(name) !== '' && !NOT_KEPT.test(read(name)))) return true;
  const control = read('cache-control');
  if (NOT_KEPT.test(control)) return false;
  return KEPT.test(control) || Date.parse(read('expires')) > Date.now();
}

/** Reads the headers `writeHead` was given, as an object or a list, over those already set. */
function reader(response: HeadedResponse, given: unknown): Read {
  const own = new Map<string, unknown>();
  if (Array.isArray(given)) {
    const pairs: unknown[] = Array.isArray(given[0])
      ? given
      : given.flatMap((name: unknown, index) =>
          index % 2 === 0 ? [[name, given[index + 1]]] : [],
        );
    for (const pair of pairs as [unknown, unknown][])
      own.set(String(pair[0]).toLowerCase(), pair[1]);
  } else if (typeof given === 'object' && given !== null) {
    for (const [name, value] of Object.entries(given)) own.set(name.toLowerCase(), value);
  }
  return (name) => {
    const value = own.get(name) ?? response.getHeader(name);
    return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '';
  };
}

function addTrace(response: HeadedResponse, given: unknown, trace: () => TraceData): void {
  if (response.headersSent) return;
  const read = reader(response, given);
  if (!/^\s*text\/html\b/i.test(read('content-type')) || mayBeKept(read)) return;
  const current = read(HEADER);
  if (/(?:^|,)\s*sentry-trace\b/.test(current)) return;
  const entries = Object.entries(trace() as Record<string, string>).map(
    ([name, value]) => `${name};desc="${value.replace(/["\\]/g, '\\$&')}"`,
  );
  if (entries.length === 0) return;
  response.setHeader(HEADER, [...(current === '' ? [] : [current]), ...entries].join(', '));
}

/** Adds the trace to `response` just before its headers leave, when it is a page of one visit. */
export function traceInServerTiming(response: object, trace: () => TraceData): void {
  let done = false;
  const once = (given: unknown): void => {
    if (done) return;
    done = true;
    attempt(() => {
      addTrace(response as HeadedResponse, given, trace);
    });
  };
  const methods = response as Record<string, unknown>;
  for (const name of ['writeHead', 'write', 'end', 'flushHeaders']) {
    const method = methods[name];
    if (typeof method !== 'function') continue;
    methods[name] = function (this: unknown, ...args: unknown[]): unknown {
      once(
        name === 'writeHead'
          ? args.find((argument, index) => index > 0 && typeof argument === 'object')
          : undefined,
      );
      return Reflect.apply(method, this, args) as unknown;
    };
  }
}
