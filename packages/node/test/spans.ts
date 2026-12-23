/** What the instrumentation tests share: servers on real sockets, and the spans the ingest got. */
import './offline.js';
import type { EventEmitter } from 'node:events';
import { connect, type AddressInfo } from 'node:net';
import type { ProbaraEvent } from '@probara/error-core';
import * as Probara from '../src/index.js';
import type { FakeIngest } from './ingest.js';

export interface SentSpan {
  name: string;
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  start_timestamp: number;
  end_timestamp: number;
  is_segment: boolean;
  status: string;
  attributes: Record<string, { value: unknown; type: string } | undefined>;
}

const TIMEOUT_MS = 4000;

export function spansOf(ingest: FakeIngest): SentSpan[] {
  return ingest.received
    .flatMap(({ items }) => items)
    .filter((item) => item.header['type'] === 'span')
    .flatMap((item) => (JSON.parse(item.payload.toString('utf8')) as { items: SentSpan[] }).items);
}

async function until<T>(read: () => T[], count: number, what: string): Promise<T[]> {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    await Probara.flush();
    const found = read();
    if (found.length >= count) return found;
    if (Date.now() > deadline) {
      throw new Error(
        `${String(found.length)} of ${String(count)} ${what}: ${JSON.stringify(found)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The spans sent once `count` segments arrived. */
export async function segmentsSent(ingest: FakeIngest, count = 1): Promise<SentSpan[]> {
  await until(() => spansOf(ingest).filter((span) => span.is_segment), count, 'segments');
  return spansOf(ingest);
}

export function eventsSent(ingest: FakeIngest, count = 1): Promise<ProbaraEvent[]> {
  return until(() => ingest.events(), count, 'events');
}

export interface SentLog {
  level: string;
  severity_number: number;
  body: string;
  trace_id: string;
  attributes: Record<string, { value: unknown; type: string } | undefined>;
}

export interface SentMetric {
  name: string;
  type: string;
  value: number;
  unit?: string;
  attributes: Record<string, { value: unknown; type: string } | undefined>;
}

function entriesOf(ingest: FakeIngest, type: string): unknown[] {
  return ingest.received
    .flatMap(({ items }) => items)
    .filter((item) => item.header['type'] === type)
    .flatMap((item) => (JSON.parse(item.payload.toString('utf8')) as { items: unknown[] }).items);
}

export function logsSent(ingest: FakeIngest, count: number): Promise<SentLog[]> {
  return until(() => entriesOf(ingest, 'log') as SentLog[], count, 'logs');
}

export function metricsSent(ingest: FakeIngest, count: number): Promise<SentMetric[]> {
  return until(() => entriesOf(ingest, 'trace_metric') as SentMetric[], count, 'metrics');
}

/** The attributes of `log` that no other log carries: those of the library and of the app. */
export function ownAttributes(log: SentLog | undefined): Record<string, unknown> {
  const common = /^(?:sentry\.(?:sdk|release|environment|timestamp|trace)|server\.)/;
  return Object.fromEntries(
    Object.entries(log?.attributes ?? {})
      .filter(([key]) => !common.test(key))
      .map(([key, attribute]) => [key, attribute?.value]),
  );
}

export type SentCheckIn = Record<string, unknown> & { status: string };

export function checkInsSent(ingest: FakeIngest, count: number): Promise<SentCheckIn[]> {
  const read = () =>
    ingest.received
      .flatMap(({ items }) => items)
      .filter((item) => item.header['type'] === 'check_in')
      .map((item) => JSON.parse(item.payload.toString('utf8')) as SentCheckIn);
  return until(read, count, 'check-ins');
}

export const attribute = (span: SentSpan | undefined, key: string): unknown =>
  span?.attributes[key]?.value;

/** `op name` of each span under its parent, two spaces a level, in the order they started. */
export function tree(spans: readonly SentSpan[]): string[] {
  const ids = new Set(spans.map((span) => span.span_id));
  const lines: string[] = [];
  const visit = (span: SentSpan, depth: number): void => {
    lines.push(`${'  '.repeat(depth)}${String(attribute(span, 'sentry.op'))} ${span.name}`);
    for (const child of spans) if (child.parent_span_id === span.span_id) visit(child, depth + 1);
  };
  const ordered = [...spans].sort((a, b) => a.start_timestamp - b.start_timestamp);
  spans = ordered;
  for (const span of ordered) {
    if (span.parent_span_id === undefined || !ids.has(span.parent_span_id)) visit(span, 0);
  }
  return lines;
}

/** Keeps the SDK from recording `server`, as one that runs in another process. */
export function elsewhere<T extends EventEmitter>(server: T): T {
  return Object.defineProperty(server, 'emit', { value: server.emit.bind(server) });
}

export interface Listening {
  origin: string;
  port: number;
  close(): void;
}

interface Listener {
  listen(port: number, host: string, done: () => void): unknown;
  address(): AddressInfo | string | null;
  close(): unknown;
  closeAllConnections?(): void;
}

export async function listen(server: Listener, scheme = 'http'): Promise<Listening> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    origin: `${scheme}://127.0.0.1:${String(port)}`,
    close() {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

/** Makes a request on a socket of its own, which the SDK does not see, as one from another machine. */
export function fetchRaw(
  url: string,
  { method = 'GET', body = '', headers = {} }: RawRequest = {},
): Promise<{ status: number; body: string }> {
  const { port, pathname, search } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), '127.0.0.1');
    const sent = {
      host: `127.0.0.1:${port}`,
      connection: 'close',
      ...(body === '' ? {} : { 'content-length': String(Buffer.byteLength(body)) }),
      ...headers,
    };
    socket.write(
      [
        `${method} ${pathname}${search} HTTP/1.1`,
        ...Object.entries(sent).map(([name, value]) => `${name}: ${value}`),
        '',
        body,
      ].join('\r\n'),
    );
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (received += chunk));
    socket.on('error', reject);
    socket.on('close', () => {
      const [head = '', ...rest] = received.split('\r\n\r\n');
      resolve({ status: Number(head.split(' ')[1]), body: rest.join('\r\n\r\n') });
    });
  });
}

export interface RawRequest {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
}

export async function getRaw(url: string, options?: RawRequest): Promise<string> {
  return (await fetchRaw(url, options)).body;
}
