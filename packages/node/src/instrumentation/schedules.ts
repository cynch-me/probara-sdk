/** The runs of scheduled jobs: a segment for each, and the check-ins of those that name a monitor. */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  startNewTrace,
  startSpan,
  type Client,
  type Integration,
  type MonitorConfig,
} from '@probara/error-core';
import { isMonitored, monitorConfigOf } from '../cron.js';
import { readsLikeNodeCron3 } from '../cron-schedule.js';
import { currentClient } from '../sdk.js';
import { stopAll } from './calls.js';
import { onFailure } from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

export interface ScheduledJob {
  name: string;
  origin: string;
  /** Checks in as the monitor of its name. */
  monitor?: { config: MonitorConfig | undefined };
  /** Sends the error of a run: for the libraries that keep it from reaching the process. */
  capturesErrors: boolean;
}

/** What the run going on knows: whether it failed with an error its framework kept. */
interface Run {
  failed: boolean;
}

const runs = new AsyncLocalStorage<Run>();

/** The run of a scheduled job this is called in, when it is one. */
export const currentRun = (): Run | undefined => runs.getStore();

class RunFailed extends Error {
  constructor(readonly result: unknown) {
    super('The job failed');
  }
}

/** Runs a job that names a monitor between its check-ins, also when a framework keeps its error. */
function checkedIn(
  client: Client,
  { name, monitor }: ScheduledJob,
  state: Run,
  run: () => unknown,
): unknown {
  if (monitor === undefined) return run();
  const checked = client.withMonitor(
    name,
    () => {
      const result = run();
      if (!(result instanceof Promise)) return result;
      return result.then((value: unknown) => {
        if (state.failed) throw new RunFailed(value);
        return value;
      });
    },
    monitor.config,
  );
  if (!(checked instanceof Promise)) return checked;
  return checked.catch((error: unknown) => {
    if (error instanceof RunFailed) return error.result;
    throw error;
  });
}

/** Runs a job as the segment of a trace of its own. */
export function runJob(client: Client, job: ScheduledJob, run: () => unknown): unknown {
  const { name, origin, capturesErrors } = job;
  const attributes = { 'sentry.origin': origin };
  const state: Run = { failed: false };
  return runs.run(state, () =>
    startNewTrace(() =>
      startSpan({ name, op: 'function', attributes, forceTransaction: true }, () =>
        checkedIn(client, job, state, () =>
          onFailure(run, (error) => {
            if (!capturesErrors) return;
            client.captureException(error, { mechanism: { type: origin, handled: false } });
          }),
        ),
      ),
    ),
  );
}

interface Described {
  origin: string;
  name?: unknown;
  monitor?: ScheduledJob['monitor'];
  capturesErrors: boolean;
}

/** `task`, recorded each time the library runs it; `given` is what the app gave the library. */
function traceTask(
  client: Client,
  task: AnyFunction,
  describe: () => Described,
  given: AnyFunction = task,
): AnyFunction {
  return function (this: unknown, ...args: unknown[]) {
    const run = (): unknown => Reflect.apply(task, this, args);
    const described = currentClient() === client ? attempt(describe) : undefined;
    if (described === undefined) return run();
    const { name, monitor, origin, capturesErrors } = described;
    const own = typeof name === 'string' && name !== '' ? name : undefined;
    const checksIn = own !== undefined && monitor !== undefined && !isMonitored(given);
    return runJob(
      client,
      {
        name: own ?? (given.name === '' ? '<anonymous>' : given.name),
        origin,
        capturesErrors: capturesErrors && !isMonitored(given),
        ...(checksIn ? { monitor } : {}),
      },
      run,
    );
  };
}

interface CronJob {
  name?: unknown;
  cronTime: { source: unknown; timeZone?: unknown; utcOffset?: unknown };
  _callbacks: unknown[];
}

/**
 * Records each run of the jobs of the `cron` library and sends its error. A job with a `name` and a
 * crontab checks in as the monitor of that name. Not on by default: add it to `integrations`.
 */
export function cronIntegration(): Integration {
  const origin = 'auto.function.cron';
  return instrumentation('Cron', (client) =>
    onCall('cron.callback', (original, self, args) => {
      const job = self as CronJob;
      const [task] = args;
      /** The first is the job itself; what the app adds later runs beside it. */
      if (typeof task !== 'function' || job._callbacks.length > 0) {
        return Reflect.apply(original, self, args);
      }
      const traced = traceTask(client, task as AnyFunction, () => {
        const { source, timeZone, utcOffset } = job.cronTime;
        const config =
          utcOffset === undefined ? monitorConfigOf(source, timeZone, 'cron') : undefined;
        return {
          origin,
          name: job.name,
          capturesErrors: true,
          ...(typeof source === 'string' ? { monitor: { config } } : {}),
        };
      });
      return Reflect.apply(original, self, [traced]);
    }),
  );
}

/** The tasks already recorded: `schedule` of node-cron may create them with its own `createTask`. */
const tracedTasks = new WeakSet<AnyFunction>();

/**
 * Records each run of the tasks of `node-cron` and sends its error. A task with a `name` checks in
 * as the monitor of that name. Not on by default: add it to `integrations`.
 */
export function nodeCronIntegration(): Integration {
  const origin = 'auto.function.node-cron';
  return instrumentation('NodeCron', (client) =>
    onCall('node-cron.schedule', (original, self, args) => {
      const [expression, task, options, ...rest] = args;
      if (typeof task !== 'function' || tracedTasks.has(task as AnyFunction)) {
        return Reflect.apply(original, self, args);
      }
      const { name, timezone } = (options ?? {}) as { name?: unknown; timezone?: unknown };
      const traced = traceTask(client, task as AnyFunction, () => ({
        origin,
        name,
        capturesErrors: true,
        monitor: {
          config: monitorConfigOf(expression, timezone, 'node-cron', readsLikeNodeCron3),
        },
      }));
      tracedTasks.add(traced);
      return Reflect.apply(original, self, [expression, traced, options, ...rest]);
    }),
  );
}

interface NodeScheduleJob {
  name: string;
  job: unknown;
  isOneTimeJob?: boolean;
}

const NAMED_BY_NODE_SCHEDULE = /^<Anonymous Job /;

/**
 * Records each run of the jobs of `node-schedule`; an error reaches the process as it does without
 * it. A job with a name and a crontab checks in as the monitor of that name. Not on by default: add
 * it to `integrations`.
 */
export function nodeScheduleIntegration(): Integration {
  const origin = 'auto.function.node-schedule';
  return instrumentation('NodeSchedule', (client) => {
    const schedules = new WeakMap<object, unknown>();
    const monitorOf = (job: NodeScheduleJob): ScheduledJob['monitor'] => {
      const schedule = schedules.get(job);
      const { rule, tz } = (typeof schedule === 'object' ? schedule : { rule: schedule }) as {
        rule?: unknown;
        tz?: unknown;
      };
      return typeof rule === 'string' && job.isOneTimeJob !== true
        ? { config: monitorConfigOf(rule, tz, 'cron-parser') }
        : undefined;
    };
    return stopAll([
      onCall('node-schedule.schedule', (original, self, args) => {
        const job = self as NodeScheduleJob;
        const scheduled = Reflect.apply(original, self, args);
        if (scheduled === true) schedules.set(job, args[0]);
        return scheduled;
      }),
      onCall('node-schedule.invoke', (original, self, args) => {
        const job = self as NodeScheduleJob;
        const run = (): unknown => Reflect.apply(original, self, args);
        if (typeof job.job !== 'function') return run();
        const describe = (): Described => {
          const monitor = monitorOf(job);
          return {
            origin,
            name: NAMED_BY_NODE_SCHEDULE.test(job.name) ? undefined : job.name,
            capturesErrors: false,
            ...(monitor === undefined ? {} : { monitor }),
          };
        };
        const { job: task } = job;
        return traceTask(client, run, describe, task as AnyFunction)();
      }),
    ]);
  });
}
