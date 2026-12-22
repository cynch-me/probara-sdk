import { attributesSize, type Attributes } from './attributes.js';
import type { Buffer } from './buffer.js';
import type { Client } from './client.js';
import { getCurrentClient } from './current.js';
import type { Scope } from './scope.js';
import { createSignalBuffer, recordDropped } from './signals.js';
import { commonAttributes, nextSequence, overlaid, wireAttributes } from './telemetry.js';

export type MetricType = 'counter' | 'gauge' | 'distribution';

/** A metric as `beforeSendMetric` sees it. */
export interface Metric {
  name: string;
  type: MetricType;
  value: number;
  /** Such as `millisecond` or `byte`. */
  unit?: string;
  attributes: Attributes;
}

export interface MetricOptions {
  unit?: string;
  attributes?: Attributes;
  /** The scope whose user, attributes and trace the metric gets; the current one unless given. */
  scope?: Scope;
}

const LIMITS = { maxItems: 1000, maxBytes: 800_000, maxQueued: 10_000 };

const buffers = /* @__PURE__ */ new WeakMap<Client, Buffer<unknown>>();

function bufferOf(client: Client): Buffer<unknown> {
  let buffer = buffers.get(client);
  if (buffer === undefined) {
    buffer = createSignalBuffer(client, 'trace_metric', LIMITS);
    buffers.set(client, buffer);
  }
  return buffer;
}

function capture(
  client: Client,
  type: MetricType,
  name: string,
  value: number,
  given: MetricOptions,
): void {
  const host = client.telemetry;
  const { options, scopes } = host;
  const scope = given.scope ?? client.scope;
  const timestamp = host.timestamp();
  const { trace_id: traceId, span_id: spanId } = scopes.traceContext(scope);
  const inSpan = scopes.activeSpan(scope)?.spanContext().traceFlags === 1;
  let metric: Metric = {
    name,
    type,
    value,
    ...(given.unit === undefined ? {} : { unit: given.unit }),
    attributes: overlaid(
      {
        ...commonAttributes(host, scope),
        ...options.telemetryAttributes?.(),
        'sentry.timestamp.sequence': nextSequence(client, timestamp),
      },
      given.attributes ?? {},
    ),
  };
  const sizeOf = (sized: Metric): number =>
    sized.name.length + VALUE_BYTES + attributesSize(wireAttributes(host, sized.attributes, false));
  if (options.beforeSendMetric !== undefined) {
    let changed: Metric | null;
    try {
      changed = options.beforeSendMetric(metric);
    } catch {
      recordDropped(host, 'trace_metric', 'callback_error', sizeOf(metric));
      return;
    }
    if (changed === null) {
      recordDropped(host, 'trace_metric', 'before_send', sizeOf(metric));
      return;
    }
    metric = changed;
  }
  if (!Number.isFinite(metric.value)) {
    options.log?.(`Left out the metric ${metric.name}: its value is no number`);
    return;
  }
  bufferOf(client).add({
    value: {
      timestamp,
      trace_id: traceId,
      ...(inSpan ? { span_id: spanId } : {}),
      name: host.clean(metric.name),
      type: metric.type,
      ...(metric.unit === undefined ? {} : { unit: metric.unit }),
      value: metric.value,
      attributes: wireAttributes(host, metric.attributes, false),
    },
    size: sizeOf(metric),
  });
}

const VALUE_BYTES = 8;

function captureMetric(
  type: MetricType,
  name: string,
  value: number,
  options: MetricOptions = {},
): void {
  const client = getCurrentClient();
  if (client === undefined) return;
  try {
    capture(client, type, name, value, options);
  } catch {
    recordDropped(client.telemetry, 'trace_metric', 'internal_sdk_error', 1);
  }
}

export const metrics = /* @__PURE__ */ Object.freeze({
  /** Adds `value`, 1 unless given, to a total. */
  count(name: string, value = 1, options?: MetricOptions): void {
    captureMetric('counter', name, value, options);
  },
  /** Records a value that goes up and down, such as the length of a queue. */
  gauge(name: string, value: number, options?: MetricOptions): void {
    captureMetric('gauge', name, value, options);
  },
  /** Records one of many values whose spread matters, such as a duration. */
  distribution(name: string, value: number, options?: MetricOptions): void {
    captureMetric('distribution', name, value, options);
  },
});
