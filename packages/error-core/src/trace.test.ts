import { describe, expect, it } from 'vitest';
import { TRACE_HEADER, parseTraceHeader, traceFromHeader } from './index.js';

const TRACE = '0123456789abcdef0123456789abcdef';
const SPAN = '0123456789abcdef';

describe('the probara-trace header', () => {
  it('is named probara-trace and reads <trace_id>-<span_id> in lowercase hex', () => {
    expect(TRACE_HEADER).toBe('probara-trace');
    expect(parseTraceHeader(`${TRACE}-${SPAN}`)).toEqual({ trace_id: TRACE, span_id: SPAN });
    for (const bad of [
      TRACE,
      `${TRACE.toUpperCase()}-${SPAN}`,
      `${TRACE}-${SPAN}0`,
      42,
      undefined,
    ]) {
      expect(parseTraceHeader(bad)).toBeUndefined();
    }
  });

  it('continues a valid incoming trace with a new span, or starts a new one', () => {
    const continued = traceFromHeader(`${TRACE}-${SPAN}`);
    expect(continued).toEqual({
      trace_id: TRACE,
      parent_span_id: SPAN,
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
    expect(continued.span_id).not.toBe(SPAN);
    const fresh = traceFromHeader('garbage');
    expect(fresh).toEqual({
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown,
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
    expect(traceFromHeader(undefined).trace_id).not.toBe(fresh.trace_id);
  });
});
