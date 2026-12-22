/** OpenTelemetry beside this SDK, with its real API, its real SDK and an old copy of the API. */
import './register.js';
import Anthropic from '@anthropic-ai/sdk';
import {
  context,
  createContextKey,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
} from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterEach, describe, expect, it } from 'vitest';
import { models } from '../test/ai.js';
import { sdkFixture } from '../test/fixture.js';
import { attribute, eventsSent, logsSent, segmentsSent, spansOf, tree } from '../test/spans.js';
import * as Probara from './index.js';

const sdk = sdkFixture();
const TRACE = '0123456789abcdef0123456789abcdef';
const CALLER = 'fedcba9876543210';

afterEach(() => {
  trace.disable();
  context.disable();
  propagation.disable();
});

describe('enableOpenTelemetrySetup', () => {
  const tracer = () => trace.getTracer('queue-lib', '2.1.0');

  it('records what a library starts through the API, among the spans of the app', async () => {
    sdk.init({ enableOpenTelemetrySetup: true });
    await Probara.startSpan({ name: 'job', op: 'queue' }, () =>
      tracer().startActiveSpan('fetch batch', { kind: SpanKind.CLIENT }, async (span) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        Probara.startSpan({ name: 'parse', op: 'function' }, () => undefined);
        tracer()
          .startSpan('ack', { attributes: { size: 3 } })
          .end();
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'late' });
        span.end();
      }),
    );
    const spans = await segmentsSent(sdk.ingest);
    expect(spans.map((span) => span.name).sort()).toEqual(['ack', 'fetch batch', 'job', 'parse']);
    const batch = spans.find((span) => span.name === 'fetch batch');
    const job = spans.find((span) => span.name === 'job');
    expect(batch).toMatchObject({ parent_span_id: job?.span_id, status: 'error' });
    expect(attribute(batch, 'sentry.kind')).toBe('client');
    expect(attribute(batch, 'instrumentation.name')).toBe('queue-lib');
    expect(attribute(batch, 'instrumentation.version')).toBe('2.1.0');
    for (const name of ['parse', 'ack']) {
      expect(spans.find((span) => span.name === name)?.parent_span_id).toBe(batch?.span_id);
    }
    expect(
      attribute(
        spans.find((span) => span.name === 'ack'),
        'size',
      ),
    ).toBe(3);
  });

  it('takes the parent, the root and the time the library names', async () => {
    sdk.init({ enableOpenTelemetrySetup: true });
    const outer = tracer().startSpan('outer', { startTime: [1_700_000_000, 500_000_000] });
    const inOuter = trace.setSpan(context.active(), outer);
    tracer().startSpan('inside', {}, inOuter).end();
    tracer().startActiveSpan('alone', { root: true }, inOuter, (span: Span) => {
      span.end();
    });
    context.with(suppressTracing(inOuter), () => {
      tracer().startSpan('unseen').end();
    });
    expect(tracer().startSpan('unseen too', {}, suppressTracing(inOuter)).isRecording()).toBe(
      false,
    );
    outer.end([1_700_000_001, 0]);
    const spans = await segmentsSent(sdk.ingest, 2);
    const named = (name: string) => spans.find((span) => span.name === name);
    expect(spans.map((span) => span.name).sort()).toEqual(['alone', 'inside', 'outer']);
    expect(named('outer')).toMatchObject({
      start_timestamp: 1_700_000_000.5,
      end_timestamp: 1_700_000_001,
    });
    expect(named('inside')?.parent_span_id).toBe(named('outer')?.span_id);
    expect(named('alone')?.parent_span_id).toBeUndefined();
    expect(named('alone')?.trace_id).not.toBe(named('outer')?.trace_id);
  });

  it('carries the trace in and out of what the library sends', async () => {
    sdk.init({ enableOpenTelemetrySetup: true, propagateTraceparent: true });
    const message = {
      'sentry-trace': `${TRACE}-${CALLER}-1`,
      baggage: `sentry-trace_id=${TRACE},sentry-sample_rand=0.25`,
    };
    const incoming = propagation.extract(context.active(), message);
    const sent: Record<string, string> = {};
    const bound = context.bind(incoming, () => {
      tracer().startActiveSpan('consume', { kind: SpanKind.CONSUMER }, (span) => {
        propagation.inject(context.active(), sent);
        span.end();
      });
    });
    bound();
    const [consumed] = await segmentsSent(sdk.ingest);
    expect(consumed).toMatchObject({ trace_id: TRACE, parent_span_id: CALLER, is_segment: true });
    expect(sent['sentry-trace']).toBe(`${TRACE}-${String(consumed?.span_id)}-1`);
    expect(sent['baggage']).toContain(`sentry-trace_id=${TRACE}`);
    expect(sent['traceparent']).toBe(`00-${TRACE}-${String(consumed?.span_id)}-01`);

    const standard = propagation.extract(context.active(), {
      traceparent: `00-${TRACE}-${CALLER}-01`,
    });
    expect(trace.getSpanContext(standard)).toMatchObject({ traceId: TRACE, spanId: CALLER });
    expect(propagation.extract(incoming, { 'sentry-trace': 'nonsense' })).toBe(incoming);
  });

  it('leaves the OpenTelemetry of the app in place, and its own when closed', async () => {
    const provider = new NodeTracerProvider();
    provider.register();
    sdk.init({ enableOpenTelemetrySetup: true });
    tracer().startSpan('of the app').end();
    await Probara.flush();
    expect(spansOf(sdk.ingest)).toEqual([]);
    await Probara.close();
    expect(tracer().startSpan('still of the app').isRecording()).toBe(true);
    trace.disable();
    context.disable();
    propagation.disable();

    sdk.init({ enableOpenTelemetrySetup: true });
    expect(tracer().startSpan('of the SDK').isRecording()).toBe(true);
    await Probara.close();
    expect(tracer().startSpan('of nobody').isRecording()).toBe(false);
  });

  it('is off unless asked for', async () => {
    sdk.init();
    Probara.startSpan({ name: 'job' }, () => {
      tracer().startSpan('of nobody').end();
    });
    expect(tree(await segmentsSent(sdk.ingest))).toEqual([expect.stringContaining('job')]);
  });

  it('makes a context active until it is disposed of', async () => {
    sdk.init({ enableOpenTelemetrySetup: true });
    const KEY = createContextKey('tenant');
    await Probara.startSpan({ name: 'job', op: 'queue' }, async () => {
      const job = trace.getActiveSpan();
      const attached = tracer().startSpan('attached');
      const token = context.attach(trace.setSpan(context.active(), attached).setValue(KEY, 'acme'));
      await new Promise((resolve) => setTimeout(resolve, 2));
      expect(context.active().getValue(KEY)).toBe('acme');
      Probara.startSpan({ name: 'parse', op: 'function' }, () => undefined);
      token.dispose();
      expect(trace.getActiveSpan()).toBe(job);
      expect(context.active().getValue(KEY)).toBeUndefined();
      const again = context.attach(context.active().setValue(KEY, 'later'));
      token.dispose();
      expect(context.active().getValue(KEY)).toBe('later');
      again.dispose();
      Probara.startSpan({ name: 'after', op: 'function' }, () => undefined);
      const unseen = context.attach(suppressTracing(context.active()));
      Probara.startSpan({ name: 'unseen', op: 'function' }, () => undefined);
      unseen.dispose();
      attached.end();
    });
    const spans = await segmentsSent(sdk.ingest);
    const named = (name: string) => spans.find((span) => span.name === name);
    expect(spans.map((span) => span.name).sort()).toEqual(['after', 'attached', 'job', 'parse']);
    expect(named('parse')?.parent_span_id).toBe(named('attached')?.span_id);
    expect(named('after')?.parent_span_id).toBe(named('job')?.span_id);
  });
});

describe('a library that records its own calls', () => {
  it('counts a call to Anthropic once, with its request under it', async () => {
    sdk.init({ enableOpenTelemetrySetup: true });
    const server = await models(sdk);
    const client = new Anthropic({ baseURL: server.origin, apiKey: 'test', maxRetries: 0 });
    await Probara.startSpan({ name: 'request', op: 'test' }, () =>
      client.messages.create({
        model: 'claude-test',
        max_tokens: 50,
        messages: [{ role: 'user', content: 'hello' }],
      }),
    );
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  gen_ai.chat chat claude-test',
      '    http.client POST 127.0.0.1',
    ]);
  });
});

describe('openTelemetryIntegration', () => {
  it('links errors and logs to the active span of the app, and to its own spans first', async () => {
    new NodeTracerProvider().register();
    sdk.init({ integrations: [Probara.openTelemetryIntegration()] });
    const theirs = trace.getTracer('app').startActiveSpan('checkout', (span) => {
      Probara.captureException(new Error('no stock'));
      Probara.logger.info('checking');
      Probara.startSpan({ name: 'ours' }, () => {
        Probara.captureException(new Error('inside ours'));
      });
      span.end();
      return span.spanContext();
    });
    Probara.captureException(new Error('outside'));
    const events = await eventsSent(sdk.ingest, 3);
    const traceOf = (value: string) =>
      events.find((event) => event.exception?.values[0]?.value === value)?.contexts?.['trace'];
    expect(traceOf('no stock')).toEqual({ trace_id: theirs.traceId, span_id: theirs.spanId });
    const [ours] = await segmentsSent(sdk.ingest);
    expect(traceOf('inside ours')).toMatchObject({ span_id: ours?.span_id });
    expect(traceOf('outside')).not.toMatchObject({ trace_id: theirs.traceId });
    const [log] = await logsSent(sdk.ingest, 1);
    expect(log?.trace_id).toBe(theirs.traceId);
  });
});

describe('getOtlpTracesEndpoint', () => {
  it('names where an exporter sends the spans of the project, and with what', () => {
    expect(Probara.getOtlpTracesEndpoint('https://pek_1@api.example.com/1')).toEqual({
      url: 'https://api.example.com/api/1/integration/otlp/v1/traces',
      headers: { 'x-sentry-auth': 'sentry sentry_key=pek_1' },
    });
    expect(Probara.getOtlpTracesEndpoint('nonsense')).toBeUndefined();
  });
});
