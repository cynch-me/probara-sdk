/** The CPU profiles of the process, taken by the real profiler of Node. */
import { Session } from 'node:inspector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { eventsSent, fetchRaw, segmentsSent, attribute } from '../test/spans.js';
import * as Probara from './index.js';

const sdk = sdkFixture();

afterEach(() => {
  vi.restoreAllMocks();
});

interface Frame {
  function: string;
  abs_path?: string;
  filename?: string;
  module?: string;
  lineno?: number;
  in_app: boolean;
}

interface Chunk {
  profiler_id: string;
  platform: string;
  client_sdk: { name: string };
  measurements: Record<string, { unit: string; values: { timestamp: number; value: number }[] }>;
  profile: {
    frames: Frame[];
    stacks: number[][];
    samples: { timestamp: number; stack_id: number; thread_id: string }[];
    thread_metadata: Record<string, { name: string }>;
  };
}

function start(options: Partial<Probara.NodeOptions> = {}): void {
  sdk.init({
    autoSessionTracking: false,
    profileSessionSampleRate: 1,
    integrations: [Probara.nodeProfilingIntegration()],
    ...options,
  });
}

async function chunksSent(): Promise<Chunk[]> {
  await Probara.flush();
  return sdk.ingest.received
    .flatMap(({ items }) => items)
    .filter(({ header }) => header['type'] === 'profile_chunk')
    .map(({ header, payload }) => {
      expect(header['platform']).toBe('node');
      return JSON.parse(payload.toString('utf8')) as Chunk;
    });
}

function spinForTheProfile(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

function callSpin(ms: number): void {
  spinForTheProfile(ms);
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The names on the stack of each sample, the innermost first. */
const namesOf = ({ profile }: Chunk): (string | undefined)[][] =>
  profile.samples.map(({ stack_id: id }) =>
    (profile.stacks[id] ?? []).map((frame) => profile.frames[frame]?.function),
  );
const spinning = (chunk: Chunk) => {
  const names = namesOf(chunk);
  return chunk.profile.samples.filter((_sample, index) => names[index]?.includes('callSpin'));
};

describe('nodeProfilingIntegration', () => {
  it('sends the stacks of what ran about every 10 ms, on the clock of the spans', async () => {
    start();
    Probara.profiler.startProfiler();
    const before = Date.now() / 1000;
    callSpin(500);
    const after = Date.now() / 1000;
    await wait(250);
    Probara.profiler.stopProfiler();
    const [chunk, ...others] = await chunksSent();
    expect(others).toEqual([]);
    if (chunk === undefined) throw new Error('no chunk');
    expect(chunk).toMatchObject({
      version: '2',
      platform: 'node',
      release: 'api@1.4.0',
      client_sdk: { name: Probara.SDK_NAME },
      profile: { thread_metadata: { '0': { name: 'main' } } },
    });
    const inner = namesOf(chunk).find((names) => names.includes('spinForTheProfile')) ?? [];
    expect(inner[inner.indexOf('spinForTheProfile') + 1]).toBe('callSpin');
    const samples = spinning(chunk);
    expect(samples.length).toBeGreaterThan(5);
    expect(samples.length).toBeLessThan(80);
    for (const { timestamp, thread_id: thread } of samples) {
      expect(timestamp).toBeGreaterThan(before - 0.2);
      expect(timestamp).toBeLessThan(after + 0.2);
      expect(thread).toBe('0');
    }
    const { frames, stacks } = chunk.profile;
    const frame = frames.find((candidate) => candidate.function === 'spinForTheProfile');
    expect(frame).toMatchObject({ module: 'src/profiling.test', in_app: true });
    expect(frame?.abs_path).toMatch(/\/src\/profiling\.test\.ts$/);
    expect(frame?.filename).toBe(frame?.abs_path);
    expect(frame?.lineno).toBeGreaterThan(1);
    expect(frames.map((candidate) => candidate.function)).not.toContain('(root)');
    expect(frames.map((candidate) => candidate.function)).not.toContain('(idle)');
    expect(stacks).toContainEqual([]);
    const { cpu_usage: cpu, memory_footprint: memory } = chunk.measurements;
    expect(cpu?.unit).toBe('percent');
    expect(Math.max(...(cpu?.values.map(({ value }) => value) ?? []))).toBeGreaterThan(0);
    expect(memory?.unit).toBe('byte');
    expect(memory?.values[0]?.value).toBeGreaterThan(1e6);
  });

  it('ends what a session records with the SDK, and sends it', async () => {
    start();
    const disconnected = vi.spyOn(Session.prototype, 'disconnect');
    Probara.profiler.startProfiler();
    callSpin(100);
    await Probara.close();
    expect(disconnected).toHaveBeenCalledTimes(1);
    await expect(chunksSent()).resolves.toHaveLength(1);
  });

  it('leaves the process alone when the profiler cannot start', async () => {
    start();
    const connect = vi.spyOn(Session.prototype, 'connect').mockImplementation(() => {
      throw new Error('no inspector');
    });
    Probara.profiler.startProfiler();
    Probara.profiler.startProfiler();
    expect(connect).toHaveBeenCalledTimes(1);
    Probara.captureException(new Error('still here'));
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.contexts?.['profile']).toBeUndefined();
  });

  it("profiles requests and links their spans and errors, with profileLifecycle: 'trace'", async () => {
    start({ profileLifecycle: 'trace' });
    const origin = await sdk.serve((_request, response) => {
      callSpin(80);
      Probara.captureException(new Error('declined'));
      response.end();
    });
    await fetchRaw(`${origin}/orders`);
    const [span] = await segmentsSent(sdk.ingest);
    const [event] = await eventsSent(sdk.ingest);
    const [chunk] = await chunksSent();
    if (chunk === undefined) throw new Error('no chunk');
    expect(spinning(chunk).length).toBeGreaterThan(2);
    expect(attribute(span, 'sentry.profiler_id')).toBe(chunk.profiler_id);
    expect(attribute(span, 'thread.id')).toBe('0');
    expect(attribute(span, 'thread.name')).toBe('main');
    expect(event?.contexts).toMatchObject({
      profile: { profiler_id: chunk.profiler_id },
      trace: { data: { 'thread.id': '0', 'thread.name': 'main' } },
    });
  });
});
