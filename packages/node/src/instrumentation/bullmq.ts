/** Jobs added and processed with BullMQ. */
import type { Attributes, Client, Integration, RecordingSpan } from '@probara/error-core';
import { callSpan, followPromise, stopAll } from './calls.js';
import { instrumentation } from './lifecycle.js';
import { onCall } from './load.js';
import { handleMessage, messageCall, textOf, withTrace } from './messaging.js';

interface JobOptions {
  telemetry?: { metadata?: unknown; omitContext?: boolean };
}

interface NewJob {
  name: unknown;
  opts?: JobOptions;
}

export interface Job extends NewJob {
  id?: unknown;
  queueName?: unknown;
  timestamp?: unknown;
  attemptsMade?: unknown;
}

function addCall(queue: unknown, attributes: Attributes) {
  return messageCall(
    {
      system: 'bullmq',
      origin: 'auto.queue.bullmq.producer',
      name: String((queue as { name: unknown }).name),
      attributes,
    },
    'publish',
    'add',
  );
}

/** The options of a job with the trace in them, where BullMQ keeps that of any telemetry. */
function carrying(
  client: Client,
  options: JobOptions | undefined,
  span: RecordingSpan | undefined,
): JobOptions | undefined {
  const { telemetry } = options ?? {};
  if (telemetry?.omitContext === true || telemetry?.metadata !== undefined) return options;
  const carrier = withTrace(client, undefined, span);
  if (Object.keys(carrier).length === 0) return options;
  return { ...options, telemetry: { ...telemetry, metadata: JSON.stringify(carrier) } };
}

function traceAdd(client: Client): (() => void)[] {
  return [
    onCall('bullmq.add', (original, self, [name, data, options, ...rest]) => {
      const span = callSpan(client, () =>
        addCall(self, { 'messaging.bullmq.job.name': textOf(name) }),
      );
      const carried = carrying(client, options as JobOptions | undefined, span);
      const run = () => Reflect.apply(original, self, [name, data, carried, ...rest]);
      if (span === undefined) return run();
      return followPromise(client, span, run, (added, job) => {
        added.setAttributes({ 'messaging.message.id': textOf((job as Job | undefined)?.id) });
      });
    }),
    onCall('bullmq.addBulk', (original, self, args) => {
      const [jobs] = args;
      if (!Array.isArray(jobs)) return Reflect.apply(original, self, args);
      const span = callSpan(client, () =>
        addCall(self, { 'messaging.batch.message_count': jobs.length }),
      );
      const carried = (jobs as NewJob[]).map((job) => ({
        ...job,
        opts: carrying(client, job.opts, span),
      }));
      const run = () => Reflect.apply(original, self, [carried]);
      return span === undefined ? run() : followPromise(client, span, run);
    }),
  ];
}

/** The headers in the options of a job; other telemetry may keep something else there. */
function headersOf({ opts }: Job): Record<string, unknown> | undefined {
  const metadata = opts?.telemetry?.metadata;
  if (typeof metadata !== 'string') return undefined;
  try {
    const carrier: unknown = JSON.parse(metadata);
    return typeof carrier === 'object' && carrier !== null ? { ...carrier } : undefined;
  } catch {
    return undefined;
  }
}

function processCall(origin: string, queue: unknown, job: Job) {
  const addedAt = Number(job.timestamp);
  return messageCall(
    {
      system: 'bullmq',
      origin,
      name: String(queue),
      attributes: {
        'messaging.message.id': textOf(job.id),
        'messaging.bullmq.job.name': textOf(job.name),
        'messaging.message.retry.count': Number(job.attemptsMade ?? 0),
        'messaging.message.receive.latency':
          addedAt > 0 ? Math.max(Date.now() - addedAt, 0) : undefined,
      },
    },
    'process',
  );
}

const tracedJobs = new WeakSet<Job>();

/** Whether the job is being processed in a span already. */
export const isTraced = (job: Job): boolean => tracedJobs.has(job);

/** Processes a job in the trace of who added it. */
export function traceJob(
  client: Client,
  origin: string,
  queue: unknown,
  job: Job,
  run: () => unknown,
): unknown {
  return handleMessage(client, headersOf(job), () => processCall(origin, queue, job), run);
}

function traceProcess(client: Client): () => void {
  return onCall('bullmq.process', (original, self, args) => {
    const job = args[0] as Job;
    tracedJobs.add(job);
    const { name } = self as { name: unknown };
    return traceJob(client, 'auto.queue.bullmq.consumer', name, job, () =>
      Reflect.apply(original, self, args),
    );
  });
}

/**
 * Records the jobs added and processed with BullMQ, never their data, and hands the trace from one
 * to the other. Not on by default: add it to `integrations`.
 */
export function bullmqIntegration(): Integration {
  return instrumentation('BullMQ', (client) =>
    stopAll([...traceAdd(client), traceProcess(client)]),
  );
}
