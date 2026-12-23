import { describe, expect, it } from 'vitest';
import {
  BAGGAGE_HEADER,
  MAX_BAGGAGE_LENGTH,
  TRACE_HEADER,
  baggageAddition,
  continuedPropagationContext,
  matchesPropagationTarget,
  parseBaggage,
  parseSentryTrace,
  parseTraceHeader,
  parseTraceparent,
} from './index.js';

const TRACE = '0123456789abcdef0123456789abcdef';
const SPAN = '0123456789abcdef';

describe('the sentry-trace header', () => {
  it('is named sentry-trace, beside baggage, and reads its span and decision when it has them', () => {
    expect([TRACE_HEADER, BAGGAGE_HEADER]).toEqual(['sentry-trace', 'baggage']);
    expect(parseSentryTrace(` ${TRACE}-${SPAN}-1\t`)).toEqual({
      traceId: TRACE,
      spanId: SPAN,
      sampled: true,
    });
    expect(parseSentryTrace(`${TRACE}-${SPAN}-0`)?.sampled).toBe(false);
    expect(parseSentryTrace(`${TRACE}-${SPAN}`)).toEqual({ traceId: TRACE, spanId: SPAN });
    expect(parseSentryTrace(TRACE)).toEqual({ traceId: TRACE });
    expect(parseTraceHeader(`${TRACE}-${SPAN}-1`)).toEqual({ trace_id: TRACE, span_id: SPAN });
  });

  it('refuses anything else', () => {
    for (const bad of [
      `${TRACE.toUpperCase()}-${SPAN}`,
      `${TRACE}-${SPAN}0`,
      `${'0'.repeat(32)}-${SPAN}`,
      'garbage',
      '',
      42,
      undefined,
    ]) {
      expect(parseSentryTrace(bad)).toBeUndefined();
      expect(parseTraceHeader(bad)).toBeUndefined();
    }
    expect(parseTraceHeader(TRACE)).toBeUndefined();
  });
});

describe('the traceparent header', () => {
  it('reads the trace, the span and the sampled flag', () => {
    expect(parseTraceparent(`00-${TRACE}-${SPAN}-01`)).toEqual({
      traceId: TRACE,
      spanId: SPAN,
      sampled: true,
    });
    expect(parseTraceparent(`00-${TRACE}-${SPAN}-02`)?.sampled).toBe(false);
    for (const bad of [`00-${TRACE}-${'0'.repeat(16)}-01`, `${TRACE}-${SPAN}-01`, undefined]) {
      expect(parseTraceparent(bad)).toBeUndefined();
    }
  });
});

describe('the baggage header', () => {
  it('reads the sentry- entries alone, decoded, whatever surrounds them', () => {
    expect(
      parseBaggage('vendor=a%20b;prop=1, sentry-release=shop%401 ,sentry-broken=%E0%A4%A,other'),
    ).toEqual({ release: 'shop@1' });
    expect(parseBaggage('vendor=1')).toBeUndefined();
    expect(parseBaggage(['a=1', 'sentry-sampled=true'])).toEqual({ sampled: 'true' });
  });

  it('adds nothing to a header that already carries a trace, and never passes the size limit', () => {
    expect(baggageAddition({ trace_id: TRACE }, 'sentry-trace_id=x')).toBeUndefined();
    expect(baggageAddition({ transaction: 'a,b=ñ' }, 'vendor=1')).toBe(
      'sentry-transaction=a%2Cb%3D%C3%B1',
    );
    const addition = baggageAddition({
      trace_id: TRACE,
      big: 'x'.repeat(MAX_BAGGAGE_LENGTH),
      z: '1',
    });
    expect(addition).toBe(`sentry-trace_id=${TRACE},sentry-z=1`);
    expect(baggageAddition({ z: '1' }, 'v'.repeat(MAX_BAGGAGE_LENGTH))).toBeUndefined();
  });
});

describe('the sample random of a continued trace', () => {
  const randomFor = (decision: string, baggage: string): number =>
    continuedPropagationContext(
      { sentryTrace: `${TRACE}-${SPAN}${decision}`, baggage: `sentry-trace_id=${TRACE}${baggage}` },
      { random: () => 0.5 },
    ).sampleRand;

  it('is the one received, else one that agrees with the decision and the rate of the caller', () => {
    expect(randomFor('-1', ',sentry-sample_rand=0.123,sentry-sample_rate=0.5')).toBe(0.123);
    expect(randomFor('-1', ',sentry-sample_rate=0.2')).toBeCloseTo(0.1);
    expect(randomFor('-0', ',sentry-sample_rate=0.2')).toBeCloseTo(0.6);
    expect(randomFor('', '')).toBe(0.5);
    expect(randomFor('-1', ',sentry-sample_rand=2')).toBe(0.5);
  });

  it('ignores the baggage of another trace', () => {
    const context = continuedPropagationContext({
      sentryTrace: `${TRACE}-${SPAN}-1`,
      baggage: `sentry-trace_id=${'a'.repeat(32)},sentry-release=other`,
    });
    expect(context).toMatchObject({ traceId: TRACE, parentSpanId: SPAN, sampled: true });
    expect(context).not.toHaveProperty('dsc');
  });
});

describe('matchesPropagationTarget', () => {
  it('matches any part of the URL whatever the case, a sticky or global expression included each time', () => {
    const targets = ['API.shop.test', /\/graphql$/gy];
    for (let round = 0; round < 2; round += 1) {
      expect(matchesPropagationTarget('https://api.SHOP.test/orders', targets)).toBe(true);
      expect(matchesPropagationTarget('https://other.test/GraphQL', targets)).toBe(true);
      expect(matchesPropagationTarget('https://cdn.test/app.js', targets)).toBe(false);
    }
  });
});
