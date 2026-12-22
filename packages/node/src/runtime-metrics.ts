/** Sends how the process does as metrics: its CPU, memory, event loop and uptime. */
import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks';
import { metrics, type Client, type Integration } from '@probara/error-core';
import { attempt, instrumentation } from './instrumentation/lifecycle.js';
import { currentClient } from './sdk.js';

export interface NodeRuntimeMetricsOptions {
  /** How often they are sent: every 30,000 ms unless given, 1000 at least. */
  collectionIntervalMs?: number;
  /** Turns each on or off. */
  collect?: {
    /** The share of one CPU used: on unless false. */
    cpuUtilization?: boolean;
    /** The seconds of CPU used, by the app and by the system. Off unless true. */
    cpuTime?: boolean;
    /** The memory of the whole process: on unless false. */
    memRss?: boolean;
    memHeapUsed?: boolean;
    memHeapTotal?: boolean;
    /** The memory outside the heap, and that of array buffers. Off unless true. */
    memExternal?: boolean;
    /** How late the event loop runs, half of the times and 99 of 100: on unless false. */
    eventLoopDelayP50?: boolean;
    eventLoopDelayP99?: boolean;
    /** Off unless true, as those that follow. */
    eventLoopDelayP90?: boolean;
    eventLoopDelayMin?: boolean;
    eventLoopDelayMax?: boolean;
    eventLoopDelayMean?: boolean;
    /** The share of the time the event loop was busy: on unless false. */
    eventLoopUtilization?: boolean;
    /** The seconds since the last time they were sent: on unless false. */
    uptime?: boolean;
  };
}

const DEFAULT_INTERVAL_MS = 30_000;
const MIN_INTERVAL_MS = 1000;
/** How often the delay of the event loop is read; each reading includes this wait. */
const DELAY_RESOLUTION_MS = 10;

const DEFAULTS: Required<NonNullable<NodeRuntimeMetricsOptions['collect']>> = {
  cpuUtilization: true,
  cpuTime: false,
  memRss: true,
  memHeapUsed: true,
  memHeapTotal: true,
  memExternal: false,
  eventLoopDelayP50: true,
  eventLoopDelayP99: true,
  eventLoopDelayP90: false,
  eventLoopDelayMin: false,
  eventLoopDelayMax: false,
  eventLoopDelayMean: false,
  eventLoopUtilization: true,
  uptime: true,
};

const attributes = { 'sentry.origin': 'auto.node.runtime_metrics' };

function gauge(name: string, value: number, unit?: 'byte' | 'second'): void {
  metrics.gauge(`node.runtime.${name}`, value, {
    attributes,
    ...(unit === undefined ? {} : { unit }),
  });
}

function intervalOf(asked = DEFAULT_INTERVAL_MS): number {
  if (asked >= MIN_INTERVAL_MS && Number.isFinite(asked)) return asked;
  const used = Number.isFinite(asked) ? MIN_INTERVAL_MS : DEFAULT_INTERVAL_MS;
  console.warn(
    `[probara] collectionIntervalMs of nodeRuntimeMetricsIntegration cannot be ${asked}: it is ${used}.`,
  );
  return used;
}

function sendDelays(histogram: IntervalHistogram, collect: typeof DEFAULTS): void {
  if (histogram.count === 0) return;
  const { min, max, mean } = histogram;
  const delays: [name: string, wanted: boolean, nanoseconds: number][] = [
    ['min', collect.eventLoopDelayMin, min],
    ['max', collect.eventLoopDelayMax, max],
    ['mean', collect.eventLoopDelayMean, mean],
    ['p50', collect.eventLoopDelayP50, histogram.percentile(50)],
    ['p90', collect.eventLoopDelayP90, histogram.percentile(90)],
    ['p99', collect.eventLoopDelayP99, histogram.percentile(99)],
  ];
  for (const [name, wanted, nanoseconds] of delays) {
    const seconds = Math.max(0, nanoseconds / 1e6 - DELAY_RESOLUTION_MS) / 1000;
    if (wanted) gauge(`event_loop.delay.${name}`, seconds, 'second');
  }
  histogram.reset();
}

function collectMetrics(client: Client, every: number, collect: typeof DEFAULTS): () => void {
  const followsDelay = Object.entries(collect).some(
    ([name, wanted]) => wanted && name.startsWith('eventLoopDelay'),
  );
  // Other runtimes that run Node's modules have no such histogram.
  const histogram = followsDelay
    ? attempt(() => monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS }))
    : undefined;
  histogram?.enable();
  let at = performance.now();
  let cpu = process.cpuUsage();
  let loop = performance.eventLoopUtilization();

  const send = (): void => {
    if (currentClient() !== client) return;
    const now = performance.now();
    const elapsed = now - at;
    at = now;
    const { user, system } = process.cpuUsage(cpu);
    cpu = process.cpuUsage();
    if (collect.cpuTime) {
      gauge('cpu.user', user / 1e6, 'second');
      gauge('cpu.system', system / 1e6, 'second');
    }
    if (collect.cpuUtilization && elapsed > 0) {
      gauge('cpu.utilization', (user + system) / (elapsed * 1000));
    }
    const memory = process.memoryUsage();
    if (collect.memRss) gauge('mem.rss', memory.rss, 'byte');
    if (collect.memHeapUsed) gauge('mem.heap_used', memory.heapUsed, 'byte');
    if (collect.memHeapTotal) gauge('mem.heap_total', memory.heapTotal, 'byte');
    if (collect.memExternal) {
      gauge('mem.external', memory.external, 'byte');
      gauge('mem.array_buffers', memory.arrayBuffers, 'byte');
    }
    if (histogram !== undefined) sendDelays(histogram, collect);
    const loopNow = performance.eventLoopUtilization();
    if (collect.eventLoopUtilization) {
      const { utilization } = performance.eventLoopUtilization(loopNow, loop);
      gauge('event_loop.utilization', utilization);
    }
    loop = loopNow;
    if (collect.uptime) {
      metrics.count('node.runtime.process.uptime', elapsed / 1000, { unit: 'second', attributes });
    }
  };

  const timer = setInterval(() => {
    attempt(send);
  }, every);
  timer.unref();
  return () => {
    clearInterval(timer);
    histogram?.disable();
  };
}

/**
 * Sends the CPU, memory, event loop and uptime of the process as `node.runtime.*` metrics, every 30
 * seconds unless told otherwise. Off unless added to `integrations`.
 */
export function nodeRuntimeMetricsIntegration(
  options: NodeRuntimeMetricsOptions = {},
): Integration {
  const every = intervalOf(options.collectionIntervalMs);
  const collect = { ...DEFAULTS, ...options.collect };
  return instrumentation('NodeRuntimeMetrics', (client) => collectMetrics(client, every, collect));
}
