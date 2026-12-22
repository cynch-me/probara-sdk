/** What Nest runs outside of requests: scheduled methods, listeners of events and processors of jobs. */
import { startSpan, type Attributes, type Client } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { isTraced, traceJob, type Job } from './bullmq.js';
import {
  captureFrameworkError,
  onFailure,
  traceStep,
  type FrameworkErrorOptions,
} from './framework.js';
import { attempt } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';
import { currentRun, runJob } from './schedules.js';

type Fail = (error: unknown, mechanism: string) => void;

const nameOfMethod = (instance: unknown, method: string): string =>
  `${attempt(() => (instance as object).constructor.name) ?? '<anonymous>'}.${method}`;

/** Nest logs the error of a scheduled method and goes on: this is the last to see it. */
function traceSchedule(client: Client, fail: Fail): () => void {
  const origin = 'auto.function.nestjs.schedule';
  return onCall('nest.schedule', (original, self, args) => {
    const [method, instance] = args as [AnyFunction, unknown];
    const traced = function (this: unknown, ...given: unknown[]): unknown {
      const run = (): unknown => Reflect.apply(method, this, given);
      if (currentClient() !== client) return run();
      const name = nameOfMethod(instance, method.name);
      const outer = currentRun();
      const failing = (): unknown =>
        onFailure(run, (error) => {
          if (outer !== undefined) outer.failed = true;
          fail(error, origin);
        });
      if (outer === undefined)
        return runJob(client, { name, origin, capturesErrors: false }, failing);
      const attributes = { 'sentry.origin': origin };
      return traceStep(client, { name, op: 'function', attributes }, failing);
    };
    return Reflect.apply(original, self, [traced, instance]);
  });
}

interface EventSubscribers {
  metadataAccessor?: { getEventHandlerMetadata(method: unknown): { event: unknown }[] | undefined };
}

function eventsOf(loader: EventSubscribers, method: unknown): string {
  const handled = loader.metadataAccessor?.getEventHandlerMetadata(method) ?? [];
  return handled.map(({ event }) => [event].flat().map(String).join('.')).join('|');
}

function traceEvents(client: Client, fail: Fail): () => void {
  const origin = 'auto.event.nestjs';
  return onCall('nest.event', (original, self, args) => {
    const [instance, key, ...rest] = args as [Record<string, AnyFunction>, string, ...unknown[]];
    const method = instance[key];
    if (currentClient() !== client || method === undefined) {
      return Reflect.apply(original, self, args);
    }
    const attributes: Attributes = {
      'sentry.origin': origin,
      'code.function.name': nameOfMethod(instance, key),
    };
    const events = attempt(() => eventsOf(self as EventSubscribers, method)) ?? key;
    const listener = {
      [key]: (...given: unknown[]) =>
        startSpan({ name: `event ${events}`, op: 'event.nestjs', attributes }, () =>
          onFailure(
            () => Reflect.apply(method, instance, given),
            (error) => {
              fail(error, origin);
            },
          ),
        ),
    };
    return Reflect.apply(original, self, [listener, key, ...rest]);
  });
}

/** The worker of BullMQ marks a job as failed and says nothing: this is the last to see its error. */
function traceProcessors(client: Client, fail: Fail): () => void {
  const origin = 'auto.queue.nestjs.bullmq';
  return onCall('nest.processor', (original, self, args) => {
    const [process] = args as [AnyFunction];
    const traced = (job: Job, ...rest: unknown[]): unknown => {
      const run = (): unknown => Reflect.apply(process, undefined, [job, ...rest]);
      if (currentClient() !== client) return run();
      const failing = (): unknown =>
        onFailure(run, (error) => {
          fail(error, origin);
        });
      return isTraced(job) ? failing() : traceJob(client, origin, job.queueName, job, failing);
    };
    return Reflect.apply(original, self, [traced]);
  });
}

export function traceNestJobs(client: Client, options: FrameworkErrorOptions): (() => void)[] {
  const fail: Fail = (error, mechanism) => {
    captureFrameworkError(client, 'nest', error, { ...options, mechanism });
  };
  return [traceSchedule(client, fail), traceEvents(client, fail), traceProcessors(client, fail)];
}
