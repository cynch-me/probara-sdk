import { describe, expect, it } from 'vitest';
import {
  Scope,
  captureLog,
  logger,
  metrics,
  setCurrentClient,
  startSpan,
  type Log,
  type Metric,
  type ReplayProvider,
} from './index.js';
import { SDK, asyncIsolation, startClient, type Json } from '../test/ingest.js';

const HEX_16 = expect.stringMatching(/^[0-9a-f]{16}$/) as unknown;
const HEX_32 = expect.stringMatching(/^[0-9a-f]{32}$/) as unknown;
const text = (value: unknown) => ({ value, type: 'string' });
const integer = (value: number) => ({ value, type: 'integer' });
const valueOf = (item: Json | undefined, key: string): unknown =>
  (item?.['attributes'] as Record<string, Json> | undefined)?.[key]?.['value'];

const replay = (continuous: boolean): ReplayProvider => ({
  replayId: () => 'c'.repeat(32),
  continuous: () => continuous,
  begin: () => undefined,
  take: () => Promise.resolve(null),
});

describe('logs', () => {
  it('sends them as one log item with their trace, severity and default attributes', async () => {
    const { client, sent, advance } = startClient({
      release: 'shop@1.0.0',
      environment: 'staging',
      tracesSampleRate: 1,
      telemetryAttributes: () => ({ 'server.address': 'web-1' }),
      initialScope: { user: { id: 'u-1', email: 'ada@example.com', username: 'ada' } },
      replay: replay(false),
    });
    client.scope.setAttribute('tenant', 'acme');
    logger.info('ready');
    logger.warn(logger.fmt`order ${7} took ${1.5}s`, { slow: true });
    advance(1);
    startSpan({ name: 'job' }, () => {
      logger.error('failed', { cause: { code: 'E1' }, 'user.id': 'mine', skipped: undefined });
    });
    await client.flush();
    const common = {
      'sentry.sdk.name': text(SDK.name),
      'sentry.sdk.version': text(SDK.version),
      'sentry.release': text('shop@1.0.0'),
      'sentry.environment': text('staging'),
      'user.id': text('u-1'),
      'user.name': text('ada'),
      'server.address': text('web-1'),
      'sentry.replay_id': text('c'.repeat(32)),
      'sentry._internal.replay_is_buffering': { value: true, type: 'boolean' },
      tenant: text('acme'),
    };
    const trace = client.traceContext().trace_id;
    expect(sent.filter((envelope) => envelope.items[0]?.header['type'] === 'log')).toEqual([
      {
        header: { sent_at: '2023-11-14T22:13:20.001Z', sdk: SDK },
        items: [
          {
            header: {
              type: 'log',
              item_count: 3,
              content_type: 'application/vnd.sentry.items.log+json',
              length: expect.any(Number) as unknown,
            },
            payload: {
              version: 2,
              items: [
                {
                  timestamp: 1_700_000_000,
                  level: 'info',
                  body: 'ready',
                  trace_id: trace,
                  severity_number: 9,
                  attributes: { ...common, 'sentry.timestamp.sequence': integer(0) },
                },
                {
                  timestamp: 1_700_000_000,
                  level: 'warn',
                  body: 'order 7 took 1.5s',
                  trace_id: trace,
                  severity_number: 13,
                  attributes: {
                    ...common,
                    slow: { value: true, type: 'boolean' },
                    'sentry.message.template': text('order %s took %ss'),
                    'sentry.message.parameter.0': integer(7),
                    'sentry.message.parameter.1': { value: 1.5, type: 'double' },
                    'sentry.timestamp.sequence': integer(1),
                  },
                },
                {
                  timestamp: 1_700_000_000.001,
                  level: 'error',
                  body: 'failed',
                  trace_id: trace,
                  severity_number: 17,
                  attributes: {
                    ...common,
                    'user.id': text('mine'),
                    cause: text('{"code":"E1"}'),
                    'sentry.trace.parent_span_id': text(HEX_16),
                    'sentry.timestamp.sequence': integer(0),
                  },
                },
              ],
            },
          },
        ],
      },
    ]);
  });

  it('numbers each level, and takes a severity of its own from an integration', async () => {
    const { client, entries } = startClient();
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
      logger[level](level);
    }
    captureLog({ level: 'info', message: 'console.log', severityNumber: 10 });
    await client.flush();
    expect(entries('log').map((log) => [log['level'], log['severity_number']])).toEqual([
      ['trace', 1],
      ['debug', 5],
      ['info', 9],
      ['warn', 13],
      ['error', 17],
      ['fatal', 21],
      ['info', 10],
    ]);
  });

  it('sends no template without parameters, repairs broken text and removes secrets', async () => {
    const { client, entries } = startClient({
      scrub: (value) => value.replaceAll('hunter2', '[REDACTED]'),
    });
    logger.info(logger.fmt`plain`);
    logger.info('half \uD83D emoji hunter2', { note: 'x\uDC00', key: 'hunter2' });
    await client.flush();
    const [plain, broken] = entries('log');
    expect(valueOf(plain, 'sentry.message.template')).toBeUndefined();
    expect(broken?.['body']).toBe('half \uFFFD emoji [REDACTED]');
    expect([valueOf(broken, 'note'), valueOf(broken, 'key')]).toEqual(['x\uFFFD', '[REDACTED]']);
  });

  it('reads the scope given, the isolation scope and the global scope, the nearest first', async () => {
    const { client, entries } = startClient({ isolation: asyncIsolation() });
    client.globalScope.setAttributes({ a: 'global', b: 'global', c: 'global' });
    client.withIsolationScope((isolation) => {
      isolation.setAttributes({ b: 'isolation', c: 'isolation' });
      client.withScope((scope) => {
        scope.setAttribute('c', 'current');
        isolation.setAttribute('b', 'changed later');
        logger.info('merged');
      });
    });
    const given = new Scope();
    given.setAttribute('a', 'given');
    logger.info('given', {}, { scope: given });
    await client.flush();
    expect(entries('log').map((log) => ['a', 'b', 'c'].map((key) => valueOf(log, key)))).toEqual([
      ['global', 'changed later', 'current'],
      ['given', 'global', 'global'],
    ]);
  });

  it('lets beforeSendLog change or drop a log, and drops the one it throws on, counting items and bytes', async () => {
    const { client, entries, discarded } = startClient({
      beforeSendLog: (log: Log) => {
        if (log.message === 'secret') return null;
        if (log.message === 'broken') throw new Error('callback');
        return { ...log, message: log.message.toUpperCase(), attributes: { only: log.level } };
      },
    });
    logger.info('kept');
    logger.info('secret');
    logger.info('broken');
    await client.flush();
    expect(entries('log')).toMatchObject([{ body: 'KEPT', attributes: { only: text('info') } }]);
    const quantity = expect.any(Number) as unknown;
    expect(await discarded()).toEqual([
      { reason: 'before_send', category: 'log_item', quantity: 1 },
      { reason: 'callback_error', category: 'log_item', quantity: 1 },
      { reason: 'before_send', category: 'log_byte', quantity },
      { reason: 'callback_error', category: 'log_byte', quantity },
    ]);
  });

  it('sends 100 at a time at most, 5 s after the first one, or at 800,000 bytes', () => {
    const { sent, advance } = startClient();
    const counts = (): unknown[] => sent.map((envelope) => envelope.items[0]?.header['item_count']);
    for (let index = 0; index < 150; index += 1) logger.info('x');
    expect(counts()).toEqual([100]);
    advance(3000);
    logger.info('later');
    advance(1999);
    expect(counts()).toEqual([100]);
    advance(1);
    expect(counts()).toEqual([100, 51]);
    logger.info('y'.repeat(500_000));
    expect(counts()).toHaveLength(2);
    logger.info('y'.repeat(300_000));
    expect(counts()).toEqual([100, 51, 2]);
  });

  it('sends the request settings from a browser only', async () => {
    const { client, sent } = startClient({ platform: 'browser' });
    logger.info('x');
    metrics.count('y');
    await client.flush();
    expect(sent.map((envelope) => envelope.items[0]?.payload['ingest_settings'])).toEqual([
      { infer_ip: 'never', infer_user_agent: 'auto' },
      { infer_ip: 'never', infer_user_agent: 'auto' },
    ]);
  });

  it('ignores the per-minute cap of error events', async () => {
    const { client, entries } = startClient({ maxEventsPerMinute: 1, tracesSampleRate: 1 });
    for (let index = 0; index < 20; index += 1) {
      logger.info('x');
      metrics.count('y');
      startSpan({ name: 'z' }, () => undefined);
    }
    await client.flush();
    expect(['span', 'log', 'trace_metric'].map((type) => entries(type as 'log').length)).toEqual([
      20, 20, 20,
    ]);
  });
});

describe('metrics', () => {
  it('sends counters, gauges and distributions as one trace_metric item', async () => {
    const { client, sent } = startClient({
      environment: 'staging',
      tracesSampleRate: 1,
      initialScope: { user: { id: 'u-1' } },
      telemetryAttributes: () => ({ 'server.address': 'web-1' }),
    });
    metrics.count('orders');
    metrics.gauge('queue.depth', 12, { attributes: { queue: 'mail', nothing: undefined } });
    startSpan({ name: 'job' }, () => {
      metrics.distribution('job.duration', 187.5, { unit: 'millisecond' });
    });
    await client.flush();
    const common = {
      'sentry.sdk.name': text(SDK.name),
      'sentry.sdk.version': text(SDK.version),
      'sentry.environment': text('staging'),
      'user.id': text('u-1'),
      'server.address': text('web-1'),
    };
    const trace = client.traceContext().trace_id;
    expect(sent.filter((envelope) => envelope.items[0]?.header['type'] === 'trace_metric')).toEqual(
      [
        {
          header: { sent_at: '2023-11-14T22:13:20.000Z', sdk: SDK },
          items: [
            {
              header: {
                type: 'trace_metric',
                item_count: 3,
                content_type: 'application/vnd.sentry.items.trace-metric+json',
                length: expect.any(Number) as unknown,
              },
              payload: {
                version: 2,
                items: [
                  {
                    timestamp: 1_700_000_000,
                    trace_id: trace,
                    name: 'orders',
                    type: 'counter',
                    value: 1,
                    attributes: { ...common, 'sentry.timestamp.sequence': integer(0) },
                  },
                  {
                    timestamp: 1_700_000_000,
                    trace_id: trace,
                    name: 'queue.depth',
                    type: 'gauge',
                    value: 12,
                    attributes: {
                      ...common,
                      queue: text('mail'),
                      'sentry.timestamp.sequence': integer(1),
                    },
                  },
                  {
                    timestamp: 1_700_000_000,
                    trace_id: HEX_32,
                    span_id: HEX_16,
                    name: 'job.duration',
                    type: 'distribution',
                    unit: 'millisecond',
                    value: 187.5,
                    attributes: { ...common, 'sentry.timestamp.sequence': integer(2) },
                  },
                ],
              },
            },
          ],
        },
      ],
    );
  });

  it('lets beforeSendMetric change or drop a metric, and leaves out a value that is no number', async () => {
    const { client, entries, discarded } = startClient({
      beforeSendMetric: (metric: Metric) =>
        metric.name === 'dropped' ? null : { ...metric, value: metric.value * 2 },
    });
    metrics.gauge('kept', 2);
    metrics.gauge('dropped', 2);
    metrics.gauge('nothing', Number.NaN);
    await client.flush();
    expect(entries('trace_metric')).toMatchObject([{ name: 'kept', value: 4 }]);
    expect(await discarded()).toMatchObject([
      { reason: 'before_send', category: 'trace_metric', quantity: 1 },
      { reason: 'before_send', category: 'trace_metric_byte' },
    ]);
  });

  it('sends 1000 at a time at most, 5 s after the first one', () => {
    const { sent, advance } = startClient();
    for (let index = 0; index < 1200; index += 1) metrics.count('x');
    advance(5000);
    expect(sent.map((envelope) => envelope.items[0]?.header['item_count'])).toEqual([1000, 200]);
  });
});

describe('without a client', () => {
  it('does nothing', () => {
    setCurrentClient(undefined);
    logger.info(logger.fmt`x ${1}`);
    metrics.count('x');
    expect(String(logger.fmt`x ${1}`)).toBe('x 1');
  });
});
