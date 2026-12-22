/** The profiles of a page in a real Chromium, served with `Document-Policy: js-profiling`. */
import { SHARED_CAPTURE_KEY } from '@probara/vis-capture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  browserProfilingIntegration,
  browserTracingIntegration,
  captureMessage,
  close,
  flush,
  init,
  startSpan,
  uiProfiler,
  type BrowserOptions,
} from './index.js';

type Json = Record<string, unknown>;

interface Frame {
  function: string;
  abs_path?: string;
  lineno?: number;
  in_app: boolean;
}

interface Chunk {
  chunk_id: string;
  profiler_id: string;
  platform: string;
  release: string;
  client_sdk: { name: string };
  profile: {
    frames: Frame[];
    stacks: number[][];
    samples: { timestamp: number; stack_id: number; thread_id: string }[];
    thread_metadata: Json;
  };
}

interface ProfilerOptions {
  sampleInterval: number;
  maxBufferSize: number;
}

const page = globalThis as unknown as { Profiler: new (options: ProfilerOptions) => object };
const RealProfiler = page.Profiler;
const originalFetch = globalThis.fetch;
let items: { header: Json; payload: Json }[] = [];

beforeEach(() => {
  items = [];
  globalThis.fetch = (_input: RequestInfo | URL, given: RequestInit = {}) => {
    const lines = new TextDecoder()
      .decode(given.body as Uint8Array)
      .split('\n')
      .slice(1);
    for (let index = 0; index + 1 < lines.length; index += 2) {
      items.push({
        header: JSON.parse(lines[index] ?? '{}') as Json,
        payload: JSON.parse(lines[index + 1] ?? '{}') as Json,
      });
    }
    return Promise.resolve(Response.json({}));
  };
});

afterEach(async () => {
  await close();
  vi.restoreAllMocks();
  page.Profiler = RealProfiler;
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
});

function start(options: Partial<BrowserOptions> = {}): void {
  init({
    dsn: 'https://pek_browser@ingest.probara.test/',
    release: 'shop@1.0.0',
    autoSessionTracking: false,
    profileSessionSampleRate: 1,
    integrations: [browserProfilingIntegration()],
    ...options,
  });
}

const chunks = (): Chunk[] =>
  items
    .filter(({ header }) => header['type'] === 'profile_chunk')
    .map(({ payload }) => payload as unknown as Chunk);
const spans = (): Json[] =>
  items
    .filter(({ header }) => header['type'] === 'span')
    .flatMap(({ payload }) => payload['items'] as Json[]);
const profilerOf = (span: Json | undefined): unknown =>
  (span?.['attributes'] as Record<string, Json> | undefined)?.['sentry.profiler_id']?.['value'];
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const HEX_32 = expect.stringMatching(/^[0-9a-f]{32}$/) as unknown;

function spinForTheProfile(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

function callSpin(ms: number): void {
  spinForTheProfile(ms);
}

describe('uiProfiler', () => {
  it('sends the stacks of what ran, on the clock of the spans', async () => {
    start();
    uiProfiler.startProfiler();
    const before = Date.now() / 1000;
    callSpin(300);
    const after = Date.now() / 1000;
    uiProfiler.stopProfiler();
    await flush();
    const [chunk, ...others] = chunks();
    expect(others).toEqual([]);
    expect(chunk).toMatchObject({
      version: '2',
      chunk_id: HEX_32,
      profiler_id: HEX_32,
      platform: 'javascript',
      release: 'shop@1.0.0',
      environment: 'production',
      client_sdk: { name: 'probara.javascript.browser' },
      profile: { thread_metadata: { '0': { name: 'main' } } },
    });
    const { frames, stacks, samples } = chunk?.profile ?? { frames: [], stacks: [], samples: [] };
    const spinning = samples.filter(({ stack_id: id }) => {
      const names = (stacks[id] ?? []).map((frame) => frames[frame]?.function);
      const at = names.indexOf('spinForTheProfile');
      return at !== -1 && names[at + 1] === 'callSpin';
    });
    expect(spinning.length).toBeGreaterThan(5);
    for (const { timestamp, thread_id: thread } of spinning) {
      expect(timestamp).toBeGreaterThan(before - 0.2);
      expect(timestamp).toBeLessThan(after + 0.2);
      expect(thread).toBe('0');
    }
    const frame = frames.find((candidate) => candidate.function === 'spinForTheProfile');
    expect(frame?.abs_path).toContain('/profiling.browser.test.ts');
    expect(frame?.in_app).toBe(true);
    const line = Number(/:(\d+):\d+\)?$/m.exec(new Error().stack ?? '')?.[1]);
    expect(frame?.lineno).toBeGreaterThan(1);
    expect(frame?.lineno).toBeLessThan(line);
  });

  it('goes on without losing samples when the buffer of the browser fills', async () => {
    const asked: ProfilerOptions[] = [];
    page.Profiler = class extends RealProfiler {
      constructor(options: ProfilerOptions) {
        super({ ...options, maxBufferSize: 15 });
        asked.push(options);
      }
    };
    start();
    uiProfiler.startProfiler();
    const began = performance.now();
    while (performance.now() - began < 900) {
      callSpin(8);
      await wait(0);
    }
    uiProfiler.stopProfiler();
    await flush();
    expect(asked[0]?.sampleInterval).toBe(10);
    expect(asked[0]?.maxBufferSize).toBeGreaterThan(6000);
    expect(chunks().length).toBeGreaterThan(2);
    expect(new Set(chunks().map((chunk) => chunk.profiler_id)).size).toBe(1);
    const times = chunks()
      .flatMap(({ profile }) => profile.samples.map(({ timestamp }) => timestamp))
      .sort((a, b) => a - b);
    expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeGreaterThan(0.7);
    expect(times.length).toBeGreaterThan(15 * 2);
  });

  it('leaves the page alone where the browser does not allow it', async () => {
    const refused = vi.fn(function refuse() {
      throw new DOMException('js-profiling is disabled', 'NotAllowedError');
    });
    page.Profiler = refused;
    start();
    uiProfiler.startProfiler();
    uiProfiler.startProfiler();
    captureMessage('still here');
    uiProfiler.stopProfiler();
    await flush();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(items.map(({ header }) => header['type'])).toEqual(['event']);
    expect((items[0]?.payload['contexts'] as Json)['profile']).toBeUndefined();
  });

  it('does nothing without the integration, nor while the SDK is off', async () => {
    uiProfiler.startProfiler();
    start({ integrations: [] });
    uiProfiler.startProfiler();
    callSpin(50);
    uiProfiler.stopProfiler();
    await flush();
    expect(chunks()).toEqual([]);
  });

  it('sends what it has when the page is hidden, and goes on', async () => {
    start();
    uiProfiler.startProfiler();
    callSpin(100);
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    state.mockRestore();
    await flush();
    expect(chunks()).toHaveLength(1);
    callSpin(100);
    await close();
    expect(chunks()).toHaveLength(2);
  });
});

describe("profileLifecycle: 'trace'", () => {
  it('profiles the load of the page and links its spans and errors to it', async () => {
    start({
      tracesSampleRate: 1,
      profileLifecycle: 'trace',
      integrations: [browserProfilingIntegration(), browserTracingIntegration({ idleTimeout: 60 })],
    });
    startSpan({ name: 'render the cart' }, () => {
      callSpin(120);
      captureMessage('inside');
    });
    await close();
    const [chunk] = chunks();
    expect(chunk?.profile.frames.map((frame) => frame.function)).toContain('spinForTheProfile');
    const load = spans().find((span) => span['is_segment'] === true);
    const render = spans().find((span) => span['name'] === 'render the cart');
    expect(profilerOf(load)).toBe(chunk?.profiler_id);
    expect(profilerOf(render)).toBe(chunk?.profiler_id);
    const event = items.find(({ header }) => header['type'] === 'event')?.payload;
    expect(event?.['contexts']).toMatchObject({
      profile: { profiler_id: chunk?.profiler_id },
      trace: { data: { 'thread.id': '0', 'thread.name': 'main' } },
    });
  });
});
