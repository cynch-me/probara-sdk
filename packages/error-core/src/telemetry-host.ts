import type { ClientOptions } from './client.js';
import type { DataCollection } from './data-collection.js';
import type { EnvelopeItem } from './envelope.js';
import type { DynamicSamplingContext } from './propagation.js';
import type { ReplayLink } from './replay.js';
import type { Scope } from './scope.js';
import type { Scopes } from './scopes.js';
import type { DataCategory, DiscardReason, Schedule } from './transport.js';

/** What tracing, logs and metrics use of a client, which itself knows nothing of them. */
export interface TelemetryHost {
  readonly options: ClientOptions;
  readonly dataCollection: DataCollection;
  readonly scopes: Scopes;
  /** The organization the traces belong to, when known. */
  readonly orgId: string | undefined;
  readonly schedule: Schedule;
  readonly random: () => number;
  /** Seconds since the epoch, as precise as the platform allows. */
  timestamp(): number;
  /** `text` without secrets nor broken characters. */
  clean: (text: string) => string;
  integrations(): string[];
  replay(): ReplayLink | undefined;
  segmentEnded(segment: { traceId: string; name: string }): void;
  /** What any service of the trace `traceId` can know from here. */
  traceInfo(traceId: string): DynamicSamplingContext;
  /** The trace header of what `scope` sends. */
  dynamicSamplingContext: (scope: Scope) => DynamicSamplingContext;
  send(items: readonly EnvelopeItem[], trace?: DynamicSamplingContext): void;
  /** Makes `flush` wait for `work`, which goes on whatever becomes of it. */
  track(work: Promise<unknown>): void;
  record(reason: DiscardReason, category: DataCategory, quantity: number): void;
  isBusy(): boolean;
  /** Calls back once, when an envelope left. */
  whenFree(callback: () => void): void;
  /** Runs `drain` on each flush, to send what is still held. */
  addDrain(drain: () => void): void;
}
