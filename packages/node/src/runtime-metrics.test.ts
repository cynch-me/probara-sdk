/** The metrics of the Node process, sent on a timer. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { metricsSent } from '../test/spans.js';
import * as Probara from './index.js';

const sdk = sdkFixture();

afterEach(() => {
  vi.restoreAllMocks();
});

/** Starts the SDK with the timer of the metrics in the hands of the test. */
function start(options?: Probara.NodeRuntimeMetricsOptions) {
  const timers = vi.spyOn(globalThis, 'setInterval');
  const cleared = vi.spyOn(globalThis, 'clearInterval');
  const started = timers.mock.calls.length;
  const integration = Probara.nodeRuntimeMetricsIntegration(options);
  sdk.init({ autoSessionTracking: false, sendClientReports: false, integrations: [integration] });
  const index = timers.mock.calls.findIndex(([, ms], at) => at >= started && (ms ?? 0) >= 1000);
  const [collect, every] = timers.mock.calls[index] ?? [];
  const timer = timers.mock.results[index]?.value as NodeJS.Timeout;
  return { collect: collect as () => void, every, timer, cleared };
}

const busy = (ms: number): void => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('nodeRuntimeMetricsIntegration', () => {
  it('sends the CPU, memory, event loop and uptime of the process every 30 seconds', async () => {
    const { collect, every, timer } = start();
    expect(every).toBe(30_000);
    expect(timer.hasRef()).toBe(false);
    await wait(30);
    busy(60);
    await wait(30);
    collect();
    const sent = await metricsSent(sdk.ingest, 8);
    expect(sent.map(({ name, type, unit }) => [name, type, unit])).toEqual([
      ['node.runtime.cpu.utilization', 'gauge', undefined],
      ['node.runtime.mem.rss', 'gauge', 'byte'],
      ['node.runtime.mem.heap_used', 'gauge', 'byte'],
      ['node.runtime.mem.heap_total', 'gauge', 'byte'],
      ['node.runtime.event_loop.delay.p50', 'gauge', 'second'],
      ['node.runtime.event_loop.delay.p99', 'gauge', 'second'],
      ['node.runtime.event_loop.utilization', 'gauge', undefined],
      ['node.runtime.process.uptime', 'counter', 'second'],
    ]);
    const value = Object.fromEntries(sent.map((metric) => [metric.name, metric.value]));
    expect(value['node.runtime.cpu.utilization']).toBeGreaterThan(0.1);
    expect(value['node.runtime.mem.rss']).toBeGreaterThan(1e6);
    expect(value['node.runtime.event_loop.delay.p99']).toBeGreaterThan(0.02);
    expect(value['node.runtime.event_loop.delay.p99']).toBeLessThan(5);
    expect(value['node.runtime.event_loop.utilization']).toBeGreaterThan(0);
    expect(value['node.runtime.event_loop.utilization']).toBeLessThanOrEqual(1);
    expect(value['node.runtime.process.uptime']).toBeGreaterThan(0.1);
    expect(value['node.runtime.process.uptime']).toBeLessThan(5);
    expect(
      sent.every(
        ({ attributes }) => attributes['sentry.origin']?.value === 'auto.node.runtime_metrics',
      ),
    ).toBe(true);
  });

  it('sends what is asked for, each time since the one before', async () => {
    const none = {
      cpuUtilization: false,
      memRss: false,
      memHeapUsed: false,
      memHeapTotal: false,
      eventLoopDelayP50: false,
      eventLoopDelayP99: false,
      eventLoopUtilization: false,
    };
    const { collect } = start({
      collect: {
        ...none,
        cpuTime: true,
        memExternal: true,
        eventLoopDelayMin: true,
        eventLoopDelayMax: true,
        eventLoopDelayMean: true,
        eventLoopDelayP90: true,
      },
    });
    busy(40);
    await wait(40);
    collect();
    const names = [
      'node.runtime.cpu.user',
      'node.runtime.cpu.system',
      'node.runtime.mem.external',
      'node.runtime.mem.array_buffers',
      'node.runtime.event_loop.delay.min',
      'node.runtime.event_loop.delay.max',
      'node.runtime.event_loop.delay.mean',
      'node.runtime.event_loop.delay.p90',
      'node.runtime.process.uptime',
    ];
    const first = await metricsSent(sdk.ingest, names.length);
    expect(first.map(({ name }) => name)).toEqual(names);
    await wait(30);
    collect();
    const second = (await metricsSent(sdk.ingest, names.length * 2)).slice(names.length);
    const uptime = second.at(-1)?.value ?? 0;
    expect(uptime).toBeGreaterThan(0.02);
    expect(uptime).toBeLessThan(1);
    expect(second[0]?.value).toBeLessThan(1);
  });

  it('never runs more often than each second, and says so', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(start({ collectionIntervalMs: 5 }).every).toBe(1000);
    expect(start({ collectionIntervalMs: Number.NaN }).every).toBe(30_000);
    expect(warned.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringMatching(/^\[probara\] .*1000/),
      expect.stringMatching(/^\[probara\] .*30000/),
    ]);
  });

  it('stops with the SDK', async () => {
    const { collect, timer, cleared } = start();
    await Probara.close();
    expect(cleared).toHaveBeenCalledWith(timer);
    collect();
    sdk.init();
    await Probara.flush();
    await expect(metricsSent(sdk.ingest, 0)).resolves.toEqual([]);
  });
});
