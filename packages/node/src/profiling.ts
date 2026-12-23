/** Profiles the thread with the CPU profiler of the V8 inspector, without a debugger. */
import { Session, type Profiler } from 'node:inspector';
import { getHeapStatistics } from 'node:v8';
import { isMainThread, threadId } from 'node:worker_threads';
import {
  PROFILE_CHUNK_MS,
  linkToProfile,
  startProfiling,
  type Client,
  type Integration,
  type Measurement,
  type Profile,
  type ProfileFrame,
  type ProfilerEngine,
} from '@probara/error-core';
import { instrumentation } from './instrumentation/lifecycle.js';
import { appModuleOf } from './sdk.js';

export { profiler } from '@probara/error-core';

/** 101 times a second, so that work done every 10 ms is not always seen at the same point. */
const SAMPLE_INTERVAL_US = Math.round(1_000_000 / 101);
const MAX_MEASURED = 300;
const MEASURE_INTERVAL_MS = PROFILE_CHUNK_MS / MAX_MEASURED;

/** What V8 calls the time nothing runs, and the frame every stack starts from. */
const IDLE = '(idle)';
const ROOT = '(root)';

function frameOf({ functionName, url, lineNumber, columnNumber }: CallFrame): ProfileFrame {
  const module = url === '' ? undefined : appModuleOf(url);
  return {
    function: functionName === '' ? '<anonymous>' : functionName,
    ...(url === '' ? {} : { abs_path: url }),
    ...(module === undefined ? {} : { module }),
    ...(lineNumber < 0 ? {} : { lineno: lineNumber + 1, colno: columnNumber + 1 }),
  };
}

type CallFrame = Profiler.ProfileNode['callFrame'];

/** The profile V8 gives as a tree of calls, whose last moment was at `endedAt`. */
function profileOf(
  { nodes, endTime, startTime, samples = [], timeDeltas = [] }: Profiler.Profile,
  endedAt: number,
  measurements: Profile['measurements'],
): Profile {
  const frames: ProfileFrame[] = [];
  const frameIds = new Map<string, number>();
  const frameIdOf = (callFrame: CallFrame): number => {
    const { functionName, scriptId, lineNumber, columnNumber } = callFrame;
    const key = `${scriptId}:${String(lineNumber)}:${String(columnNumber)}:${functionName}`;
    const known = frameIds.get(key);
    if (known !== undefined) return known;
    frameIds.set(key, frames.length);
    return frames.push(frameOf(callFrame)) - 1;
  };
  const callers = new Map<number, number>();
  for (const { id, children = [] } of nodes) for (const child of children) callers.set(child, id);
  const byId = new Map(nodes.map((node) => [node.id, node.callFrame]));
  const stacks = new Map<number, readonly number[]>();
  const stackOf = (id: number): readonly number[] => {
    const read = stacks.get(id);
    if (read !== undefined) return read;
    const stack: number[] = [];
    for (let at: number | undefined = id; at !== undefined; at = callers.get(at)) {
      const callFrame = byId.get(at);
      if (callFrame === undefined || callFrame.functionName === IDLE) break;
      if (callFrame.functionName !== ROOT) stack.push(frameIdOf(callFrame));
    }
    stacks.set(id, stack);
    return stack;
  };
  let at = startTime;
  return {
    frames,
    samples: samples.map((node, index) => {
      at += timeDeltas[index] ?? 0;
      return {
        timestamp: Math.round(endedAt * 1e6 - (endTime - at)) / 1e6,
        stack: stackOf(node),
      };
    }),
    ...(measurements === undefined ? {} : { measurements }),
  };
}

/** Reads the CPU and the heap the process uses from now on, until `stop`. */
function measure(client: Client): { values: () => Profile['measurements']; stop: () => void } {
  const cpu: Measurement['values'][number][] = [];
  const memory: Measurement['values'][number][] = [];
  let since = performance.now();
  let used = process.cpuUsage();
  const timer = setInterval(() => {
    const timestamp = client.telemetry.timestamp();
    const now = performance.now();
    const { user, system } = process.cpuUsage(used);
    cpu.push({ timestamp, value: (user + system) / 1000 / (now - since) });
    memory.push({ timestamp, value: getHeapStatistics().used_heap_size });
    since = now;
    used = process.cpuUsage();
  }, MEASURE_INTERVAL_MS);
  timer.unref();
  return {
    values: () => ({
      cpu_usage: { unit: 'percent', values: cpu },
      memory_footprint: { unit: 'byte', values: memory },
    }),
    stop: () => {
      clearInterval(timer);
    },
  };
}

function engineOf(client: Client): ProfilerEngine {
  return {
    platform: 'node',
    thread: { id: String(threadId), name: isMainThread ? 'main' : 'worker' },
    record() {
      const session = new Session();
      session.connect();
      const measured = measure(client);
      const end = (): void => {
        measured.stop();
        session.disconnect();
      };
      try {
        session.post('Profiler.enable');
        session.post('Profiler.setSamplingInterval', { interval: SAMPLE_INTERVAL_US });
        session.post('Profiler.start', (error) => {
          if (error !== null) throw error;
        });
      } catch (error) {
        end();
        throw error;
      }
      return () => {
        const endedAt = client.telemetry.timestamp();
        let taken: Profiler.Profile | undefined;
        // external: a session answers these commands before `post` returns.
        session.post('Profiler.stop', (error, answer) => {
          if (error === null) taken = answer.profile;
        });
        end();
        if (taken === undefined) throw new Error('the profiler gave no profile');
        return profileOf(taken, endedAt, measured.values());
      };
    },
  };
}

/**
 * Profiles the CPU of the processes `profileSessionSampleRate` draws, as `profileLifecycle` says, and
 * links their spans and errors to the profile. It follows the thread `init` runs in. Off unless
 * added to `integrations`.
 */
export function nodeProfilingIntegration(): Integration {
  return {
    ...instrumentation('NodeProfiling', (client) => {
      const profiling = startProfiling(client, engineOf(client));
      const stop = (): void => {
        process.off('beforeExit', stop);
        profiling.stop();
      };
      // Once, and not at each flush: a chunk keeps the process alive until it is sent.
      process.on('beforeExit', stop);
      return stop;
    }),
    processEvent: (event, _hint, client) => linkToProfile(client, event),
  };
}
