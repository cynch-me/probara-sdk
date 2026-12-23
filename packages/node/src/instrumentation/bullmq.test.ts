/** The spans of BullMQ, against a server that answers its scripts as Redis would. */
import { Queue, Worker, type Job } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startBull } from '../../test/servers/bull.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

async function open() {
  const server = await startBull();
  const connection = { host: '127.0.0.1', port: server.port, maxRetriesPerRequest: null };
  const queue = new Queue<{ to: string }>('mail', { connection });
  queue.on('error', () => undefined);
  const work = (handle: (job: Job<{ to: string }>) => Promise<unknown>) => {
    const worker = new Worker<{ to: string }>('mail', handle, { connection });
    worker.on('error', () => undefined);
    sdk.after(() => worker.close(true));
  };
  sdk.after(() => queue.close());
  sdk.after(() => {
    server.close();
  });
  return { queue, work };
}

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);
const own = (lines: string[]): string[] => lines.filter((line) => !line.includes('db'));

describe('bullmq', () => {
  it('hands the trace from who adds a job to who processes it, when added', async () => {
    sdk.init({ integrations: [Probara.bullmqIntegration()] });
    const { queue, work } = await open();
    const options = { attempts: 1 };
    const job = await inRequest(() => queue.add('welcome', { to: 'ada@example.com' }, options));
    expect(job.id).toBe('1');
    expect(options).toEqual({ attempts: 1 });
    const received = await new Promise<Job<{ to: string }>>((resolve) => {
      work((one) => {
        Probara.startSpan({ name: 'work', op: 'test' }, () => undefined);
        resolve(one);
        return Promise.resolve();
      });
    });
    expect(received.data).toEqual({ to: 'ada@example.com' });
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(own(tree(spans))).toEqual([
      'test request',
      '  queue.publish add mail',
      '    queue.process process mail',
      '      test work',
    ]);
    const add = spans.find(({ name }) => name === 'add mail');
    const process = spans.find(({ name }) => name === 'process mail');
    expect(attribute(add, 'sentry.origin')).toBe('auto.queue.bullmq.producer');
    expect(attribute(add, 'messaging.message.id')).toBe('1');
    expect(attribute(process, 'sentry.origin')).toBe('auto.queue.bullmq.consumer');
    expect(attribute(process, 'messaging.system')).toBe('bullmq');
    expect(attribute(process, 'messaging.message.id')).toBe('1');
    expect(attribute(process, 'messaging.bullmq.job.name')).toBe('welcome');
    expect(attribute(process, 'messaging.message.retry.count')).toBe(0);
    expect(attribute(process, 'messaging.message.receive.latency')).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(spans)).not.toContain('ada@example');
  });

  it('keeps a job without context when asked, and tells of one that failed', async () => {
    sdk.init({ integrations: [Probara.bullmqIntegration()] });
    const { queue, work } = await open();
    const [first] = await inRequest(() =>
      queue.addBulk([
        { name: 'welcome', data: { to: 'a' }, opts: { telemetry: { omitContext: true } } },
        { name: 'bye', data: { to: 'b' } },
      ]),
    );
    expect(first?.opts.telemetry?.metadata).toBeUndefined();
    work(() => Promise.reject(new Error('no such address')));
    const spans = await segmentsSent(sdk.ingest, 3);
    expect(own(tree(spans))).toEqual([
      'test request',
      '  queue.publish add mail',
      '    queue.process process mail',
      'queue.process process mail',
    ]);
    const handled = spans.filter(({ name }) => name === 'process mail');
    expect(handled.map(({ status }) => status)).toEqual(['error', 'error']);
  });

  it('records no job unless it is added', async () => {
    sdk.init();
    const { queue } = await open();
    const job = await inRequest(() => queue.add('welcome', { to: 'a' }));
    expect(job.opts.telemetry).toBeUndefined();
    expect(own(tree(await segmentsSent(sdk.ingest)))).toEqual(['test request']);
  });
});
