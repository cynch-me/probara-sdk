import { describe, expect, it } from 'vitest';
import {
  createClient,
  setCurrentClient,
  startSpan,
  type Breadcrumb,
  type ClientOptions,
  type FeedbackPayload,
  type ProbaraEvent,
  type ReplayEvent,
  type TransportResponse,
} from './index.js';

const REPLAY_ID = 'abcdefabcdefabcdefabcdefabcdef12';
const RECORDING = new Uint8Array([123, 10, 0x78, 0x9c, 1]);

interface Sent {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: Uint8Array }[];
}

function decode(body: Uint8Array): Sent {
  const text = new TextDecoder();
  const line = (from: number): [Record<string, unknown>, number] => {
    const end = body.indexOf(10, from);
    return [JSON.parse(text.decode(body.subarray(from, end))) as Record<string, unknown>, end + 1];
  };
  const [header, first] = line(0);
  const items: Sent['items'] = [];
  for (let offset = first; offset < body.length;) {
    const [itemHeader, start] = line(offset);
    const end = start + (itemHeader['length'] as number);
    items.push({ header: itemHeader, payload: body.subarray(start, end) });
    offset = end + 1;
  }
  return { header, items };
}

function setUp(
  options: Partial<ClientOptions> = {},
  respond: () => TransportResponse = () => ({ status: 200 }),
) {
  const sent: Sent[] = [];
  const client = createClient({
    dsn: 'https://pek_test@ingest.probara.test/',
    platform: 'browser',
    sdk: { name: 'probara.javascript.test', version: '1.2.3' },
    release: 'shop@2.0.0',
    environment: 'staging',
    send: (body) => {
      sent.push(decode(body));
      return Promise.resolve(respond());
    },
    schedule: () => () => undefined,
    now: () => 1_700_000_000_000,
    ...options,
  });
  if (client === null) throw new Error('no client');
  return { client, sent };
}

const payloadOf = (sent: Sent | undefined, item = 0): unknown =>
  JSON.parse(new TextDecoder().decode(sent?.items[item]?.payload));

const segment: ReplayEvent = {
  type: 'replay_event',
  replay_id: REPLAY_ID,
  replay_type: 'session',
  segment_id: 0,
  replay_start_timestamp: 1_699_999_995,
  urls: ['https://shop.test/cart'],
  error_ids: [],
  trace_ids: ['a'.repeat(32)],
};

describe('the segments of a replay', () => {
  it('leave as a replay_event and its replay_recording, under the replay id', async () => {
    const { client, sent } = setUp();
    client.scope.setTags({ area: 'cart' });
    client.scope.setUser({ id: 'u-1', email: 'a@b.test' });
    client.addBreadcrumb({ message: 'in the recording already' });
    expect(await client.sendReplaySegment(segment, RECORDING)).toBe('sent');
    expect(sent[0]?.header).toMatchObject({ event_id: REPLAY_ID });
    expect(sent[0]?.items.map((item) => item.header)).toEqual([
      { type: 'replay_event', length: sent[0]?.items[0]?.payload.length },
      { type: 'replay_recording', length: RECORDING.length },
    ]);
    expect(sent[0]?.items[1]?.payload).toEqual(RECORDING);
    const event = payloadOf(sent[0]) as ProbaraEvent;
    expect(event).toMatchObject({
      ...segment,
      event_id: REPLAY_ID,
      timestamp: 1_700_000_000,
      platform: 'javascript',
      release: 'shop@2.0.0',
      environment: 'staging',
      sdk: { name: 'probara.javascript.test' },
      tags: { area: 'cart' },
      user: { id: 'u-1' },
    });
    expect(event.user).toEqual({ id: 'u-1' });
    expect(event.breadcrumbs).toBeUndefined();
  });

  it('go through the event processors, which can drop one, and never through beforeSend', async () => {
    const reports: string[] = [];
    const { client, sent } = setUp({
      beforeSend: () => null,
      log: (message) => reports.push(message),
    });
    client.addEventProcessor((event) =>
      event.tags?.['drop'] === 'yes' ? null : { ...event, tags: { seen: 'yes' } },
    );
    await client.sendReplaySegment(segment, RECORDING);
    expect((payloadOf(sent[0]) as ProbaraEvent).tags).toEqual({ seen: 'yes' });
    client.scope.setTags({ drop: 'yes' });
    expect(await client.sendReplaySegment(segment, RECORDING)).toBe('dropped');
    expect(sent).toHaveLength(1);
    expect(reports).toContain('Dropped 1 replay (event_processor)');
  });

  it('wait for a retry after a failure of the network or the server, apart from the errors', async () => {
    const stored: unknown[] = [];
    const store = {
      push: (entry: unknown) => (stored.push(entry), Promise.resolve(true)),
      unshift: () => Promise.resolve(),
      shift: () => Promise.resolve(undefined),
    };
    const { client } = setUp({ telemetryStore: store }, () => ({ status: 503 }));
    expect(await client.sendReplaySegment(segment, RECORDING)).toBe('waiting');
    expect(stored).toHaveLength(1);
  });

  it('are refused by a 4xx and by a rate limit, and none is sent while replays are limited', async () => {
    const answers: TransportResponse[] = [
      { status: 413 },
      { status: 200, rateLimits: '60:replay' },
    ];
    const reports: string[] = [];
    const { client, sent } = setUp(
      { log: (message) => reports.push(message) },
      () => answers.shift() ?? { status: 200 },
    );
    expect(await client.sendReplaySegment(segment, RECORDING)).toBe('refused');
    expect(await client.sendReplaySegment(segment, RECORDING)).toBe('refused');
    expect(await client.sendReplaySegment(segment, RECORDING)).toBe('refused');
    expect(sent).toHaveLength(2);
    expect(reports).toContain('Dropped 1 replay (ratelimit_backoff)');
  });
});

describe('what the client tells its replay', () => {
  it('names the replay in feedback and, in session mode only, in the trace of requests', async () => {
    const { client, sent } = setUp();
    let buffering = true;
    const link = { replayId: () => REPLAY_ID, buffering: () => buffering };
    const captured: FeedbackPayload[] = [];
    client.linkReplay(link);
    client.listen({ feedbackCaptured: (payload) => captured.push(payload) });
    expect(client.telemetry.traceInfo('b'.repeat(32))['replay_id']).toBeUndefined();
    buffering = false;
    expect(client.telemetry.traceInfo('b'.repeat(32))['replay_id']).toBe(REPLAY_ID);
    const id = client.captureFeedback({ message: 'Broken' });
    await client.flush();
    expect((payloadOf(sent[0]) as FeedbackPayload).contexts.feedback.replay_id).toBe(REPLAY_ID);
    expect(captured.map((payload) => payload.event_id)).toEqual([id]);
    client.linkReplay(undefined);
    client.captureFeedback({ message: 'Again' });
    await client.flush();
    expect((payloadOf(sent[1]) as FeedbackPayload).contexts.feedback.replay_id).toBeUndefined();
  });

  it('tells a listener each segment span that ends, never the spans inside it', () => {
    const { client } = setUp({ tracesSampleRate: 1 });
    setCurrentClient(client);
    const ended: { traceId: string; name: string }[] = [];
    client.listen({ segmentEnded: (segment) => ended.push(segment) });
    startSpan({ name: '/cart' }, () => {
      startSpan({ name: 'inside' }, () => undefined);
    });
    setCurrentClient(undefined);
    expect(ended).toEqual([{ traceId: client.traceContext().trace_id, name: '/cart' }]);
  });

  it('tells a listener the events the server took and the breadcrumbs kept, whatever it throws', async () => {
    const answers = [200, 503, 200];
    const { client } = setUp(
      { beforeBreadcrumb: (crumb) => (crumb.message === 'dropped' ? null : crumb) },
      () => ({ status: answers.shift() ?? 200 }),
    );
    const taken: (string | undefined)[] = [];
    const crumbs: Breadcrumb[] = [];
    client.listen({
      eventSent() {
        throw new Error('a broken listener');
      },
    });
    client.listen({
      eventSent: (event) => taken.push(event.message),
      breadcrumbAdded: (crumb) => crumbs.push(crumb),
    });
    client.addBreadcrumb({ message: 'kept' });
    client.addBreadcrumb({ message: 'dropped' });
    for (const message of ['first', 'failed', 'third']) {
      client.captureMessage(message);
      await client.flush();
    }
    expect(taken).toEqual(['first', 'third']);
    expect(crumbs.map((crumb) => crumb.message)).toEqual(['kept']);
  });
});
