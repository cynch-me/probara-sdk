/** The trace before the one that starts, which its first span links to. */
import {
  RecordingSpan,
  newPropagationContext,
  sampleRateOf,
  type Attributes,
  type Client,
  type PropagationContext,
  type Span,
  type SpanLink,
} from '@probara/error-core';
import { attempt } from './timing.js';

export type LinkPreviousTrace = 'in-memory' | 'session-storage' | 'off';

const STORAGE_KEY = 'probara.previous_trace';
const MAX_AGE_SECONDS = 3600;

interface Known {
  traceId: string;
  spanId: string;
  sampled: boolean;
  sampleRand: number;
  sampleRate?: number;
  /** Seconds since the epoch. */
  startedAt: number;
}

export interface PreviousTrace {
  /** A new trace, with the decision of the last one when they are to agree. */
  next(): PropagationContext;
  /** What says, on the first span of `traceId`, which trace came before it. */
  linkFrom(traceId: string): { attributes: Attributes; links: SpanLink[] };
  remember(span: Span): void;
}

const HEX = /^[0-9a-f]+$/;

function stored(): Known | undefined {
  const value = attempt(
    () => JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Known> | null,
  );
  const { traceId, spanId, sampled, sampleRand, sampleRate, startedAt } = value ?? {};
  if (
    typeof traceId !== 'string' ||
    typeof spanId !== 'string' ||
    !HEX.test(traceId + spanId) ||
    typeof sampled !== 'boolean' ||
    typeof sampleRand !== 'number' ||
    typeof startedAt !== 'number'
  ) {
    return undefined;
  }
  return {
    traceId,
    spanId,
    sampled,
    sampleRand,
    startedAt,
    ...(typeof sampleRate === 'number' ? { sampleRate } : {}),
  };
}

export function previousTrace(
  client: Client,
  mode: LinkPreviousTrace,
  consistent: boolean,
): PreviousTrace {
  const { telemetry } = client;
  let known = mode === 'session-storage' ? stored() : undefined;
  const recent = (): Known | undefined =>
    known !== undefined && telemetry.timestamp() - known.startedAt <= MAX_AGE_SECONDS
      ? known
      : undefined;
  return {
    next() {
      const fresh = newPropagationContext(telemetry.random);
      const last = consistent ? recent() : undefined;
      if (last === undefined) return fresh;
      const { sampled, sampleRand, sampleRate } = last;
      return {
        ...fresh,
        sampled,
        sampleRand,
        dsc: {
          ...telemetry.traceInfo(fresh.traceId),
          sampled: String(sampled),
          sample_rand: String(sampleRand),
          ...(sampleRate === undefined ? {} : { sample_rate: String(sampleRate) }),
        },
      };
    },
    linkFrom(traceId) {
      const last = mode === 'off' ? undefined : recent();
      if (last === undefined || last.traceId === traceId) return { attributes: {}, links: [] };
      const { spanId, sampled, sampleRate } = last;
      return {
        attributes: {
          'sentry.previous_trace': `${last.traceId}-${spanId}-${sampled ? '1' : '0'}`,
          'sentry.previous_trace_sample_rate': consistent ? sampleRate : undefined,
        },
        links: [
          {
            context: { traceId: last.traceId, spanId, traceFlags: sampled ? 1 : 0 },
            attributes: { 'sentry.link.type': 'previous_trace' },
          },
        ],
      };
    },
    remember(span) {
      const { traceId, spanId } = span.spanContext();
      const { sampleRand, dsc } = telemetry.scopes.propagationOf(client.isolationScope);
      const sampled = span instanceof RecordingSpan;
      const sampleRate = sampled ? span.trace.sampleRate : sampleRateOf(dsc);
      known = {
        traceId,
        spanId,
        sampled,
        sampleRand,
        startedAt: telemetry.timestamp(),
        ...(sampleRate === undefined ? {} : { sampleRate }),
      };
      if (mode !== 'session-storage') return;
      const text = JSON.stringify(known);
      attempt(() => {
        sessionStorage.setItem(STORAGE_KEY, text);
      });
    },
  };
}
