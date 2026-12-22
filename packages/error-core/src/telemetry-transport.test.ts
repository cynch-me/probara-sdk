import { describe, expect, it } from 'vitest';
import {
  createMemoryStore,
  logger,
  metrics,
  parseRateLimits,
  startSpan,
  type TransportResponse,
} from './index.js';
import { startClient, type Envelope } from '../test/ingest.js';

const on = { tracesSampleRate: 1 };
const typesOf = (sent: Envelope[]): unknown[] =>
  sent.flatMap((envelope) => envelope.items.map((item) => item.header['type']));

function everySignal(): void {
  startSpan({ name: 's' }, () => undefined);
  logger.info('l');
  metrics.count('m');
}

describe('rate limits by signal', () => {
  it('reads every category Probara counts', () => {
    const limits = parseRateLimits(
      '60:span:project:quota, 30:log_item;log_byte:key, 10:trace_metric;trace_metric_byte;transaction;profile;profile_chunk;attachment;unheard',
      0,
    );
    expect(limits).toEqual({
      span: 60_000,
      log_item: 30_000,
      log_byte: 30_000,
      trace_metric: 10_000,
      trace_metric_byte: 10_000,
      transaction: 10_000,
      profile: 10_000,
      profile_chunk: 10_000,
      attachment: 10_000,
    });
  });

  it.each<[string, string[], [string, unknown][]]>([
    ['span', ['trace_metric', 'log', 'event'], [['span', 1]]],
    [
      'log_byte',
      ['span', 'trace_metric', 'event'],
      [
        ['log_item', 1],
        ['log_byte', expect.any(Number)],
      ],
    ],
    [
      'trace_metric',
      ['span', 'log', 'event'],
      [
        ['trace_metric', 1],
        ['trace_metric_byte', expect.any(Number)],
      ],
    ],
    ['error', ['span', 'log', 'trace_metric'], [['error', 1]]],
  ])('a limit on %s stops that signal alone', async (category, kept, lost) => {
    let limited = false;
    const { client, sent, discarded } = startClient(on, () => ({
      status: 200,
      ...(limited ? {} : { rateLimits: `60:${category}` }),
    }));
    client.captureSession({
      sid: 'x',
      init: true,
      started: 0,
      timestamp: 0,
      status: 'ok',
      errors: 0,
    });
    client.captureFeedback({ message: 'first' });
    await client.flush();
    limited = true;
    sent.splice(0);
    everySignal();
    client.captureMessage('error');
    await client.flush();
    expect(typesOf(sent).sort()).toEqual([...kept].sort());
    expect(
      (await discarded()).map(({ reason, category, quantity }) => ({ reason, category, quantity })),
    ).toEqual(
      lost.map(([category, quantity]) => ({ reason: 'ratelimit_backoff', category, quantity })),
    );
  });

  it('drops the attachments of an event that a limit dropped', async () => {
    const { client, sent } = startClient({}, () => ({ status: 200, rateLimits: '60:error' }));
    client.captureMessage('limits');
    await client.flush();
    client.scope.addAttachment({ filename: 'a.txt', data: 'x' });
    client.captureMessage('dropped');
    await client.flush();
    expect(typesOf(sent)).toEqual(['event']);
  });
});

describe('telemetry that could not be sent', () => {
  it('is kept and retried apart from the errors, whose queue it never fills', async () => {
    let down = true;
    const store = createMemoryStore({ maxEnvelopes: 1 });
    const { client, sent, advance } = startClient({ ...on, store }, (): TransportResponse => ({
      status: down ? 503 : 200,
    }));
    everySignal();
    await client.flush();
    client.captureMessage('error');
    await client.flush();
    sent.splice(0);
    down = false;
    advance(60_000);
    await client.retryQueued();
    expect(typesOf(sent)).toEqual(['event', 'span', 'log', 'trace_metric']);
  });

  it('gives way to the errors queued when its category is limited', async () => {
    let answer: TransportResponse = { status: 503 };
    const { client, sent, discarded } = startClient(on, () => answer);
    everySignal();
    client.captureMessage('error');
    await client.flush();
    answer = { status: 200, rateLimits: '60:span;log_item' };
    sent.splice(0);
    await client.retryQueued();
    expect(typesOf(sent)).toEqual(['event', 'trace_metric']);
    expect((await discarded()).map((entry) => [entry['reason'], entry['category']])).toEqual([
      ['ratelimit_backoff', 'span'],
      ['ratelimit_backoff', 'log_item'],
      ['ratelimit_backoff', 'log_byte'],
    ]);
  });

  it('counts every span and log of an envelope the server refuses as too large', async () => {
    const { client, discarded } = startClient(on, () => ({ status: 413 }));
    startSpan({ name: 'a' }, () => {
      startSpan({ name: 'b' }, () => undefined);
    });
    for (let index = 0; index < 3; index += 1) logger.info('four');
    await client.flush();
    expect(await discarded()).toMatchObject([
      { reason: 'send_error', category: 'span', quantity: 2 },
      { reason: 'send_error', category: 'log_item', quantity: 3 },
      { reason: 'send_error', category: 'log_byte' },
    ]);
  });
});

describe('a slow connection', () => {
  it('holds the telemetry back, drops what passes its cap, and leaves room for errors', async () => {
    const answers: (() => void)[] = [];
    let hanging = true;
    const { client, sent, discarded, entries } = startClient({}, () =>
      hanging
        ? new Promise<TransportResponse>((resolve) => {
            answers.push(() => {
              resolve({ status: 200 });
            });
          })
        : { status: 200 },
    );
    for (let index = 0; index < 2000 + 1000 + 5; index += 1) logger.info('x');
    expect(sent).toHaveLength(20);
    client.captureMessage('error');
    expect(typesOf(sent).at(-1)).toBe('event');
    hanging = false;
    for (const answer of answers) answer();
    await client.flush();
    expect(entries('log')).toHaveLength(3000);
    expect(await discarded()).toEqual([
      { reason: 'buffer_overflow', category: 'log_item', quantity: 5 },
      { reason: 'buffer_overflow', category: 'log_byte', quantity: expect.any(Number) as unknown },
    ]);
  });
});

describe('the client report', () => {
  it('reports bytes apart, so their total never hides how many errors were dropped', async () => {
    const { client, sent } = startClient({ beforeSend: () => null, beforeSendLog: () => null });
    logger.info('y'.repeat(20_000));
    client.captureMessage('dropped');
    client.sendClientReport();
    await client.flush();
    expect(sent.map((envelope) => envelope.items[0]?.payload['discarded_events'])).toEqual([
      [
        { reason: 'before_send', category: 'log_item', quantity: 1 },
        { reason: 'before_send', category: 'error', quantity: 1 },
      ],
      [{ reason: 'before_send', category: 'log_byte', quantity: expect.any(Number) as unknown }],
    ]);
  });
});

describe('the active span', () => {
  it('is the trace of errors, check-ins and feedback', async () => {
    const { client, sent } = startClient(on);
    const context = startSpan({ name: 'job' }, () =>
      startSpan({ name: 'step' }, (span) => {
        client.captureException(new Error('x'));
        client.captureCheckIn({ monitorSlug: 'm', status: 'ok' });
        client.captureFeedback({ message: 'slow' });
        return span.spanContext();
      }),
    );
    await client.flush();
    const traces = sent
      .filter((envelope) => envelope.items[0]?.header['type'] !== 'span')
      .map((envelope) => (envelope.items[0]?.payload['contexts'] as { trace: unknown }).trace);
    expect(traces).toEqual(
      Array.from({ length: 3 }, () => ({
        trace_id: context.traceId,
        span_id: context.spanId,
        parent_span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
      })),
    );
  });
});

describe('the global scope', () => {
  it('is under every event, whatever the scope', async () => {
    const { client, sent } = startClient();
    client.globalScope.setTags({ region: 'eu', tier: 'free' }).setLevel('warning');
    client.scope.setTag('tier', 'paid');
    client.captureMessage('one');
    client.withIsolationScope((scope) => {
      scope.setLevel('fatal');
      client.captureMessage('two');
    });
    await client.flush();
    expect(sent.map((envelope) => envelope.items[0]?.payload)).toMatchObject([
      { tags: { region: 'eu', tier: 'paid' }, level: 'warning' },
      { tags: { region: 'eu', tier: 'paid' }, level: 'fatal' },
    ]);
  });
});
