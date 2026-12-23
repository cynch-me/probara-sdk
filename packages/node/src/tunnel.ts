/** The envelopes the pages of this server send through it, where an ad blocker does not stop them. */
import type { IncomingMessage } from 'node:http';
import { parseDsn, suppressTracing, type Integration } from '@probara/error-core';
import type { ServedResponse } from './instrumentation/incoming.js';
import { attempt, instrumentation } from './instrumentation/lifecycle.js';
import { INGEST_KEY_HEADER } from './transport.js';

export interface TunnelOptions {
  /** The DSNs whose envelopes are passed on, instead of only the one of this SDK. */
  allowedDsns?: readonly string[];
}

export interface ServeTunnelOptions extends TunnelOptions {
  /** The path the pages send to, which is their `tunnel` option: `/probara-tunnel` unless given. */
  path?: string;
}

const PATH = '/probara-tunnel';

/** How far the end of the first line is looked for: the DSN and its few neighbors are far shorter. */
const MAX_HEADER_BYTES = 64 * 1024;

const TIMEOUT_MS = 30_000;

/** What says which browser sent the envelope, from where and from which page. */
const REQUEST_HEADERS = [
  'content-type',
  'user-agent',
  'origin',
  'referer',
  'x-forwarded-for',
  'x-vercel-forwarded-for',
];

/** What the SDK of the page reads. */
const RESPONSE_HEADERS = [
  'content-type',
  'retry-after',
  'x-probara-rate-limits',
  'x-sentry-rate-limits',
];

const NEW_LINE = 10;

const nativeFetch = globalThis.fetch.bind(globalThis);

type Bytes = Uint8Array<ArrayBuffer>;

/** Reads `body` up to its first line; what was read, and where that line ends. */
async function readHeader(body: AsyncIterator<Bytes>): Promise<{ read: Bytes; header: unknown }> {
  let read: Bytes = new Uint8Array(0);
  for (;;) {
    const end = read.indexOf(NEW_LINE);
    if (end !== -1 || read.length > MAX_HEADER_BYTES) {
      const line = new TextDecoder().decode(read.subarray(0, Math.max(end, 0)));
      return { read, header: JSON.parse(line) as unknown };
    }
    const next = await body.next();
    if (next.done === true) throw new Error('No header');
    const joined = new Uint8Array(read.length + next.value.length);
    joined.set(read);
    joined.set(next.value, read.length);
    read = joined;
  }
}

function stream(first: Bytes, rest: AsyncIterator<Bytes>): ReadableStream<Bytes> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(first);
    },
    async pull(controller) {
      const next = await rest.next();
      if (next.done === true) controller.close();
      else controller.enqueue(next.value);
    },
  });
}

/** The answers that `Response` takes no body for, not even an empty one. */
const WITHOUT_BODY: ReadonlySet<number> = new Set([204, 205, 304]);

const refuse = (status: number): Response => new Response(null, { status });

/** Sends the envelope to the ingest of its DSN, only when that is one of `dsns`. */
async function passOn(
  body: AsyncIterator<Bytes>,
  headerOf: (name: string) => string | null | undefined,
  dsns: readonly string[],
): Promise<Response> {
  const envelope = await readHeader(body).catch(() => undefined);
  if (envelope === undefined) return refuse(400);
  const { dsn } = (envelope.header ?? {}) as { dsn?: unknown };
  if (typeof dsn !== 'string') return refuse(400);
  const asked = parseDsn(dsn)?.endpoint;
  // The envelope only picks among the DSNs allowed: it never says where the request goes.
  const target = dsns.map((allowed) => parseDsn(allowed)).find((one) => one?.endpoint === asked);
  if (asked === undefined || target === undefined || target === null) return refuse(403);
  const headers = new Headers({ [INGEST_KEY_HEADER]: target.key });
  for (const name of REQUEST_HEADERS) {
    const value = headerOf(name);
    if (typeof value === 'string') headers.set(name, value);
  }
  try {
    const answer = await suppressTracing(() =>
      nativeFetch(target.endpoint, {
        method: 'POST',
        headers,
        body: stream(envelope.read, body),
        duplex: 'half',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    const kept = RESPONSE_HEADERS.flatMap((name) => {
      const value = answer.headers.get(name);
      return value === null ? [] : [[name, value] as [string, string]];
    });
    const { status } = answer;
    const sent = await answer.arrayBuffer();
    return new Response(WITHOUT_BODY.has(status) ? null : sent, { status, headers: kept });
  } catch {
    return refuse(502);
  }
}

async function* chunksOf(body: ReadableStream<Bytes> | null): AsyncGenerator<Bytes> {
  if (body !== null) yield* body as unknown as AsyncIterable<Bytes>;
}

/** Answers a request of the tunnel: for frameworks that serve `Request` and `Response`. */
export function forwardRequest(request: Request, dsns: readonly string[]): Promise<Response> {
  return passOn(chunksOf(request.body), (name) => request.headers.get(name), dsns);
}

async function answer(
  request: IncomingMessage,
  response: ServedResponse & { writeHead: unknown; end: unknown },
  dsns: readonly string[],
): Promise<void> {
  const chunks = request.iterator({ destroyOnReturn: false }) as AsyncGenerator<Bytes>;
  const { headers } = request;
  const result = await passOn(
    chunks,
    (name) => [headers[name] ?? []].flat().join(', ') || null,
    dsns,
  );
  const body = new Uint8Array(await result.arrayBuffer());
  const target = response as unknown as {
    writeHead(status: number, headers: Record<string, string>): void;
    end(body: Uint8Array): void;
  };
  // What is left of a refused body would keep the connection from serving another request, and it
  // only flows once nothing iterates it.
  void chunks.return(undefined).then(
    () => request.resume(),
    () => undefined,
  );
  target.writeHead(result.status, {
    ...Object.fromEntries(result.headers),
    ...(WITHOUT_BODY.has(result.status) ? {} : { 'content-length': String(body.length) }),
  });
  target.end(body);
}

export interface ServedTunnel {
  readonly path: string;
  readonly allowedDsns: readonly string[] | undefined;
}

const TUNNEL = 'ServeTunnel';

export interface ServeTunnelIntegration extends Integration {
  readonly tunnel: ServedTunnel;
}

/**
 * Lets this server pass on what the SDK of its pages sends, given the same path as `tunnel`. It
 * answers those requests before the app sees them, and only for its own DSN unless told more. Not on
 * by default: add it to `integrations`.
 */
export function serveTunnelIntegration(options: ServeTunnelOptions = {}): ServeTunnelIntegration {
  const { path = PATH, allowedDsns } = options;
  return { ...instrumentation(TUNNEL, () => () => undefined), tunnel: { path, allowedDsns } };
}

export function tunnelAmong(integrations: readonly Integration[]): ServedTunnel | undefined {
  const found = integrations.findLast(({ name }) => name === TUNNEL);
  return (found as ServeTunnelIntegration | undefined)?.tunnel;
}

/** Answers `request` when it is for the tunnel; false when it is for the app. */
export function serveTunnel(
  { path, allowedDsns }: ServedTunnel,
  ownDsn: string,
  request: IncomingMessage,
  response: ServedResponse,
): boolean {
  if (request.method !== 'POST' || request.url?.replace(/\?.*$/, '') !== path) return false;
  const target = response as Parameters<typeof answer>[1];
  answer(request, target, allowedDsns ?? [ownDsn]).catch(() => {
    attempt(() => {
      request.destroy();
    });
  });
  return true;
}
