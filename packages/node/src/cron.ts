/**
 * Cron monitoring for the job libraries: each run of a job sends an `in_progress` check-in and an
 * `ok` or `error` one, with the job's schedule as the monitor config when a monitor reads it as
 * the library runs it.
 */
import { newPropagationContext, type MonitorConfig } from '@probara/error-core';
import { cronMonitorConfig, readsLikeNodeCron3, type CronDialect } from './cron-schedule.js';
import { captureException, withMonitor, withScope } from './sdk.js';

type Tick = (context: unknown, onComplete?: unknown) => unknown;

/** What instrumentCron reads of the options of `CronJob.from`. */
export interface CronJobParams {
  cronTime: unknown;
  onTick: unknown;
  timeZone?: unknown;
  utcOffset?: unknown;
}

/** The `cron` library's `CronJob` class: its constructor and `CronJob.from`. */
export interface CronJobConstructor {
  from(params: CronJobParams): unknown;
  new (...args: never[]): unknown;
}

/** `node-cron`: `schedule(expression, task, { name, timezone })`. */
export interface NodeCron {
  schedule(
    expression: string,
    task: (context?: unknown) => unknown,
    options?: { name?: string; timezone?: string; [option: string]: unknown },
  ): unknown;
}

/** `node-schedule`: `scheduleJob(name, crontab, callback)`. */
export interface NodeSchedule {
  scheduleJob(
    nameOrRule: unknown,
    ruleOrCallback: unknown,
    callback?: (...args: unknown[]) => unknown,
  ): unknown;
}

const CRON_ONLY_STRINGS = 'Automatic instrumentation of CronJob only supports crontab string';
const NODE_CRON_NEEDS_NAME =
  'Missing "name" for scheduled job. A name is required for Probara check-in monitoring.';
const NODE_SCHEDULE_NEEDS_NAME_AND_CRONTAB =
  "Automatic instrumentation of 'node-schedule' requires the first parameter of 'scheduleJob' to be a job name string and the second parameter to be a crontab string";

/** The schedule of a monitor as the library runs `expression`, when a monitor can read it. */
export function monitorConfigOf(
  expression: unknown,
  timezone: unknown,
  dialect: CronDialect,
  readsAlike: (expression: string) => boolean = () => true,
): MonitorConfig | undefined {
  return typeof expression === 'string' && readsAlike(expression)
    ? cronMonitorConfig(expression, timezone, dialect)
    : undefined;
}

const checkingIn = new WeakSet<object>();

/** Whether `task` checks in by itself, so that nothing else checks in for it. */
export const isMonitored = (task: object): boolean => checkingIn.has(task);

function checksIn<T extends object>(task: T): T {
  checkingIn.add(task);
  return task;
}

function capturedAndRethrown(mechanismType: string): (error: unknown) => never {
  return (error) => {
    captureException(error, { mechanism: { type: mechanismType, handled: false } });
    throw error;
  };
}

/**
 * Wraps the `cron` library's `CronJob` class: every job built from it, with `new` or
 * `CronJob.from`, is the monitor `monitorSlug`. Only one job per slug, and its `cronTime` must
 * be a crontab string.
 */
export function instrumentCron<T>(lib: T & CronJobConstructor, monitorSlug: string): T {
  let scheduled = false;
  const claim = (cronTime: unknown): string => {
    if (typeof cronTime !== 'string') throw new Error(CRON_ONLY_STRINGS);
    if (scheduled) throw new Error(`A job named '${monitorSlug}' has already been scheduled`);
    scheduled = true;
    return cronTime;
  };
  const monitored = (onTick: Tick, config: MonitorConfig | undefined): Tick =>
    checksIn(function monitoredTick(this: unknown, context: unknown, onComplete?: unknown) {
      return withMonitor(
        monitorSlug,
        async () => {
          await Promise.resolve()
            .then(() => onTick.call(this, context, onComplete))
            .catch(capturedAndRethrown('auto.function.cron.instrumentCron'));
        },
        config,
      );
    });
  const configFor = (cronTime: string, timeZone: unknown, utcOffset: unknown) =>
    utcOffset === null || utcOffset === undefined
      ? monitorConfigOf(cronTime, timeZone, 'cron')
      : undefined;

  return new Proxy(lib, {
    construct(target, args: unknown[]) {
      const [cronTime, onTick, onComplete, start, timeZone, ...rest] = args;
      const crontab = claim(cronTime);
      const config = configFor(crontab, timeZone, args[7]);
      return Reflect.construct(target, [
        crontab,
        monitored(onTick as Tick, config),
        onComplete,
        start,
        timeZone,
        ...rest,
      ]) as object;
    },
    get(target, property, receiver) {
      if (property !== 'from') return Reflect.get(target, property, receiver) as unknown;
      return (params: CronJobParams) => {
        const crontab = claim(params.cronTime);
        const config = configFor(crontab, params.timeZone, params.utcOffset);
        return target.from({ ...params, onTick: monitored(params.onTick as Tick, config) });
      };
    },
  });
}

/**
 * Wraps `node-cron`: every task `schedule` creates is the monitor its `name` option names, which
 * is required. `isolateTrace` runs each run in a new trace.
 */
export function instrumentNodeCron<T>(
  lib: Partial<NodeCron> & T,
  options: Pick<MonitorConfig, 'isolateTrace'> = {},
): T {
  return new Proxy(lib, {
    get(target, property, receiver) {
      const original = Reflect.get(target, property, receiver) as unknown;
      if (property !== 'schedule' || typeof original !== 'function') return original;
      const schedule = original as NodeCron['schedule'];
      return function monitoredSchedule(
        this: unknown,
        expression: string,
        task: (context?: unknown) => unknown,
        taskOptions?: Parameters<NodeCron['schedule']>[2],
      ) {
        const name = taskOptions?.name;
        if (typeof name !== 'string' || name === '') throw new Error(NODE_CRON_NEEDS_NAME);
        const schedule5 = monitorConfigOf(
          expression,
          taskOptions?.timezone,
          'node-cron',
          readsLikeNodeCron3,
        );
        const config = schedule5 === undefined ? undefined : { ...schedule5, ...options };
        const monitoredTask = (context?: unknown): Promise<unknown> => {
          const run = () =>
            withMonitor(
              name,
              async () =>
                Promise.resolve()
                  .then(() => task(context))
                  .catch(capturedAndRethrown('auto.function.node-cron.instrumentNodeCron')),
              config,
            );
          if (config !== undefined || options.isolateTrace !== true) return run();
          return withScope((scope) => {
            scope.setPropagationContext(newPropagationContext());
            return run();
          });
        };
        return schedule.call(this, expression, checksIn(monitoredTask), taskOptions);
      };
    },
  });
}

/**
 * Wraps `node-schedule`: `scheduleJob(name, crontab, callback)` is the monitor `name`, read in
 * the time zone of the process. Other forms of `scheduleJob` are refused.
 */
export function instrumentNodeSchedule<T>(lib: T & NodeSchedule): T {
  return new Proxy(lib, {
    get(target, property, receiver) {
      const original = Reflect.get(target, property, receiver) as unknown;
      if (property !== 'scheduleJob' || typeof original !== 'function') return original;
      const scheduleJob = original as NodeSchedule['scheduleJob'];
      return function monitoredScheduleJob(
        this: unknown,
        nameOrRule: unknown,
        ruleOrCallback: unknown,
        callback?: (...args: unknown[]) => unknown,
      ) {
        if (
          typeof nameOrRule !== 'string' ||
          typeof ruleOrCallback !== 'string' ||
          typeof callback !== 'function'
        ) {
          throw new Error(NODE_SCHEDULE_NEEDS_NAME_AND_CRONTAB);
        }
        const config = monitorConfigOf(ruleOrCallback, undefined, 'cron-parser');
        const monitoredCallback = (...args: unknown[]): Promise<void> =>
          withMonitor(
            nameOrRule,
            async () => {
              await callback(...args);
            },
            config,
          );
        return scheduleJob.call(this, nameOrRule, ruleOrCallback, checksIn(monitoredCallback));
      };
    },
  });
}

/** Cron monitoring for the `cron`, `node-cron` and `node-schedule` libraries. */
export const cron = { instrumentCron, instrumentNodeCron, instrumentNodeSchedule };
