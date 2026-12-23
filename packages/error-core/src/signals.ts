/** The buffers of logs and metrics, each item counted by itself and by its size. */
import { createBuffer, type Buffer, type BufferLimits } from './buffer.js';
import type { Client } from './client.js';
import { containerItem, writtenItem } from './telemetry.js';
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
      const written: string[] = [];
      let bytes = 0;
      for (const { value, size } of items) {
        const text = writtenItem(value);
        if (text === undefined) {
          recordDropped(host, signal, 'callback_error', size);
          continue;
        }
        written.push(text);
        bytes += size;
      }
      if (written.length === 0) return;
      host.send([
        containerItem(host, signal, written, quantitiesOf(signal, written.length, bytes)),
      ]);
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
