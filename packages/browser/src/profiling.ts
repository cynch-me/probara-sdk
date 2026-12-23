/** Profiles the page with the JS Self-Profiling API of Chromium. */
import {
  PROFILE_CHUNK_MS,
  linkToProfile,
  startProfiling,
  type Integration,
  type Profile,
  type ProfilerEngine,
  type Profiling,
} from '@probara/error-core';
import { listenToPage } from './page-listeners.js';
import { epochSeconds } from './tracing/timing.js';

export { profiler as uiProfiler } from '@probara/error-core';

const SAMPLE_INTERVAL_MS = 10;
/** Room for a whole chunk and what comes in while a busy page is late to end it. */
const MAX_SAMPLES = 1.5 * (PROFILE_CHUNK_MS / SAMPLE_INTERVAL_MS);
/** How long the spans of one page load or navigation keep the profiler running. */
const MAX_TRACE_MS = 300_000;

interface ProfilerTrace {
  resources: readonly string[];
  frames: readonly { name: string; resourceId?: number; line?: number; column?: number }[];
  /** Each stack is a frame and the stack that called it. */
  stacks: readonly { frameId: number; parentId?: number }[];
  samples: readonly { timestamp: number; stackId?: number }[];
}

interface PageProfiler extends EventTarget {
  stop(): Promise<ProfilerTrace>;
}

type PageProfilerClass = new (options: {
  sampleInterval: number;
  maxBufferSize: number;
}) => PageProfiler;

const IDLE: readonly number[] = [];

function profileOf({ resources, frames, stacks, samples }: ProfilerTrace, origin: number): Profile {
  const known = new Map<number, readonly number[]>();
  const stackOf = (id: number | undefined): readonly number[] => {
    if (id === undefined) return IDLE;
    const read = known.get(id);
    if (read !== undefined) return read;
    const stack: number[] = [];
    for (let at = stacks[id]; at !== undefined; at = stacks[at.parentId ?? -1]) {
      stack.push(at.frameId);
    }
    known.set(id, stack);
    return stack;
  };
  return {
    frames: frames.map(({ name, resourceId, line, column }) => {
      const file = resources[resourceId ?? -1];
      return {
        function: name === '' ? '<anonymous>' : name,
        ...(file === undefined ? {} : { abs_path: file }),
        ...(line === undefined ? {} : { lineno: line }),
        ...(column === undefined ? {} : { colno: column }),
      };
    }),
    samples: samples.map(({ timestamp, stackId }) => ({
      timestamp: Math.round((origin + timestamp / 1000) * 1e6) / 1e6,
      stack: stackOf(stackId),
    })),
  };
}

function engineOf(origin: () => number): ProfilerEngine {
  return {
    platform: 'javascript',
    thread: { id: '0', name: 'main' },
    maxTraceMs: MAX_TRACE_MS,
    record(full) {
      const { Profiler } = globalThis as { Profiler?: PageProfilerClass };
      if (Profiler === undefined) throw new Error('this browser has no JS Self-Profiling API');
      const profiler = new Profiler({
        sampleInterval: SAMPLE_INTERVAL_MS,
        maxBufferSize: MAX_SAMPLES,
      });
      profiler.addEventListener('samplebufferfull', full);
      return async () => {
        profiler.removeEventListener('samplebufferfull', full);
        return profileOf(await profiler.stop(), origin());
      };
    },
  };
}

/**
 * Profiles the sessions `profileSessionSampleRate` draws, as `profileLifecycle` says, and links
 * their spans and errors to the profile. Chromium only, and only on pages served with the header
 * `Document-Policy: js-profiling`; nothing elsewhere. Off unless added to `integrations`.
 */
export function browserProfilingIntegration(): Integration {
  return {
    name: 'BrowserProfiling',
    setup(client) {
      const profiling: Profiling = startProfiling(
        client,
        engineOf(() => epochSeconds(client, 0)),
      );
      listenToPage(client, {
        start: () => undefined,
        hidden(leaving) {
          if (!leaving) profiling.rotate();
        },
        stop() {
          profiling.stop();
        },
      });
    },
    processEvent: (event, _hint, client) => linkToProfile(client, event),
  };
}
