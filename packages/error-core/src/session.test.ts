import { describe, expect, it } from 'vitest';
import {
  createClient,
  createSessionAggregator,
  createSessionTracker,
  type ClientOptions,
  type ProbaraEvent,
  type Session,
  type TransportResponse,
} from './index.js';

const DSN = 'https://pek_test@ingest.probara.test/';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface Sent {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: unknown }[];
}

function decode(body: Uint8Array): Sent {
  const lines = new TextDecoder().decode(body).split('\n');
  const items: Sent['items'] = [];
  for (let index = 1; index + 1 < lines.length; index += 2) {
    items.push({
      header: JSON.parse(lines[index] ?? '{}') as Record<string, unknown>,
      payload: JSON.parse(lines[index + 1] ?? '{}'),
    });
  }
  return { header: JSON.parse(lines[0] ?? '{}') as Record<string, unknown>, items };
}

function setUp(options: Partial<ClientOptions> = {}, respond?: () => TransportResponse) {
  const sent: Sent[] = [];
  let now = Date.parse('2026-11-28T10:15:30.000Z');
  const client = createClient({
    dsn: DSN,
    platform: 'browser',
    sdk: { name: 'probara.javascript.test', version: '1.2.3' },
    release: 'shop@2.0.0',
    environment: 'staging',
    send: (body) => {
      sent.push(decode(body));
      return Promise.resolve(respond?.() ?? { status: 200 });
    },
    now: () => now,
    random: () => 0.5,
    ...options,
  });
  if (client === null) throw new Error('no client');
  const items = (type: string) =>
    sent.flatMap((envelope) => envelope.items.filter((item) => item.header['type'] === type));
  return {
    client,
    sent,
    items,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const handled: ProbaraEvent = {
  exception: { values: [{ type: 'Error', mechanism: { type: 'generic', handled: true } }] },
};
const unhandled: ProbaraEvent = {
  exception: { values: [{ type: 'Error', mechanism: { type: 'onerror', handled: false } }] },
};

function tracked() {
  const sessions: Session[] = [];
  let did: string | undefined;
  let now = Date.parse('2026-11-28T10:15:30.000Z');
  const tracker = createSessionTracker({
    send: (session) => sessions.push({ ...session }),
    now: () => now,
    did: () => did,
  });
  return {
    tracker,
    sessions,
    setDid: (value: string | undefined) => {
      did = value;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('the session tracker', () => {
  it('counts a session once: the first item of a session is the only one with init true', () => {
    const { tracker, sessions, setDid, advance } = tracked();
    setDid('u-1');
    tracker.start();
    advance(1000);
    tracker.captured(handled);
    expect(sessions.map((session) => session.init)).toEqual([true, false]);
    expect(sessions[0]).toMatchObject({ status: 'ok', errors: 0, did: 'u-1' });
    expect(sessions[0]?.sid).toMatch(UUID_V4);
    expect(sessions[1]?.sid).toBe(sessions[0]?.sid);
    expect(sessions[1]?.started).toBe(sessions[0]?.started);
    expect(sessions[1]?.timestamp).toBe((sessions[0]?.timestamp ?? 0) + 1000);
  });

  it('sends one errored update for the first handled error, and none for the next ones or messages', () => {
    const { tracker, sessions } = tracked();
    tracker.start();
    tracker.captured({ message: 'just a message' });
    tracker.captured(handled);
    tracker.captured(handled);
    expect(sessions.map((session) => [session.status, session.errors])).toEqual([
      ['ok', 0],
      ['ok', 1],
    ]);
  });

  it('sends a crashed update for an unhandled error, then nothing more for that session', () => {
    const { tracker, sessions } = tracked();
    tracker.start();
    tracker.captured(handled);
    tracker.captured(unhandled);
    tracker.captured(unhandled);
    tracker.captured(handled);
    expect(sessions.map((session) => [session.status, session.errors])).toEqual([
      ['ok', 0],
      ['ok', 1],
      ['crashed', 1],
    ]);
  });

  it('starts a new session with a new sid and init true on every start', () => {
    const { tracker, sessions } = tracked();
    tracker.start();
    tracker.captured(unhandled);
    tracker.start();
    tracker.captured(handled);
    expect(sessions.map((session) => [session.init, session.status, session.errors])).toEqual([
      [true, 'ok', 0],
      [false, 'crashed', 1],
      [true, 'ok', 0],
      [false, 'ok', 1],
    ]);
    expect(new Set(sessions.map((session) => session.sid)).size).toBe(2);
  });
});

describe('the session aggregator', () => {
  it('buckets requests per minute they started in and per user, by how they ended', () => {
    const aggregator = createSessionAggregator();
    const at = (iso: string) => Date.parse(iso);
    aggregator.add(at('2026-11-28T10:15:01.000Z'), 'exited');
    aggregator.add(at('2026-11-28T10:15:59.999Z'), 'errored');
    aggregator.add(at('2026-11-28T10:15:30.000Z'), 'crashed', 'u-1');
    aggregator.add(at('2026-11-28T10:16:00.000Z'), 'exited');
    aggregator.add(at('2026-11-28T10:16:10.000Z'), 'abnormal');
    expect(aggregator.take()).toEqual([
      { started: '2026-11-28T10:15:00.000Z', exited: 1, errored: 1, crashed: 0, abnormal: 0 },
      {
        started: '2026-11-28T10:15:00.000Z',
        did: 'u-1',
        exited: 0,
        errored: 0,
        crashed: 1,
        abnormal: 0,
      },
      { started: '2026-11-28T10:16:00.000Z', exited: 1, errored: 0, crashed: 0, abnormal: 1 },
    ]);
    expect(aggregator.take()).toEqual([]);
  });
});

describe('the client sending sessions', () => {
  it('sends a session item with ISO times and the release and environment as attrs', async () => {
    const { client, items, now } = setUp();
    client.captureSession({
      sid: '0b0c3e5c-2c9e-4a8e-9f3e-0d1c2b3a4f5e',
      did: 'u-1',
      init: true,
      started: now(),
      timestamp: now(),
      status: 'ok',
      errors: 0,
    });
    await client.flush();
    expect(items('session').map((item) => item.payload)).toEqual([
      {
        sid: '0b0c3e5c-2c9e-4a8e-9f3e-0d1c2b3a4f5e',
        did: 'u-1',
        init: true,
        started: '2026-11-28T10:15:30.000Z',
        timestamp: '2026-11-28T10:15:30.000Z',
        status: 'ok',
        errors: 0,
        attrs: { release: 'shop@2.0.0', environment: 'staging' },
      },
    ]);
  });

  it('sends request aggregates as a sessions item', async () => {
    const { client, items } = setUp();
    client.captureSessionAggregates([
      { started: '2026-11-28T10:15:00.000Z', exited: 3, errored: 1, crashed: 0, abnormal: 0 },
    ]);
    client.captureSessionAggregates([]);
    await client.flush();
    expect(items('sessions').map((item) => item.payload)).toEqual([
      {
        aggregates: [
          { started: '2026-11-28T10:15:00.000Z', exited: 3, errored: 1, crashed: 0, abnormal: 0 },
        ],
        attrs: { release: 'shop@2.0.0', environment: 'staging' },
      },
    ]);
  });

  it('never sends sessions without a release', async () => {
    const { client, sent, now } = setUp({ release: '' });
    client.captureSession({
      sid: '0b0c3e5c-2c9e-4a8e-9f3e-0d1c2b3a4f5e',
      init: true,
      started: now(),
      timestamp: now(),
      status: 'ok',
      errors: 0,
    });
    client.captureSessionAggregates([
      { started: '2026-11-28T10:15:00.000Z', exited: 1, errored: 0, crashed: 0, abnormal: 0 },
    ]);
    await client.flush();
    expect(sent).toEqual([]);
  });

  it('honors a session rate limit: sessions wait it out and are counted as dropped, events still go', async () => {
    let calls = 0;
    const { client, items, advance, now } = setUp({}, () => {
      calls += 1;
      return calls === 1 ? { status: 200, rateLimits: '60:session:key' } : { status: 200 };
    });
    const session = (): Session => ({
      sid: '0b0c3e5c-2c9e-4a8e-9f3e-0d1c2b3a4f5e',
      init: true,
      started: now(),
      timestamp: now(),
      status: 'ok',
      errors: 0,
    });
    client.captureSession(session());
    await client.flush();
    client.captureSession(session());
    client.captureMessage('still sent');
    await client.flush();
    expect(items('session')).toHaveLength(1);
    expect(items('event')).toHaveLength(1);
    client.sendClientReport();
    await client.flush();
    expect(items('client_report').at(-1)?.payload).toMatchObject({
      discarded_events: [{ reason: 'ratelimit_backoff', category: 'session', quantity: 1 }],
    });
    advance(60_001);
    client.captureSession(session());
    await client.flush();
    expect(items('session')).toHaveLength(2);
  });

  it('hands each event that passed the filters and beforeSend to onCaptured', async () => {
    const seen: (string | undefined)[] = [];
    const { client } = setUp({
      onCaptured: (event) => seen.push(event.message),
      beforeSend: (event) => (event.message === 'dropped' ? null : event),
    });
    client.captureMessage('kept');
    client.captureMessage('dropped');
    await client.flush();
    expect(seen).toEqual(['kept']);
  });
});
