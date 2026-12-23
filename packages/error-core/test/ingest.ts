/**
 * A client on a clock of its own that keeps the envelopes it sends, for the telemetry tests.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach } from 'vitest';
import {
  createClient,
  setCurrentClient,
  type Client,
  type ClientOptions,
  type Schedule,
  type Scope,
  type ScopeIsolation,
  type TransportResponse,
} from '../src/index.js';

export const START = 1_700_000_000_000;
export const SDK = { name: 'probara.javascript.test', version: '1.2.3' };

export type Json = Record<string, unknown>;

export interface Envelope {
  header: Json;
  items: { header: Json; payload: Json }[];
}

function decode(body: Uint8Array): Envelope {
  const lines = new TextDecoder().decode(body).split('\n');
  const parsed = lines.map((line) => JSON.parse(line) as Json);
  const items: Envelope['items'] = [];
  for (let index = 1; index + 1 < parsed.length; index += 2) {
    items.push({ header: parsed[index] ?? {}, payload: parsed[index + 1] ?? {} });
  }
  return { header: parsed[0] ?? {}, items };
}

export function asyncIsolation(): ScopeIsolation {
  const storage = new AsyncLocalStorage<Scope>();
  return {
    get: () => storage.getStore(),
    run: (scope, callback) => storage.run(scope, callback),
  };
}

export interface TestIngest {
  client: Client;
  sent: Envelope[];
  /** The entries of every container item of `type`, in order. */
  entries: (type: 'span' | 'log' | 'trace_metric') => Json[];
  discarded: () => Promise<Json[]>;
  /** Moves the clock, running the timers due. */
  advance: (ms: number) => void;
}

export function startClient(
  options: Partial<ClientOptions> = {},
  respond: (envelope: Envelope) => TransportResponse | Promise<TransportResponse> = () => ({
    status: 200,
  }),
): TestIngest {
  const sent: Envelope[] = [];
  let now = START;
  const timers = new Set<{ at: number; run: () => void }>();
  const schedule: Schedule = (callback, ms) => {
    const timer = { at: now + ms, run: callback };
    timers.add(timer);
    return () => {
      timers.delete(timer);
    };
  };
  const client = createClient({
    dsn: 'https://pek_test@ingest.probara.test/',
    platform: 'node',
    sdk: SDK,
    send: (body) => {
      const envelope = decode(body);
      sent.push(envelope);
      return Promise.resolve(respond(envelope));
    },
    now: () => now,
    random: () => 0.5,
    schedule,
    ...options,
  });
  if (client === null) throw new Error('no client');
  setCurrentClient(client);
  return {
    client,
    sent,
    entries: (type) =>
      sent.flatMap((envelope) =>
        envelope.items
          .filter((item) => item.header['type'] === type)
          .flatMap((item) => item.payload['items'] as Json[]),
      ),
    async discarded() {
      await client.flush();
      const before = sent.length;
      client.sendClientReport();
      await client.flush();
      return sent
        .slice(before)
        .flatMap((envelope) => envelope.items)
        .flatMap((item) => item.payload['discarded_events'] as Json[]);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        timers.delete(due);
        now = Math.max(now, due.at);
        due.run();
      }
      now = until;
    },
  };
}

afterEach(() => {
  setCurrentClient(undefined);
});
