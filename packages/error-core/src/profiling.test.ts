import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  linkToProfile,
  profiler,
  startInactiveSpan,
  startProfiling,
  startSpan,
  startSpanManual,
  type ClientOptions,
  type Integration,
  type Profile,
  type ProfilerEngine,
  type Profiling,
} from './index.js';
import { START, startClient, type Json, type TestIngest } from '../test/ingest.js';

const HEX_32 = /^[0-9a-f]{32}$/;
const FILE = 'https://shop.test/app.js';
const SECOND = START / 1000;

const FRAMES: Profile['frames'] = [
  { function: 'charge', abs_path: FILE, lineno: 12, colno: 3 },
  { function: 'checkout', abs_path: FILE, lineno: 4, colno: 1, module: 'app' },
  { function: 'now' },
];
const CHARGE = [0, 1];
const CHECKOUT = [1];
const IDLE: number[] = [];

/** One sample of `stack` at each of `seconds` after the start. */
const samplesAt = (seconds: readonly number[], stack: readonly number[] = CHARGE) =>
  seconds.map((second) => ({ timestamp: SECOND + second, stack }));

interface Fake extends TestIngest {
  profiling: Profiling;
  /** The recordings begun, each with what it answers once it is stopped. */
  recordings: { full: () => void; stopped: boolean }[];
  chunks: () => Promise<{ header: Json; payload: Json }[]>;
  record: (profile: Profile) => void;
}

function start(
  options: Partial<ClientOptions> = {},
  engine: Partial<ProfilerEngine> = {},
  respond?: Parameters<typeof startClient>[1],
): Fake {
  const recordings: Fake['recordings'] = [];
  let next: Profile = { frames: FRAMES, samples: samplesAt([0, 0.01]) };
  let profiling: Profiling | undefined;
  const integration: Integration = {
    name: 'Profiling',
    setup(client) {
      profiling = startProfiling(client, {
        platform: 'javascript',
        thread: { id: '0', name: 'main' },
        record(full) {
          const recording = { full, stopped: false };
          recordings.push(recording);
          return () => {
            recording.stopped = true;
            return next;
          };
        },
        ...engine,
      });
    },
    processEvent: (event, _hint, client) => linkToProfile(client, event),
  };
  const ingest = startClient(
    { profileSessionSampleRate: 1, integrations: [integration], ...options },
    respond,
  );
  if (profiling === undefined) throw new Error('no profiling');
  return {
    ...ingest,
    profiling,
    recordings,
    record(profile) {
      next = profile;
    },
    async chunks() {
      await ingest.client.flush();
      return ingest.sent
        .flatMap(({ items }) => items)
        .filter(({ header }) => header['type'] === 'profile_chunk');
    },
  };
}

const running = ({ recordings }: Fake): number =>
  recordings.filter(({ stopped }) => !stopped).length;
const attributes = (span: Json | undefined): Json =>
  Object.fromEntries(
    Object.entries((span?.['attributes'] ?? {}) as Record<string, Json>)
      .filter(([key]) => key === 'sentry.profiler_id' || key.startsWith('thread.'))
      .map(([key, { value }]) => [key, value]),
  );

const registry = globalThis as { _probaraDebugIds?: Record<string, string> | undefined };
afterEach(() => {
  registry._probaraDebugIds = undefined;
});

describe('a profile chunk', () => {
  it('is an envelope item of its own in the continuous format', async () => {
    registry._probaraDebugIds = {
      [`Error\n    at ${FILE}:1:1`]: 'd1b9e3a0-0000-4000-8000-000000000001',
    };
    const fake = start({ release: 'shop@1.0.0', environment: 'staging' });
    profiler.startProfiler();
    fake.record({
      frames: FRAMES,
      samples: [
        ...samplesAt([0.02], [2, 0, 1]),
        ...samplesAt([0, 0.01]),
        ...samplesAt([0.03], IDLE),
      ],
      measurements: {
        cpu_usage: { unit: 'percent', values: [{ timestamp: SECOND + 0.01, value: 0.5 }] },
        memory_footprint: { unit: 'byte', values: [{ timestamp: SECOND + 9, value: 1 }] },
      },
    });
    profiler.stopProfiler();
    const [chunk, ...others] = await fake.chunks();
    expect(others).toEqual([]);
    expect(fake.sent.map(({ items }) => items.length)).toEqual([1]);
    expect(chunk?.header).toEqual({
      type: 'profile_chunk',
      platform: 'javascript',
      length: expect.any(Number) as unknown,
    });
    const app = { abs_path: FILE, filename: FILE, in_app: true };
    expect(chunk?.payload).toEqual({
      version: '2',
      chunk_id: expect.stringMatching(HEX_32) as unknown,
      profiler_id: expect.stringMatching(HEX_32) as unknown,
      platform: 'javascript',
      release: 'shop@1.0.0',
      environment: 'staging',
      client_sdk: { name: 'probara.javascript.test', version: '1.2.3' },
      debug_meta: {
        images: [
          {
            type: 'sourcemap',
            code_file: FILE,
            debug_id: 'd1b9e3a0-0000-4000-8000-000000000001',
          },
        ],
      },
      measurements: {
        cpu_usage: { unit: 'percent', values: [{ timestamp: SECOND + 0.01, value: 0.5 }] },
      },
      profile: {
        frames: [
          { function: 'charge', lineno: 12, colno: 3, ...app },
          { function: 'checkout', lineno: 4, colno: 1, module: 'app', ...app },
          { function: 'now', in_app: false },
        ],
        stacks: [[0, 1], [2, 0, 1], []],
        samples: [
          { timestamp: SECOND, stack_id: 0, thread_id: '0' },
          { timestamp: SECOND + 0.01, stack_id: 0, thread_id: '0' },
          { timestamp: SECOND + 0.02, stack_id: 1, thread_id: '0' },
          { timestamp: SECOND + 0.03, stack_id: 2, thread_id: '0' },
        ],
        thread_metadata: { '0': { name: 'main' } },
      },
    });
  });

  it('hides the secrets in the URLs of its files', async () => {
    const fake = start({ scrub: (text) => text.replace('s3cret', '[Filtered]') });
    profiler.startProfiler();
    fake.record({
      frames: [{ function: 'a', abs_path: `${FILE}?token=s3cret` }],
      samples: samplesAt([0, 1], [0]),
    });
    profiler.stopProfiler();
    expect(JSON.stringify(await fake.chunks())).toContain(`${FILE}?token=[Filtered]`);
    expect(JSON.stringify(fake.sent)).not.toContain('s3cret');
  });

  it.each([
    ['nothing was recorded', []],
    ['there is a single sample', samplesAt([0])],
    ['the thread was idle', samplesAt([0, 1, 2], IDLE)],
  ])('is dropped when %s', async (_why, samples) => {
    const fake = start();
    profiler.startProfiler();
    fake.record({ frames: FRAMES, samples });
    profiler.stopProfiler();
    await expect(fake.chunks()).resolves.toEqual([]);
    await expect(fake.discarded()).resolves.toEqual([]);
  });

  it('follows the one before every 60 seconds, with no moment between them', async () => {
    const fake = start();
    profiler.startProfiler();
    fake.advance(59_999);
    expect(fake.recordings).toHaveLength(1);
    fake.advance(1);
    expect(fake.recordings.map(({ stopped }) => stopped)).toEqual([true, false]);
    fake.advance(60_000);
    profiler.stopProfiler();
    expect(running(fake)).toBe(0);
    fake.advance(120_000);
    expect(fake.recordings).toHaveLength(3);
    const payloads = (await fake.chunks()).map(({ payload }) => payload);
    expect(payloads).toHaveLength(3);
    expect(new Set(payloads.map((payload) => payload['chunk_id'])).size).toBe(3);
    expect(new Set(payloads.map((payload) => payload['profiler_id'])).size).toBe(1);
  });

  it('follows at once when the profiler can hold no more samples', async () => {
    const fake = start();
    profiler.startProfiler();
    fake.advance(20_000);
    fake.recordings[0]?.full();
    expect(fake.recordings.map(({ stopped }) => stopped)).toEqual([true, false]);
    fake.advance(59_999);
    expect(fake.recordings).toHaveLength(2);
    profiler.stopProfiler();
    await expect(fake.chunks()).resolves.toHaveLength(2);
  });

  it('never covers more than 60 seconds, even when the thread was too busy to end it', async () => {
    const fake = start();
    profiler.startProfiler();
    fake.record({
      frames: FRAMES,
      samples: [...samplesAt([0, 30, 59]), ...samplesAt([61, 100, 119], CHECKOUT)],
    });
    profiler.stopProfiler();
    const profiles = (await fake.chunks()).map(({ payload }) => payload['profile'] as Json);
    expect(
      profiles.map(({ samples }) =>
        (samples as Json[]).map((s) => Number(s['timestamp']) - SECOND),
      ),
    ).toEqual([
      [0, 30, 59],
      [61, 100, 119],
    ]);
    expect(profiles[1]?.['frames']).toHaveLength(1);
    expect(profiles[1]?.['stacks']).toEqual([[0]]);
  });

  it('counts as one item of its category when the server limits it', async () => {
    const fake = start({}, {}, () => ({ status: 200, rateLimits: '60:profile_chunk:key' }));
    profiler.startProfiler();
    fake.advance(60_000);
    await expect(fake.chunks()).resolves.toHaveLength(1);
    profiler.stopProfiler();
    await expect(fake.discarded()).resolves.toEqual([
      { reason: 'ratelimit_backoff', category: 'profile_chunk', quantity: 1 },
    ]);
    fake.client.captureMessage('still sent');
    await fake.client.flush();
    expect(fake.sent.at(-1)?.items[0]?.header['type']).toBe('event');
  });

  it('is counted when it cannot be read', async () => {
    const fake = start({}, { record: () => () => Promise.reject(new Error('lost')) });
    profiler.startProfiler();
    profiler.stopProfiler();
    await expect(fake.discarded()).resolves.toEqual([
      { reason: 'internal_sdk_error', category: 'profile_chunk', quantity: 1 },
    ]);
  });
});

describe('the session', () => {
  it.each([
    ['without a rate', undefined, 0],
    ['at 0', 0, 0],
    ['under the draw', 0.4, 0],
    ['over the draw', 0.6, 1],
  ])('is profiled or not as a whole: %s', (_name, rate, expected) => {
    const fake = start({ profileSessionSampleRate: rate as number });
    profiler.startProfiler();
    profiler.stopProfiler();
    profiler.startProfiler();
    expect(running(fake)).toBe(expected);
  });

  it('is not profiled once the profiler cannot start', () => {
    const log = vi.fn();
    const record = vi.fn(() => {
      throw new Error('not allowed');
    });
    const fake = start({ log }, { record });
    profiler.startProfiler();
    profiler.startProfiler();
    expect(record).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('Profiling is off: not allowed');
    expect(linkToProfile(fake.client, {})).toEqual({});
  });
});

describe('the manual lifecycle', () => {
  it('runs from startProfiler to stopProfiler, whatever the spans', () => {
    const fake = start({ tracesSampleRate: 1 });
    startSpan({ name: 'before' }, () => undefined);
    expect(fake.recordings).toEqual([]);
    profiler.startProfiler();
    profiler.startProfiler();
    expect(running(fake)).toBe(1);
    startSpan({ name: 'inside' }, () => undefined);
    fake.advance(10_000);
    expect(running(fake)).toBe(1);
    profiler.stopProfiler();
    profiler.stopProfiler();
    expect(running(fake)).toBe(0);
    profiler.startProfiler();
    expect(fake.recordings).toHaveLength(2);
  });

  it('links the spans and events of its time to the profiler and the thread', async () => {
    const fake = start({ tracesSampleRate: 1 });
    startSpan({ name: 'before' }, () => undefined);
    const around = startInactiveSpan({ name: 'around' });
    fake.client.captureMessage('before');
    profiler.startProfiler();
    startSpan({ name: 'inside' }, () => {
      fake.client.captureMessage('inside');
    });
    profiler.stopProfiler();
    around.end();
    startSpan({ name: 'after' }, () => undefined);
    fake.client.captureMessage('after');
    const [chunk] = await fake.chunks();
    const link = {
      'sentry.profiler_id': chunk?.payload['profiler_id'],
      'thread.id': '0',
      'thread.name': 'main',
    };
    const spans = Object.fromEntries(
      fake.entries('span').map((span) => [String(span['name']), attributes(span)] as const),
    );
    expect(spans).toEqual({ before: {}, around: link, inside: link, after: {} });
    const contexts = fake.sent
      .flatMap(({ items }) => items)
      .filter(({ header }) => header['type'] === 'event')
      .map(({ payload }) => payload['contexts'] as Record<string, Json>);
    expect(contexts.map((context) => context['profile'])).toEqual([
      undefined,
      { profiler_id: chunk?.payload['profiler_id'] },
      undefined,
    ]);
    expect(contexts.map((context) => context['trace']?.['data'])).toEqual([
      undefined,
      { 'thread.id': '0', 'thread.name': 'main' },
      undefined,
    ]);
    expect(contexts[1]?.['trace']?.['span_id']).toBe(
      fake.entries('span').find((span) => span['name'] === 'inside')?.['span_id'],
    );
  });
});

describe('the trace lifecycle', () => {
  const traced = { tracesSampleRate: 1, profileLifecycle: 'trace' } as const;

  it('runs while a sampled span is open, and ignores the calls', () => {
    const log = vi.fn();
    const fake = start({ ...traced, log });
    profiler.startProfiler();
    expect(fake.recordings).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('profileLifecycle'));
    const first = startInactiveSpan({ name: 'first' });
    const second = startInactiveSpan({ name: 'second' });
    first.end();
    profiler.stopProfiler();
    fake.advance(30_000);
    expect(running(fake)).toBe(1);
    second.end();
    fake.advance(5000);
    expect(running(fake)).toBe(0);
    expect(fake.recordings).toHaveLength(1);
  });

  it('never runs for traces that are not sampled, nor without tracing', () => {
    const unsampled = start({ ...traced, tracesSampleRate: 0 });
    startSpan({ name: 'x' }, () => undefined);
    expect(unsampled.recordings).toEqual([]);
    const { recordings } = start({ profileLifecycle: 'trace' });
    startSpan({ name: 'x' }, () => undefined);
    expect(recordings).toEqual([]);
  });

  it('spans the short gaps between traces with one recording, and leaves out what follows the last', async () => {
    const fake = start(traced);
    startSpan({ name: 'first' }, () => {
      fake.advance(1000);
    });
    fake.advance(3000);
    startSpan({ name: 'second' }, () => {
      fake.advance(1000);
    });
    fake.client.captureMessage('after');
    fake.record({ frames: FRAMES, samples: samplesAt([0, 1, 4, 5, 6, 9]) });
    fake.advance(5000);
    expect(fake.recordings).toHaveLength(1);
    const [chunk] = await fake.chunks();
    const { samples } = chunk?.payload['profile'] as { samples: Json[] };
    expect(samples.map((sample) => Number(sample['timestamp']) - SECOND)).toEqual([0, 1, 4, 5]);
    const event = fake.sent
      .flatMap(({ items }) => items)
      .find(({ header }) => header['type'] === 'event');
    expect((event?.payload['contexts'] as Json)['profile']).toBeUndefined();
    const link = {
      'sentry.profiler_id': chunk?.payload['profiler_id'],
      'thread.id': '0',
      'thread.name': 'main',
    };
    expect(fake.entries('span').map(attributes)).toEqual([link, link]);
  });

  it('ends with the last trace when what was recorded is flushed', async () => {
    const fake = start(traced);
    startSpan({ name: 'job' }, () => {
      fake.advance(1000);
    });
    await expect(fake.chunks()).resolves.toHaveLength(1);
    expect(running(fake)).toBe(0);
    const open = startInactiveSpan({ name: 'job' });
    await expect(fake.chunks()).resolves.toHaveLength(1);
    expect(running(fake)).toBe(1);
    open.end();
  });

  it('follows the first span of each trace alone, for a while at most, where the platform says so', () => {
    const fake = start({ ...traced, platform: 'browser' }, { maxTraceMs: 300_000 });
    let child: ReturnType<typeof startInactiveSpan> | undefined;
    startSpanManual({ name: 'load' }, (root) => {
      child = startInactiveSpan({ name: 'request' });
      root.end();
    });
    fake.advance(5000);
    expect(running(fake)).toBe(0);
    child?.end();
    const forgotten = startInactiveSpan({ name: 'forgotten' });
    fake.advance(299_999);
    expect(running(fake)).toBe(1);
    fake.advance(5001);
    expect(running(fake)).toBe(0);
    forgotten.end();
    expect(running(fake)).toBe(0);
  });
});

describe('the end of the SDK', () => {
  it('sends the last chunk and never starts again', async () => {
    const fake = start({ tracesSampleRate: 1, profileLifecycle: 'trace' });
    const open = startInactiveSpan({ name: 'open' });
    fake.profiling.stop();
    expect(running(fake)).toBe(0);
    open.end();
    startSpan({ name: 'late' }, () => undefined);
    fake.advance(120_000);
    expect(fake.recordings).toHaveLength(1);
    await expect(fake.chunks()).resolves.toHaveLength(1);
  });

  it('can end the running chunk early and go on, as when a page is hidden', async () => {
    const fake = start();
    fake.profiling.rotate();
    expect(fake.recordings).toEqual([]);
    profiler.startProfiler();
    fake.profiling.rotate();
    expect(fake.recordings.map(({ stopped }) => stopped)).toEqual([true, false]);
    await expect(fake.chunks()).resolves.toHaveLength(1);
  });
});
