/** The buffers of logs and metrics, each item counted by itself and by its size. */
import { createBuffer, type Buffer, type BufferLimits } from './buffer.js';
import type { Client } from './client.js';
import { containerItem } from './telemetry.js';
import type { TelemetryHost } from './telemetry-host.js';
import type { DiscardReason, Quantities } from './transport.js';

export type Signal = 'log' | 'trace_metric';

function quantitiesOf(signal: Signal, items: number, bytes: number): Quantities {
  return signal === 'log'
    ? { log_item: items, log_byte: bytes }
    : { trace_metric: items, trace_metric_byte: bytes };
}

export function recordDropped(
  host: TelemetryHost,
  signal: Signal,
  reason: DiscardReason,
  size: number,
): void {
  const [item, byte] =
    signal === 'log'
      ? (['log_item', 'log_byte'] as const)
      : (['trace_metric', 'trace_metric_byte'] as const);
  host.record(reason, item, 1);
  host.record(reason, byte, size);
}

export function createSignalBuffer(
  client: Client,
  signal: Signal,
  limits: BufferLimits,
): Buffer<unknown> {
  const host = client.telemetry;
  const buffer = createBuffer<unknown>({
    ...limits,
    schedule: host.schedule,
    isBusy: () => host.isBusy(),
    whenFree: (callback) => {
      host.whenFree(callback);
    },
    send(items) {
      const bytes = items.reduce((sum, item) => sum + item.size, 0);
      const values = items.map((item) => item.value);
      host.send([containerItem(host, signal, values, quantitiesOf(signal, values.length, bytes))]);
    },
    overflow(item) {
      recordDropped(host, signal, 'buffer_overflow', item.size);
    },
  });
  host.addDrain(() => {
    buffer.drain();
  });
  return buffer;
}
