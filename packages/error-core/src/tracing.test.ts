import { describe, expect, it } from 'vitest';
import {
  Scope,
  captureLog,
  continueTrace,
  getActiveSpan,
  getRootSpan,
  getTraceData,
  getTraceMetaTags,
  isTracingSuppressed,
  setCurrentClient,
  setHttpStatus,
  setMeasurement,
  spanToJSON,
  startInactiveSpan,
  startNewTrace,
  startSpan,
  startSpanManual,
  suppressTracing,
  updateSpanName,
  withActiveSpan,
  type SamplingContext,
} from './index.js';
import { START, asyncIsolation, startClient, type Json } from '../test/ingest.js';

const HEX_16 = expect.stringMatching(/^[0-9a-f]{16}$/) as unknown;
const HEX_32 = expect.stringMatching(/^[0-9a-f]{32}$/) as unknown;
const TRACE = '0123456789abcdef0123456789abcdef';
const PARENT = 'fedcba9876543210';
const on = { tracesSampleRate: 1 };

const names = (entries: Json[]): unknown[] => entries.map((entry) => entry['name']);
const valueOf = (span: Json | undefined, key: string): unknown =>
  (span?.['attributes'] as Record<string, Json> | undefined)?.[key]?.['value'];

describe('the envelope of spans', () => {
  it('sends a finished trace as one span item with typed attributes and the trace in its header', async () => {
    const { client, sent, advance } = startClient({
      ...on,
      release: 'shop@1.0.0',
      environment: 'staging',
      initialScope: { user: { id: 'u-1', email: 'ada@example.com', username: 'ada' } },
    });
    client.scope.setAttribute('tenant', 'acme');
    const answer = startSpan(
      {
        name: 'checkout',
        op: 'task',
        attributes: { items: 3, total: 9.5, paid: true, skus: ['a'] },
      },
      (root) => {
        advance(10);
        startSpan({ name: 'charge', attributes: { size: { value: 12, unit: 'byte' } } }, () => {
          advance(20);
        });
        root.setAttributes({ broken: Number.NaN, items: 4 });
        return 'done';
      },
    );
    expect(answer).toBe('done');
    await client.flush();

    const common = {
      'sentry.trace_lifecycle': { value: 'stream', type: 'string' },
      'sentry.segment.name': { value: 'checkout', type: 'string' },
      'sentry.segment.id': { value: HEX_16, type: 'string' },
      'sentry.origin': { value: 'manual', type: 'string' },
      'sentry.sdk.name': { value: 'probara.javascript.test', type: 'string' },
      'sentry.sdk.version': { value: '1.2.3', type: 'string' },
      'sentry.release': { value: 'shop@1.0.0', type: 'string' },
      'sentry.environment': { value: 'staging', type: 'string' },
      'user.id': { value: 'u-1', type: 'string' },
      'user.name': { value: 'ada', type: 'string' },
      tenant: { value: 'acme', type: 'string' },
    };
    expect(sent).toEqual([
      {
        header: {
          sent_at: '2023-11-14T22:13:20.030Z',
          sdk: { name: 'probara.javascript.test', version: '1.2.3' },
          trace: {
            trace_id: HEX_32,
            public_key: 'pek_test',
            release: 'shop@1.0.0',
            environment: 'staging',
            transaction: 'checkout',
            sampled: 'true',
            sample_rand: '0.5',
            sample_rate: '1',
          },
        },
        items: [
          {
            header: {
              type: 'span',
              item_count: 2,
              content_type: 'application/vnd.sentry.items.span.v2+json',
              length: expect.any(Number) as unknown,
            },
            payload: {
              version: 2,
              items: [
                {
                  name: 'charge',
                  trace_id: HEX_32,
                  span_id: HEX_16,
                  parent_span_id: HEX_16,
                  start_timestamp: 1_700_000_000.01,
                  end_timestamp: 1_700_000_000.03,
                  is_segment: false,
                  status: 'ok',
                  attributes: { ...common, size: { value: 12, type: 'integer', unit: 'byte' } },
                },
                {
                  name: 'checkout',
                  trace_id: HEX_32,
                  span_id: HEX_16,
                  start_timestamp: 1_700_000_000,
                  end_timestamp: 1_700_000_000.03,
                  is_segment: true,
                  status: 'ok',
                  attributes: {
                    ...common,
                    'sentry.op': { value: 'task', type: 'string' },
                    'sentry.segment.name.source': { value: 'custom', type: 'string' },
                    'sentry.sample_rate': { value: 1, type: 'integer' },
                    items: { value: 4, type: 'integer' },
                    total: { value: 9.5, type: 'double' },
                    paid: { value: true, type: 'boolean' },
                    skus: { value: ['a'], type: 'array' },
                  },
                },
              ],
            },
          },
        ],
      },
    ]);
    const [child, root] = sent[0]?.items[0]?.payload['items'] as Json[];
    expect(child?.['parent_span_id']).toBe(root?.['span_id']);
    expect(child?.['trace_id']).toBe(root?.['trace_id']);
    expect(sent[0]?.header['trace']).toMatchObject({ trace_id: root?.['trace_id'] });
    expect(valueOf(child, 'sentry.segment.id')).toBe(root?.['span_id']);
  });

  it('adds the request settings and the segment attributes of a browser, and the email with userInfo', async () => {
    const { client, sent } = startClient({
      ...on,
      platform: 'browser',
      dataCollection: { userInfo: true },
      initialScope: { user: { email: 'ada@example.com', ip_address: '10.0.0.1' } },
      segmentAttributes: () => ({ 'browser.name': 'Chrome' }),
      integrations: [{ name: 'Dedupe' }],
    });
    startSpan({ name: 'page' }, () => {
      startSpan({ name: 'child' }, () => undefined);
    });
    await client.flush();
    const payload = sent[0]?.items[0]?.payload;
    const [child, root] = payload?.['items'] as Json[];
    expect(payload?.['ingest_settings']).toEqual({ infer_ip: 'auto', infer_user_agent: 'auto' });
    expect([valueOf(root, 'browser.name'), valueOf(child, 'browser.name')]).toEqual([
      'Chrome',
      undefined,
    ]);
    expect(valueOf(root, 'sentry.sdk.integrations')).toEqual(['Dedupe']);
    expect([valueOf(root, 'user.email'), valueOf(root, 'user.ip_address')]).toEqual([
      'ada@example.com',
      '10.0.0.1',
    ]);
  });

  it('sends one envelope per trace', async () => {
    const { client, sent } = startClient(on);
    startSpan({ name: 'one' }, () => undefined);
    startNewTrace(() => {
      startSpan({ name: 'two' }, () => undefined);
    });
    await client.flush();
    expect(sent.map((envelope) => names(envelope.items[0]?.payload['items'] as Json[]))).toEqual([
      ['one'],
      ['two'],
    ]);
    expect(
      new Set(sent.map((envelope) => (envelope.header['trace'] as Json)['trace_id'])).size,
    ).toBe(2);
  });

  it('serializes links with their attributes, and the status message as an attribute', async () => {
    const { client, entries } = startClient(on);
    const context = { traceId: TRACE, spanId: PARENT, traceFlags: 1 as const };
    startSpan({ name: 'linked', links: [{ context }] }, (span) => {
      span.addLink({
        context: { ...context, traceFlags: 0 },
        attributes: { 'sentry.link.type': 'previous_trace' },
      });
      span.setStatus({ code: 2, message: 'not_found' });
    });
    startSpan({ name: 'stopped' }, (span) => span.setStatus({ code: 2, message: 'cancelled' }));
    await client.flush();
    const [linked, stopped] = entries('span');
    expect(linked?.['links']).toEqual([
      { trace_id: TRACE, span_id: PARENT, sampled: true },
      {
        trace_id: TRACE,
        span_id: PARENT,
        sampled: false,
        attributes: { 'sentry.link.type': { value: 'previous_trace', type: 'string' } },
      },
    ]);
    expect([linked?.['status'], valueOf(linked, 'sentry.status.message')]).toEqual([
      'error',
      'not_found',
    ]);
    expect([stopped?.['status'], valueOf(stopped, 'sentry.status.message')]).toEqual([
      'ok',
      'cancelled',
    ]);
  });
});

describe('when spans are sent', () => {
  it('sends them 500 ms after the segment ends', () => {
    const { sent, advance } = startClient(on);
    startSpan({ name: 'quick' }, () => undefined);
    advance(499);
    expect(sent).toHaveLength(0);
    advance(1);
    expect(sent).toHaveLength(1);
  });

  it('sends the finished children of an open segment 5 s after the first one, under its later name', () => {
    const { entries, advance } = startClient(on);
    startSpanManual({ name: 'GET /orders/7' }, (root, finish) => {
      startSpan({ name: 'query' }, () => undefined);
      root.updateName('GET /orders/:id');
      advance(4999);
      expect(entries('span')).toEqual([]);
      advance(1);
      expect(entries('span').map((span) => valueOf(span, 'sentry.segment.name'))).toEqual([
        'GET /orders/:id',
      ]);
      root.updateName('later');
      finish();
      advance(500);
    });
    expect(names(entries('span'))).toEqual(['query', 'later']);
  });

  it('keeps the trace header it sent first for the rest of the trace', () => {
    const { sent, advance } = startClient(on);
    startSpanManual({ name: 'first name' }, (root, finish) => {
      startSpan({ name: 'child' }, () => undefined);
      advance(5000);
      root.updateName('second name');
      finish();
      advance(500);
    });
    expect(sent.map((envelope) => (envelope.header['trace'] as Json)['transaction'])).toEqual([
      'first name',
      'first name',
    ]);
  });

  it('sends a trace as soon as it holds 1000 spans', () => {
    const { sent } = startClient(on);
    startSpanManual({ name: 'big' }, () => {
      for (let index = 0; index < 1001; index += 1) startInactiveSpan({ name: 's' }).end();
    });
    expect(sent.map((envelope) => envelope.items[0]?.header['item_count'])).toEqual([1000]);
  });

  it('never sends a span ended twice again', async () => {
    const { client, entries } = startClient(on);
    const span = startInactiveSpan({ name: 'once' });
    span.end();
    span.end();
    await client.flush();
    expect(entries('span')).toHaveLength(1);
    expect(span.isRecording()).toBe(false);
  });
});

describe('startSpan', () => {
  it('ends the span when the promise settles, and marks a rejection as an error it rethrows', async () => {
    const { client, entries, advance } = startClient(on);
    const failure = new Error('declined');
    await expect(
      startSpan({ name: 'async' }, async () => {
        await Promise.resolve();
        advance(30);
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(() =>
      startSpan({ name: 'sync' }, (span) => {
        span.setStatus({ code: 2, message: 'aborted' });
        throw failure;
      }),
    ).toThrow(failure);
    await client.flush();
    expect(
      entries('span').map((span) => [
        span['name'],
        span['status'],
        valueOf(span, 'sentry.status.message'),
        Math.round(
          ((span['end_timestamp'] as number) - (span['start_timestamp'] as number)) * 1000,
        ),
      ]),
    ).toEqual([
      ['async', 'error', 'internal_error', 30],
      ['sync', 'error', 'aborted', 0],
    ]);
  });

  it('takes times in seconds, milliseconds, a Date or hrtime, and never ends before it starts', async () => {
    const { client, entries } = startClient(on);
    for (const [startTime, end] of [
      [1_699_999_000, 1_699_999_001.5],
      [1_699_999_000_000, 1_699_999_001_500],
      [new Date(1_699_999_000_000), new Date(1_699_999_001_500)],
      [
        [1_699_999_000, 0],
        [1_699_999_001, 500_000_000],
      ],
    ] as const) {
      startInactiveSpan({ name: 'timed', startTime }).end(end);
    }
    startInactiveSpan({ name: 'backwards', startTime: 1_699_999_000 }).end(1_699_998_000);
    await client.flush();
    const times = entries('span').map((span) => [span['start_timestamp'], span['end_timestamp']]);
    expect(times).toEqual([
      ...Array.from({ length: 4 }, () => [1_699_999_000, 1_699_999_001.5]),
      [1_699_999_000, 1_699_999_000],
    ]);
  });

  it('makes a root with parentSpan null, a child of a given parent, and a segment inside a trace with forceTransaction', async () => {
    const { client, entries } = startClient(on);
    const other = startInactiveSpan({ name: 'other', parentSpan: null });
    startSpan({ name: 'outer' }, () => {
      startSpan({ name: 'alone', parentSpan: null }, () => undefined);
      startSpan({ name: 'adopted', parentSpan: other }, () => undefined);
      startSpan({ name: 'forced', forceTransaction: true }, () => undefined);
    });
    other.end();
    await client.flush();
    const byName = new Map(entries('span').map((span) => [span['name'], span]));
    expect(byName.get('alone')).toMatchObject({ is_segment: true });
    expect(byName.get('alone')).not.toHaveProperty('parent_span_id');
    expect(byName.get('adopted')?.['parent_span_id']).toBe(byName.get('other')?.['span_id']);
    expect(byName.get('forced')).toMatchObject({
      is_segment: true,
      parent_span_id: byName.get('outer')?.['span_id'],
      trace_id: byName.get('outer')?.['trace_id'],
    });
    expect(valueOf(byName.get('forced'), 'sentry.segment.name')).toBe('forced');
  });

  it('records nothing with onlyIfParent and no parent, and lets the spans inside start their own trace', async () => {
    const { client, entries, discarded } = startClient(on);
    startSpan({ name: 'query', onlyIfParent: true }, (span) => {
      expect(span.isRecording()).toBe(false);
      startSpan({ name: 'inside' }, () => undefined);
    });
    await client.flush();
    expect(names(entries('span'))).toEqual(['inside']);
    expect(entries('span')[0]).not.toHaveProperty('parent_span_id');
    expect(await discarded()).toEqual([
      { reason: 'no_parent_span', category: 'span', quantity: 1 },
    ]);
  });

  it('leaves the scope outside untouched, and runs with a copy of a given scope', async () => {
    const { client, entries } = startClient(on);
    const scope = new Scope();
    scope.setAttribute('from', 'given');
    startSpan({ name: 'scoped', scope }, () => {
      client.scope.setAttribute('inside', 1);
    });
    startSpan({ name: 'after' }, () => undefined);
    await client.flush();
    expect(entries('span').map((span) => [valueOf(span, 'from'), valueOf(span, 'inside')])).toEqual(
      [
        ['given', 1],
        [undefined, undefined],
      ],
    );
    expect(scope.getAttributes()).toEqual({ from: 'given' });
  });

  it('never makes an inactive or manual span the parent of what follows it', async () => {
    const { client, entries } = startClient(on);
    startSpan({ name: 'root' }, () => {
      const inactive = startInactiveSpan({ name: 'inactive' });
      startSpan({ name: 'sibling' }, () => undefined);
      withActiveSpan(inactive, () => {
        startSpan({ name: 'nested' }, () => undefined);
      });
      withActiveSpan(null, () => {
        expect(getActiveSpan()).toBeUndefined();
      });
      inactive.end();
    });
    await client.flush();
    const byName = new Map(entries('span').map((span) => [span['name'], span]));
    expect(byName.get('sibling')?.['parent_span_id']).toBe(byName.get('root')?.['span_id']);
    expect(byName.get('nested')?.['parent_span_id']).toBe(byName.get('inactive')?.['span_id']);
  });

  it('keeps concurrent work apart with an async context', async () => {
    const { client, entries } = startClient({ ...on, isolation: asyncIsolation() });
    const job = (name: string) =>
      startSpan({ name, parentSpan: null }, async () => {
        await Promise.resolve();
        await startSpan({ name: `${name} child` }, () => Promise.resolve());
      });
    await Promise.all([job('a'), job('b')]);
    await client.flush();
    const byName = new Map(entries('span').map((span) => [span['name'], span]));
    for (const name of ['a', 'b']) {
      expect(byName.get(`${name} child`)?.['parent_span_id']).toBe(byName.get(name)?.['span_id']);
    }
  });

  it('without an async context, gives the children started after an await to the root still running', async () => {
    const { client, entries } = startClient({ ...on, parentSpanIsAlwaysRootSpan: true });
    await startSpan({ name: 'root' }, async () => {
      startSpan({ name: 'first' }, () => {
        startSpan({ name: 'deep' }, () => undefined);
      });
      await Promise.resolve();
      startSpan({ name: 'second' }, () => undefined);
    });
    startSpan({ name: 'next' }, () => undefined);
    await client.flush();
    const spans = entries('span');
    const root = spans.find((span) => span['name'] === 'root')?.['span_id'];
    expect(spans.map((span) => [span['name'], span['parent_span_id']])).toEqual([
      ['deep', root],
      ['first', root],
      ['second', root],
      ['root', undefined],
      ['next', undefined],
    ]);
  });
});

describe('what is set inside a span', () => {
  it('stays on the scope around it, but not outside a withScope of the app', async () => {
    const { client, sent } = startClient(on);
    client.withIsolationScope(() => {
      startSpan({ name: 'request' }, () => {
        startSpan({ name: 'login' }, () => {
          client.updateScope((scope) => scope.setTag('plan', 'pro'));
          client.addBreadcrumb({ message: 'logged in' });
        });
        client.withScope(() => {
          suppressTracing(() => {
            client.updateScope((scope) => scope.setTag('step', 'pay'));
          });
          client.captureMessage('inside');
        });
      });
      client.captureMessage('after');
    });
    client.captureMessage('elsewhere');
    await client.flush();
    const events = sent
      .flatMap((envelope) => envelope.items)
      .filter((item) => item.header['type'] === 'event')
      .map(({ payload }) => [
        payload['message'],
        payload['tags'],
        (payload['breadcrumbs'] as { values: Json[] } | undefined)?.values.length,
      ]);
    expect(events).toEqual([
      ['inside', { plan: 'pro', step: 'pay' }, 1],
      ['after', { plan: 'pro' }, 1],
      ['elsewhere', undefined, undefined],
    ]);
  });
});

describe('the helpers of a span', () => {
  it('finds the root, renames it for good and reads it as JSON', () => {
    startClient(on);
    startSpan({ name: 'root', op: 'http.server', attributes: { a: 1 } }, (root) => {
      startSpan({ name: 'child' }, (child) => {
        expect(getActiveSpan()).toBe(child);
        expect(getRootSpan(child)).toBe(root);
      });
      updateSpanName(root, 'named');
      setHttpStatus(root, 404);
      setMeasurement('queue', 5, 'millisecond');
      expect(spanToJSON(root)).toEqual({
        description: 'named',
        op: 'http.server',
        origin: 'manual',
        status: 'not_found',
        span_id: root.spanContext().spanId,
        trace_id: root.spanContext().traceId,
        start_timestamp: START / 1000,
        is_segment: true,
        data: {
          a: 1,
          'sentry.op': 'http.server',
          'sentry.origin': 'manual',
          'sentry.sample_rate': 1,
          'sentry.segment.name.source': 'custom',
          'http.response.status_code': 404,
          queue: { value: 5, unit: 'millisecond' },
        },
      });
    });
  });

  it('maps every HTTP status to its span status', () => {
    startClient(on);
    const statuses = [
      200, 302, 400, 401, 403, 404, 409, 413, 429, 499, 418, 500, 501, 503, 504, 599,
    ];
    expect(
      statuses.map((status) => {
        const span = startInactiveSpan({ name: 's' });
        setHttpStatus(span, status);
        return spanToJSON(span).status;
      }),
    ).toEqual([
      'ok',
      'ok',
      'invalid_argument',
      'unauthenticated',
      'permission_denied',
      'not_found',
      'already_exists',
      'failed_precondition',
      'resource_exhausted',
      'cancelled',
      'invalid_argument',
      'internal_error',
      'unimplemented',
      'unavailable',
      'deadline_exceeded',
      'internal_error',
    ]);
  });
});

describe('sampling', () => {
  it('is off without a rate or a sampler: nothing is sent nor counted, and errors keep the trace', async () => {
    const { client, sent, entries, discarded } = startClient();
    startSpan({ name: 'off' }, (span) => {
      expect(span.isRecording()).toBe(false);
      client.captureMessage('inside');
      expect(getTraceData()['sentry-trace']).toMatch(
        new RegExp(`^${client.traceContext().trace_id}-[0-9a-f]{16}$`),
      );
    });
    expect(await discarded()).toEqual([]);
    expect(entries('span')).toEqual([]);
    expect((sent[0]?.items[0]?.payload['contexts'] as Json)['trace']).toEqual(
      client.traceContext(),
    );
  });

  it('drops a whole trace below the rate, counting each span, and says so in the headers', async () => {
    const { entries, discarded } = startClient({ tracesSampleRate: 0.5 });
    startSpan({ name: 'root' }, () => {
      startSpan({ name: 'child' }, () => undefined);
      expect(getTraceData()['sentry-trace']).toMatch(/-0$/);
      expect(getTraceData().baggage).toContain('sentry-sampled=false');
      expect(getTraceData().baggage).toContain('sentry-sample_rate=0.5');
    });
    expect(await discarded()).toEqual([{ reason: 'sample_rate', category: 'span', quantity: 2 }]);
    expect(entries('span')).toEqual([]);
  });

  it('asks tracesSampler with the name, the attributes and the parent, and prefers it to the rate', async () => {
    const seen: SamplingContext[] = [];
    const { client, entries } = startClient({
      tracesSampleRate: 1,
      tracesSampler: (context) => {
        seen.push(context);
        return context.name === 'kept' ? context.inheritOrSampleWith(0) : false;
      },
    });
    client.scope.setRequest({ url: 'https://shop.test/pay', method: 'POST' });
    startSpan({ name: 'dropped', attributes: { route: '/health' } }, () => undefined);
    continueTrace(
      {
        sentryTrace: `${TRACE}-${PARENT}-1`,
        baggage: `sentry-trace_id=${TRACE},sentry-sample_rate=0.8,sentry-sample_rand=0.7`,
      },
      () => {
        startSpan({ name: 'kept' }, () => undefined);
      },
    );
    await client.flush();
    expect(names(entries('span'))).toEqual(['kept']);
    expect(valueOf(entries('span')[0], 'sentry.sample_rate')).toBe(0.8);
    expect(
      seen.map((context) => ({ ...context, inheritOrSampleWith: undefined, location: undefined })),
    ).toEqual([
      {
        name: 'dropped',
        attributes: { route: '/health', 'sentry.origin': 'manual' },
        normalizedRequest: { url: 'https://shop.test/pay', method: 'POST' },
      },
      {
        name: 'kept',
        attributes: { 'sentry.origin': 'manual' },
        normalizedRequest: { url: 'https://shop.test/pay', method: 'POST' },
        parentSampled: true,
        parentSampleRate: 0.8,
      },
    ]);
  });

  it('falls back to the rate when the sampler throws, and drops the trace for an answer that is no rate', async () => {
    const { client, entries } = startClient({
      tracesSampleRate: 1,
      tracesSampler: ({ name }) => {
        if (name === 'throws') throw new Error('sampler');
        return 'often' as unknown as number;
      },
    });
    startSpan({ name: 'throws' }, () => undefined);
    startSpan({ name: 'odd' }, () => undefined);
    await client.flush();
    expect(names(entries('span'))).toEqual(['throws']);
  });

  it('follows the decision of the caller whatever its own rate', async () => {
    const { client, entries } = startClient({ tracesSampleRate: 0 });
    continueTrace({ sentryTrace: `${TRACE}-${PARENT}-1` }, () => {
      startSpan({ name: 'followed' }, () => undefined);
    });
    continueTrace({ sentryTrace: `${TRACE}-${PARENT}-0` }, () => {
      startSpan({ name: 'refused' }, () => undefined);
    });
    await client.flush();
    expect(entries('span')).toMatchObject([
      { name: 'followed', trace_id: TRACE, parent_span_id: PARENT, is_segment: true },
    ]);
  });
});

describe('continuing and starting traces', () => {
  it('sends the header of the caller unchanged, and passes it on', async () => {
    const { client, sent } = startClient({ ...on, release: 'mine@1' });
    const baggage = `sentry-trace_id=${TRACE},sentry-release=theirs%402,sentry-sampled=true,sentry-sample_rate=0.25,vendor=1`;
    continueTrace({ sentryTrace: `${TRACE}-${PARENT}-1`, baggage }, () => {
      startSpan({ name: 'handler' }, (span) => {
        const data = getTraceData();
        expect(data['sentry-trace']).toBe(`${TRACE}-${span.spanContext().spanId}-1`);
        expect(data.baggage).toBe(
          `sentry-trace_id=${TRACE},sentry-release=theirs%402,sentry-sampled=true,sentry-sample_rate=0.25`,
        );
      });
    });
    await client.flush();
    expect(sent[0]?.header['trace']).toEqual({
      trace_id: TRACE,
      release: 'theirs@2',
      sampled: 'true',
      sample_rate: '0.25',
    });
  });

  it('starts a new trace for the request of another organization, or an unnamed one when strict', () => {
    const traceOf = (options: object, orgId?: string): string => {
      startClient({ ...on, ...options });
      const baggage = `sentry-trace_id=${TRACE}${orgId === undefined ? '' : `,sentry-org_id=${orgId}`}`;
      return continueTrace({ sentryTrace: `${TRACE}-${PARENT}-1`, baggage }, () =>
        startSpan({ name: 's' }, (span) => span.spanContext().traceId),
      );
    };
    expect(traceOf({ orgId: 7 }, '7')).toBe(TRACE);
    expect(traceOf({ orgId: 7 }, '8')).not.toBe(TRACE);
    expect(traceOf({ dsn: 'https://k@o8.ingest.test/1' }, '8')).toBe(TRACE);
    expect(traceOf({ orgId: 7 })).toBe(TRACE);
    expect(traceOf({ orgId: 7, strictTraceContinuation: true })).not.toBe(TRACE);
    expect(traceOf({ strictTraceContinuation: true })).toBe(TRACE);
  });

  it('continues a W3C traceparent when there is no sentry-trace', () => {
    startClient(on);
    continueTrace({ traceparent: `00-${TRACE}-${PARENT}-01` }, () => {
      startSpan({ name: 's' }, (span) => {
        expect(spanToJSON(span)).toMatchObject({ trace_id: TRACE, parent_span_id: PARENT });
      });
    });
  });

  it('offers the trace as headers and meta tags, with traceparent when asked', () => {
    startClient({ ...on, propagateTraceparent: true, release: 'shop@"1"' });
    startSpan({ name: 'render' }, (span) => {
      const { traceId, spanId } = span.spanContext();
      expect(getTraceData()).toEqual({
        'sentry-trace': `${traceId}-${spanId}-1`,
        traceparent: `00-${traceId}-${spanId}-01`,
        baggage: [
          `sentry-trace_id=${traceId}`,
          'sentry-public_key=pek_test',
          'sentry-release=shop%40%221%22',
          'sentry-environment=production',
          'sentry-transaction=render',
          'sentry-sampled=true',
          'sentry-sample_rand=0.5',
          'sentry-sample_rate=1',
        ].join(','),
      });
      expect(getTraceMetaTags().split('\n')[0]).toBe(
        `<meta name="sentry-trace" content="${traceId}-${spanId}-1"/>`,
      );
    });
  });

  it('leaves a name taken from a URL out of the trace header', () => {
    startClient(on);
    startSpan({ name: '/orders/7', attributes: { 'sentry.segment.name.source': 'url' } }, () => {
      expect(getTraceData().baggage).not.toContain('transaction');
    });
  });

  it('gives startNewTrace a trace of its own, outside the active span', async () => {
    const { client, entries } = startClient(on);
    startSpan({ name: 'outer' }, () => {
      startNewTrace(() => {
        startSpan({ name: 'fresh' }, () => undefined);
      });
    });
    await client.flush();
    const [fresh, outer] = entries('span');
    expect([fresh?.['name'], fresh?.['is_segment']]).toEqual(['fresh', true]);
    expect(fresh?.['trace_id']).not.toBe(outer?.['trace_id']);
  });

  it('gives each root its own trace on a server, and its errors and logs the same one', async () => {
    const { client, sent, entries } = startClient({
      ...on,
      isolation: asyncIsolation(),
      traceEachEvent: true,
    });
    for (const name of ['a', 'b']) {
      startSpan({ name }, (span) => {
        client.captureMessage(name);
        captureLog({ level: 'info', message: name });
        expect(client.traceContext()).toEqual({
          trace_id: span.spanContext().traceId,
          span_id: span.spanContext().spanId,
        });
      });
    }
    await client.flush();
    const spans = entries('span').map((span) => span['trace_id']);
    const errors = sent
      .flatMap((envelope) => envelope.items)
      .filter((item) => item.header['type'] === 'event')
      .map((item) => ((item.payload['contexts'] as Json)['trace'] as Json)['trace_id']);
    expect(new Set(spans).size).toBe(2);
    expect(errors).toEqual(spans);
    expect(entries('log').map((log) => log['trace_id'])).toEqual(spans);
  });
});

describe('suppressTracing', () => {
  it('records no span inside, nor counts it, and holds while the SDK sends', async () => {
    let during: boolean | undefined;
    const { client, entries, discarded } = startClient(on, () => {
      during = isTracingSuppressed();
      startSpan({ name: 'request' }, () => undefined);
      return { status: 200 };
    });
    startSpan({ name: 'kept' }, () => {
      suppressTracing(() => {
        startSpan({ name: 'hidden' }, () => undefined);
      });
    });
    await client.flush();
    expect(during).toBe(true);
    expect(isTracingSuppressed()).toBe(false);
    expect(await discarded()).toEqual([]);
    expect(names(entries('span'))).toEqual(['kept']);
  });
});

describe('ignoreSpans', () => {
  it('drops the trace of an ignored segment, and gives the children of an ignored child to its parent', async () => {
    const { client, entries, discarded } = startClient({
      ...on,
      ignoreSpans: [
        /^GET \/health/,
        { op: 'cache', attributes: { hit: true } },
        { name: 'noise', op: 'other' },
      ],
    });
    startSpan({ name: 'GET /health/live' }, () => {
      startSpan({ name: 'ping' }, () => undefined);
    });
    startSpan({ name: 'root' }, () => {
      startSpan({ name: 'lookup', op: 'cache', attributes: { hit: true } }, () => {
        startSpan({ name: 'nested' }, () => undefined);
      });
      startSpan({ name: 'lookup', op: 'cache', attributes: { hit: false } }, () => undefined);
      startSpan({ name: 'noise' }, () => undefined);
    });
    await client.flush();
    const spans = entries('span');
    const root = spans.at(-1);
    expect(names(spans)).toEqual(['nested', 'lookup', 'noise', 'root']);
    expect(spans[0]?.['parent_span_id']).toBe(root?.['span_id']);
    expect(await discarded()).toEqual([{ reason: 'ignored', category: 'span', quantity: 3 }]);
  });
});

describe('beforeSendSpan', () => {
  it('changes a span and cannot drop it; one it throws on is left out and counted', async () => {
    const { client, entries, discarded } = startClient({
      ...on,
      beforeSendSpan: (span) => {
        if (span.name === 'dropped') return null as never;
        if (span.name === 'broken') throw new Error('callback');
        span.attributes['region'] = { value: 'eu', type: 'string' };
        return { ...span, name: 'changed' };
      },
    });
    for (const name of ['one', 'dropped', 'broken']) startSpan({ name }, () => undefined);
    await client.flush();
    expect(names(entries('span'))).toEqual(['changed', 'dropped']);
    expect(await discarded()).toEqual([
      { reason: 'callback_error', category: 'span', quantity: 1 },
    ]);
    expect(valueOf(entries('span')[0], 'region')).toBe('eu');
  });
});

describe('without a client', () => {
  it('runs the callback with a span that does nothing', () => {
    setCurrentClient(undefined);
    expect(startSpan({ name: 'off' }, (span) => span.isRecording())).toBe(false);
    expect(continueTrace({ sentryTrace: 'x' }, () => 1)).toBe(1);
    expect(startNewTrace(() => 2)).toBe(2);
    expect(suppressTracing(() => 3)).toBe(3);
    expect(withActiveSpan(null, () => 4)).toBe(4);
    expect(startSpanManual({ name: 'off' }, (_span, finish) => finish)).toBeTypeOf('function');
    expect(getTraceData()).toEqual({});
    expect(getTraceMetaTags()).toBe('');
    startInactiveSpan({ name: 'off' }).end();
  });
});
