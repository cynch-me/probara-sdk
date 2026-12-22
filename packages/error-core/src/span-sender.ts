/** The finished spans of a client, waiting by trace to be sent. */
import { attributesSize } from './attributes.js';
import { createBuffer, type Buffer } from './buffer.js';
import type { Client } from './client.js';
import { STATUS_ERROR, type RecordingSpan, type SpanJson } from './span.js';
import {
  commonAttributes,
  containerItem,
  overlaid,
  wireAttributes,
  writtenItem,
} from './telemetry.js';
import type { TelemetryHost } from './telemetry-host.js';

const MAX_SPANS = 1000;
const MAX_SPAN_BYTES = 5_000_000;
const MAX_QUEUED_SPANS = 10_000;
const MAX_QUEUED_BYTES = 20_000_000;
/** How long the spans of a trace wait for the last ones once its first span ended. */
const SEGMENT_DELAY_MS = 500;

export type SpanListener = (span: RecordingSpan) => void;

interface FinishedSpan {
  json: SpanJson;
  size: number;
  span: RecordingSpan;
}

export interface SpanSender {
  started(span: RecordingSpan): void;
  ended(span: RecordingSpan): void;
  /** Takes back a finished span that was not sent yet. */
  discard(span: RecordingSpan): void;
  /** Calls `listener` with each span that starts or ends, until the function returned is called. */
  on(event: 'start' | 'end', listener: SpanListener): () => void;
}

function serialized(host: TelemetryHost, span: RecordingSpan): SpanJson {
  const { traceId, spanId } = span.spanContext();
  const isSegment = span.segment === span;
  const { code, message } = span.status;
  const integrations = host.integrations();
  const ofSegment = isSegment
    ? {
        ...host.options.segmentAttributes?.(),
        ...(integrations.length === 0 ? {} : { 'sentry.sdk.integrations': integrations }),
        'sentry.segment.name.source': 'custom',
      }
    : {};
  const attributes = overlaid(
    {
      ...commonAttributes(host, span.scope),
      ...ofSegment,
      'sentry.trace_lifecycle': 'stream',
      'sentry.segment.id': span.segment.spanContext().spanId,
      'sentry.status.message': code === STATUS_ERROR ? message : undefined,
    },
    span.attributes,
  );
  return {
    name: host.clean(span.name),
    trace_id: traceId,
    span_id: spanId,
    ...(span.parentSpanId === undefined ? {} : { parent_span_id: span.parentSpanId }),
    start_timestamp: span.start,
    end_timestamp: span.ended ?? span.start,
    is_segment: isSegment,
    status: code === STATUS_ERROR && message !== 'cancelled' ? 'error' : 'ok',
    attributes: wireAttributes(host, attributes, false),
    ...(span.links.length === 0
      ? {}
      : {
          links: span.links.map(({ context, attributes: own }) => ({
            trace_id: context.traceId,
            span_id: context.spanId,
            sampled: ((context.traceFlags ?? 0) & 1) === 1,
            ...(own === undefined ? {} : { attributes: wireAttributes(host, own, false) }),
          })),
        }),
  };
}

/** The span as `beforeSendSpan` leaves it; `undefined` when that throws, as it may hide data. */
function finalized(host: TelemetryHost, { json, span }: FinishedSpan): SpanJson | undefined {
  const named: SpanJson = {
    ...json,
    attributes: {
      'sentry.segment.name': { value: host.clean(span.segment.name), type: 'string' },
      ...json.attributes,
    },
  };
  const { beforeSendSpan } = host.options;
  if (beforeSendSpan === undefined) return named;
  try {
    const changed = beforeSendSpan({ ...named, attributes: { ...named.attributes } }) as
      SpanJson | null | undefined;
    if (changed !== null && changed !== undefined) return changed;
    host.options.log?.('beforeSendSpan returned no span; it is sent unchanged');
  } catch {
    host.options.log?.('beforeSendSpan threw; the span is left out');
    return undefined;
  }
  return named;
}

function createSpanSender(host: TelemetryHost): SpanSender {
  const traces = new Map<string, Buffer<FinishedSpan>>();
  const listeners = { start: new Set<SpanListener>(), end: new Set<SpanListener>() };
  let queued = 0;
  let queuedBytes = 0;

  function notify(event: 'start' | 'end', span: RecordingSpan): void {
    for (const listener of [...listeners[event]]) {
      try {
        listener(span);
      } catch {
        host.options.log?.(`A listener of the ${event} of spans threw`);
      }
    }
  }

  function bufferOf(traceId: string): Buffer<FinishedSpan> {
    const known = traces.get(traceId);
    if (known !== undefined) return known;
    const buffer = createBuffer<FinishedSpan>({
      maxItems: MAX_SPANS,
      maxBytes: MAX_SPAN_BYTES,
      maxQueued: MAX_QUEUED_SPANS,
      schedule: host.schedule,
      isBusy: () => host.isBusy(),
      whenFree: (callback) => {
        host.whenFree(callback);
      },
      send(items) {
        queued -= items.length;
        queuedBytes -= items.reduce((sum, { size }) => sum + size, 0);
        if (buffer.size === 0) traces.delete(traceId);
        const [first] = items;
        if (first === undefined) return;
        const spans = items.flatMap(({ value }) => writtenItem(finalized(host, value)) ?? []);
        if (spans.length < items.length) {
          host.record('callback_error', 'span', items.length - spans.length);
        }
        if (spans.length === 0) return;
        const item = containerItem(host, 'span', spans, { span: spans.length });
        host.send([item], first.value.span.trace.freeze());
      },
      overflow: () => undefined,
    });
    traces.set(traceId, buffer);
    return buffer;
  }

  function queue(span: RecordingSpan): void {
    if (queued >= MAX_QUEUED_SPANS || queuedBytes >= MAX_QUEUED_BYTES) {
      host.record('buffer_overflow', 'span', 1);
      return;
    }
    const json = serialized(host, span);
    const size = json.name.length + attributesSize(json.attributes);
    const buffer = bufferOf(json.trace_id);
    queued += 1;
    queuedBytes += size;
    buffer.add({ value: { json, size, span }, size });
    if (span.segment === span) buffer.drainWithin(SEGMENT_DELAY_MS);
  }

  host.addDrain(() => {
    for (const buffer of [...traces.values()]) buffer.drain();
  });

  return {
    started(span) {
      notify('start', span);
    },
    ended(span) {
      try {
        queue(span);
      } catch {
        host.record('internal_sdk_error', 'span', 1);
      }
      notify('end', span);
      if (span.segment === span) {
        host.segmentEnded({ traceId: span.spanContext().traceId, name: host.clean(span.name) });
      }
    },
    discard(span) {
      const buffer = traces.get(span.spanContext().traceId);
      if (buffer === undefined) return;
      const before = buffer.size;
      buffer.remove((value) => {
        if (value.span !== span) return false;
        queuedBytes -= value.size;
        return true;
      });
      queued -= before - buffer.size;
    },
    on(event, listener) {
      listeners[event].add(listener);
      return () => {
        listeners[event].delete(listener);
      };
    },
  };
}

const senders = /* @__PURE__ */ new WeakMap<Client, SpanSender>();

export function spanSenderOf(client: Client): SpanSender {
  let sender = senders.get(client);
  if (sender === undefined) {
    sender = createSpanSender(client.telemetry);
    senders.set(client, sender);
  }
  return sender;
}
