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

type Headers = readonly (readonly [name: string, value: unknown])[];

const isListOfPairs = (given: unknown): given is unknown[][] =>
  Array.isArray(given) && Array.isArray(given[0]);

/** The headers `writeHead` was given, as an object, a flat list or a list of pairs. */
function headersIn(given: unknown): Headers {
  if (isListOfPairs(given)) return given.map(([name, value]) => [String(name), value]);
  if (Array.isArray(given)) {
    return given.flatMap((name: unknown, index) =>
      index % 2 === 0 ? [[String(name), given[index + 1]] as const] : [],
    );
  }
  return typeof given === 'object' && given !== null ? Object.entries(given) : [];
}

/** A copy of `given` whose last `name` says `value`. */
function withHeader(given: unknown, name: string, value: string): unknown {
  const headers = headersIn(given);
  const index = headers.findLastIndex(([own]) => own.toLowerCase() === name);
  const [own = name] = headers[index] ?? [];
  if (isListOfPairs(given)) {
    return index === -1 ? [...given, [own, value]] : given.with(index, [own, value]);
  }
  if (Array.isArray(given)) return (given as unknown[]).with(index * 2 + 1, value);
  return { ...(given as object), [own]: value };
}

/** Reads `given` over the headers already set. */
function reader(response: HeadedResponse, given: Headers): Read {
  const own = new Map(given.map(([name, value]) => [name.toLowerCase(), value]));
  return (name) => {
    const value = own.get(name) ?? response.getHeader(name);
    return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '';
  };
}

/** Adds the trace to `response`, or to a copy of the headers `given` that would hide it. */
function addTrace(response: HeadedResponse, given: unknown, trace: () => TraceData): unknown {
  if (response.headersSent) return given;
  const headers = headersIn(given);
  const read = reader(response, headers);
  if (!/^\s*text\/html\b/i.test(read('content-type')) || mayBeKept(read)) return given;
  const current = read(HEADER);
  if (/(?:^|,)\s*sentry-trace\b/.test(current)) return given;
  const entries = Object.entries(trace() as Record<string, string>).map(
    ([name, value]) => `${name};desc="${value.replace(/["\\]/g, '\\$&')}"`,
  );
  if (entries.length === 0) return given;
  const value = [...(current === '' ? [] : [current]), ...entries].join(', ');
  // Node takes a list of pairs, which it does not document, only while no header was set.
  if (isListOfPairs(given) || headers.some(([name]) => name.toLowerCase() === HEADER)) {
    return withHeader(given, HEADER, value);
  }
  response.setHeader(HEADER, value);
  return given;
}

/** Adds the trace to `response` just before its headers leave, when it is a page of one visit. */
export function traceInServerTiming(response: object, trace: () => TraceData): void {
  let done = false;
  const once = (given?: unknown): unknown => {
    if (done) return given;
    done = true;
    return attempt(() => addTrace(response as HeadedResponse, given, trace)) ?? given;
  };
  const methods = response as Record<string, unknown>;
  for (const name of ['writeHead', 'write', 'end', 'flushHeaders']) {
    const method = methods[name];
    if (typeof method !== 'function') continue;
    methods[name] = function (this: unknown, ...args: unknown[]): unknown {
      const index =
        name === 'writeHead'
          ? args.findIndex((argument, at) => at > 0 && typeof argument === 'object')
          : -1;
      const given = once(args[index]);
      return Reflect.apply(method, this, index === -1 ? args : args.with(index, given)) as unknown;
    };
  }
}
