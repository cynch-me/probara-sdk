/**
 * User feedback through the error client: the `feedback` envelope item in Sentry's user feedback
 * shape, its own `feedback` rate-limit category, and the replay of the session linked to it.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_FEEDBACK_EMAIL_LENGTH,
  MAX_FEEDBACK_MESSAGE_LENGTH,
  MAX_FEEDBACK_NAME_LENGTH,
  createClient,
  parseRateLimits,
  type ClientOptions,
  type ReplayProvider,
  type TransportResponse,
} from './index.js';

const DSN = 'https://pek_test@ingest.probara.test/';

interface Sent {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: Uint8Array }[];
}

function decode(body: Uint8Array): Sent {
  const text = new TextDecoder();
  const lineAt = (offset: number) => {
    const end = body.indexOf(10, offset);
    return end === -1
      ? { line: body.subarray(offset), next: body.length }
      : { line: body.subarray(offset, end), next: end + 1 };
  };
  const first = lineAt(0);
  const header = JSON.parse(text.decode(first.line)) as Record<string, unknown>;
  const items: Sent['items'] = [];
  let offset = first.next;
  while (offset < body.length) {
    const head = lineAt(offset);
    const itemHeader = JSON.parse(text.decode(head.line)) as Record<string, unknown>;
    const length = itemHeader['length'] as number;
    items.push({ header: itemHeader, payload: body.subarray(head.next, head.next + length) });
    offset = head.next + length + 1;
  }
  return { header, items };
}

interface Feedback {
  event_id: string;
  timestamp: number;
  platform: string;
  release?: string;
  environment?: string;
  user?: Record<string, unknown>;
  tags?: Record<string, string>;
  contexts: { feedback: Record<string, unknown> };
}

function setUp(options: Partial<ClientOptions> = {}, respond?: (sent: Sent) => TransportResponse) {
  const sent: Sent[] = [];
  const client = createClient({
    dsn: DSN,
    platform: 'browser',
    sdk: { name: 'probara.javascript.test', version: '1.2.3' },
    send: (body) => {
      const envelope = decode(body);
      sent.push(envelope);
      return Promise.resolve(respond?.(envelope) ?? { status: 200, body: { id: 'x' } });
    },
    now: () => 1_700_000_000_000,
    random: () => 0.5,
    ...options,
  });
  if (client === null) throw new Error('no client');
  const itemsOf = (type: string) =>
    sent.flatMap((envelope) => envelope.items.filter((item) => item.header['type'] === type));
  return {
    client,
    sent,
    feedback: () =>
      itemsOf('feedback').map(
        (item) => JSON.parse(new TextDecoder().decode(item.payload)) as Feedback,
      ),
    reports: () =>
      itemsOf('client_report').map(
        (item) =>
          JSON.parse(new TextDecoder().decode(item.payload)) as {
            discarded_events: { reason: string; category: string; quantity: number }[];
          },
      ),
  };
}

function replayOf(bytes: Uint8Array | null): ReplayProvider & { taken: () => number } {
  let taken = 0;
  return {
    taken: () => taken,
    replayId: () => 'abcdefabcdefabcdefabcdefabcdef12',
    continuous: () => false,
    begin: () => undefined,
    take: () => {
      taken += 1;
      return Promise.resolve(bytes);
    },
  };
}

describe('user feedback', () => {
  it('sends a feedback item in the user feedback shape, its id in the envelope header', async () => {
    const { client, sent, feedback } = setUp({ release: 'shop@1.0.0', environment: 'production' });
    client.scope.setUser({ id: 'u-1', username: 'ada', email: 'ada@example.com', segment: 'pro' });
    client.scope.setTag('plan', 'pro');
    const id = client.captureFeedback({
      message: 'The checkout button does nothing',
      name: 'Ada',
      email: 'ada@example.com',
      url: 'https://shop.example/checkout',
      associatedEventId: 'a'.repeat(32),
      tags: { area: 'checkout' },
      source: 'widget',
    });
    await client.flush();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.header['event_id']).toBe(id);
    expect(sent[0]?.items.map((item) => item.header['type'])).toEqual(['feedback']);
    expect(feedback()).toEqual([
      {
        event_id: id,
        timestamp: 1_700_000_000,
        platform: 'javascript',
        release: 'shop@1.0.0',
        environment: 'production',
        user: { id: 'u-1', username: 'ada' },
        tags: { plan: 'pro', area: 'checkout' },
        contexts: {
          feedback: {
            message: 'The checkout button does nothing',
            name: 'Ada',
            contact_email: 'ada@example.com',
            url: 'https://shop.example/checkout',
            associated_event_id: 'a'.repeat(32),
            source: 'widget',
          },
          trace: client.traceContext(),
        },
      },
    ]);
  });

  it('names the platform node for the Node SDK and the source api unless given', async () => {
    const { client, feedback } = setUp({ platform: 'node' });
    client.captureFeedback({ message: 'Slow export' });
    await client.flush();
    const [item] = feedback();
    expect(item?.platform).toBe('node');
    expect(item?.contexts.feedback).toEqual({ message: 'Slow export', source: 'api' });
    expect(item?.user).toBeUndefined();
  });

  it('never sends the user email or IP address outside contact_email, even with sendDefaultPii', async () => {
    const { client, feedback } = setUp({ sendDefaultPii: true });
    client.scope.setUser({ id: 'u-1', email: 'ada@example.com', ip_address: '10.0.0.1' });
    client.captureFeedback({ message: 'Hi' });
    await client.flush();
    expect(feedback()[0]?.user).toEqual({ id: 'u-1' });
    expect(feedback()[0]?.contexts.feedback['contact_email']).toBeUndefined();
  });

  it('sends nothing for an empty message, and cuts the message and name to their limits', async () => {
    const { client, sent, feedback } = setUp();
    expect(client.captureFeedback({ message: '   ' })).toBe('');
    await client.flush();
    expect(sent).toHaveLength(0);
    client.captureFeedback({
      message: `  ${'m'.repeat(MAX_FEEDBACK_MESSAGE_LENGTH + 10)}  `,
      name: 'n'.repeat(MAX_FEEDBACK_NAME_LENGTH + 10),
      email: `${'e'.repeat(MAX_FEEDBACK_EMAIL_LENGTH)}@example.com`,
      associatedEventId: 'not-an-event-id',
    });
    await client.flush();
    const context = feedback()[0]?.contexts.feedback;
    expect(context?.['message']).toBe('m'.repeat(MAX_FEEDBACK_MESSAGE_LENGTH));
    expect(context?.['name']).toBe('n'.repeat(MAX_FEEDBACK_NAME_LENGTH));
    expect(context?.['contact_email']).toBeUndefined();
    expect(context?.['associated_event_id']).toBeUndefined();
  });

  it('is not an error event: it skips sampling, beforeSend and the events per minute', async () => {
    const { client, feedback } = setUp({
      sampleRate: 0,
      beforeSend: () => null,
      maxEventsPerMinute: 1,
    });
    client.captureFeedback({ message: 'one' });
    client.captureFeedback({ message: 'two' });
    await client.flush();
    expect(feedback().map((item) => item.contexts.feedback['message'])).toEqual(['one', 'two']);
  });

  it('stops under the feedback rate-limit category only, and reports what it dropped as feedback', async () => {
    const { client, feedback, sent, reports } = setUp({}, (envelope) =>
      envelope.items[0]?.header['type'] === 'feedback'
        ? { status: 200, rateLimits: '60:feedback', body: {} }
        : { status: 200, body: { id: 'x', replay: 'skip' } },
    );
    client.captureFeedback({ message: 'first' });
    await client.flush();
    client.captureFeedback({ message: 'second' });
    client.captureMessage('still sent');
    await client.flush();
    expect(feedback().map((item) => item.contexts.feedback['message'])).toEqual(['first']);
    expect(sent.filter((envelope) => envelope.items[0]?.header['type'] === 'event')).toHaveLength(
      1,
    );
    client.sendClientReport();
    await client.flush();
    expect(reports()[0]?.discarded_events).toEqual([
      { reason: 'ratelimit_backoff', category: 'feedback', quantity: 1 },
    ]);
  });

  it('reads the feedback category of the rate limits header', () => {
    expect(parseRateLimits('30:feedback;replay', 0)).toEqual({ feedback: 30_000, replay: 30_000 });
  });

  it('uploads the last minute of the replay in the same envelope of every feedback, linked by its own replay_id', async () => {
    const replay = replayOf(new Uint8Array([31, 139, 8]));
    const { client, sent, feedback } = setUp({ replay });
    const id = client.captureFeedback({ message: 'Broken', withReplay: true });
    const again = client.captureFeedback({ message: 'Again', withReplay: true });
    await client.flush();
    for (const eventId of [id, again]) {
      expect(
        sent
          .find((envelope) => envelope.header['event_id'] === eventId)
          ?.items.map((item) => item.header),
      ).toEqual([
        { type: 'feedback', length: expect.any(Number) as number },
        { type: 'replay', content_type: 'application/gzip', length: 3 },
      ]);
    }
    const replayIdOf = (message: string) =>
      feedback().find((item) => item.contexts.feedback['message'] === message)?.contexts.feedback[
        'replay_id'
      ];
    const ids = [replayIdOf('Broken'), replayIdOf('Again')];
    for (const replayId of ids) expect(replayId).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set([...ids, id, again, 'abcdefabcdefabcdefabcdefabcdef12']).size).toBe(5);
    expect(replay.taken()).toBe(2);
  });

  it('sends no replay without one held, without withReplay, or while replays are rate limited', async () => {
    const empty = setUp({ replay: replayOf(null) });
    empty.client.captureFeedback({ message: 'none held', withReplay: true });
    await empty.client.flush();
    expect(empty.sent[0]?.items.map((item) => item.header['type'])).toEqual(['feedback']);
    expect(empty.feedback()[0]?.contexts.feedback['replay_id']).toBeUndefined();

    const notAsked = replayOf(new Uint8Array([1]));
    const plain = setUp({ replay: notAsked });
    plain.client.captureFeedback({ message: 'no replay' });
    await plain.client.flush();
    expect(notAsked.taken()).toBe(0);

    const limited = replayOf(new Uint8Array([1]));
    const { client, feedback } = setUp({ replay: limited }, () => ({
      status: 200,
      rateLimits: '60:replay',
      body: { id: 'x', replay: 'skip' },
    }));
    client.captureMessage('limits replays');
    await client.flush();
    client.captureFeedback({ message: 'limited', withReplay: true });
    await client.flush();
    expect(limited.taken()).toBe(0);
    expect(feedback()[0]?.contexts.feedback['replay_id']).toBeUndefined();
  });

  it('sends the files given in attachments after the feedback item, in the same envelope, leaving out those over the size caps', async () => {
    const { client, sent } = setUp();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    client.captureFeedback({
      message: 'The total looks wrong',
      attachments: [
        { filename: 'screenshot.png', data: png, contentType: 'image/png' },
        { filename: 'huge.bin', data: new Uint8Array(MAX_ATTACHMENT_BYTES + 1) },
      ],
    });
    await client.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.items.map((item) => item.header)).toEqual([
      expect.objectContaining({ type: 'feedback' }),
      {
        type: 'attachment',
        filename: 'screenshot.png',
        content_type: 'image/png',
        attachment_type: 'event.attachment',
        length: png.length,
      },
    ]);
    expect(sent[0]?.items[1]?.payload).toEqual(png);
  });
});
