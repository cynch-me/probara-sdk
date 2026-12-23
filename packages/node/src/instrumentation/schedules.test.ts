/** The runs of the jobs of cron, node-cron and node-schedule: a segment each, and check-ins. */
import '../register.js';
import { CronJob } from 'cron';
import nodeCron, { schedule } from 'node-cron';
import { scheduleJob } from 'node-schedule';
import nodeCron3 from 'nodecron3';
import { describe, expect, it, vi } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, checkInsSent, eventsSent, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
const NEVER = '0 0 1 1 *';
const work = () => {
  Probara.startSpan({ name: 'work', op: 'test' }, () => undefined);
};

describe('cron', () => {
  it('records each run in a trace of its own, and checks in those with a name', async () => {
    sdk.init({ integrations: [Probara.cronIntegration()] });
    const job = Probara.startSpan({ name: 'boot', op: 'test' }, () =>
      CronJob.from({
        cronTime: '0 30 9 * * 1-5',
        onTick: work,
        timeZone: 'America/New_York',
        name: 'nightly-report',
      }),
    );
    await job.fireOnTick();
    const unnamed = new CronJob('0 0 1 1 *', function tidy(this: unknown) {
      expect(this).toBe(unnamed);
    });
    await unnamed.fireOnTick();
    const spans = await segmentsSent(sdk.ingest, 3);
    expect(tree(spans)).toEqual([
      'test boot',
      'function nightly-report',
      '  test work',
      'function tidy',
    ]);
    const run = spans.find(({ name }) => name === 'nightly-report');
    expect(attribute(run, 'sentry.origin')).toBe('auto.function.cron');
    expect(run?.trace_id).not.toBe(spans.find(({ name }) => name === 'boot')?.trace_id);
    const checkIns = await checkInsSent(sdk.ingest, 2);
    expect(checkIns.map(({ status }) => status)).toEqual(['in_progress', 'ok']);
    expect(checkIns[0]).toMatchObject({
      monitor_slug: 'nightly-report',
      monitor_config: {
        schedule: { type: 'crontab', value: '30 9 * * 1-5' },
        timezone: 'America/New_York',
      },
      contexts: { trace: { trace_id: run?.trace_id } },
    });
  });

  it('sends the error of a run and hands it to the job as before', async () => {
    sdk.init({ integrations: [Probara.cronIntegration()] });
    const errorHandler = vi.fn();
    const failure = new Error('disk full');
    const job = CronJob.from({
      cronTime: NEVER,
      onTick: () => {
        throw failure;
      },
      name: 'backup',
      errorHandler,
    });
    await job.fireOnTick();
    expect(errorHandler).toHaveBeenCalledWith(failure);
    const checkIns = await checkInsSent(sdk.ingest, 2);
    expect(checkIns.map(({ status }) => status)).toEqual(['in_progress', 'error']);
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]?.mechanism).toMatchObject({
      type: 'auto.function.cron',
      handled: false,
    });
  });

  it('checks in once the runs of a class the app instrumented itself', async () => {
    sdk.init({ integrations: [Probara.cronIntegration()] });
    const Monitored = Probara.cron.instrumentCron(CronJob, 'by-hand');
    const job = Monitored.from({ cronTime: NEVER, onTick: work, name: 'automatic' });
    await job.fireOnTick();
    await segmentsSent(sdk.ingest);
    const checkIns = await checkInsSent(sdk.ingest, 2);
    expect(checkIns.map((checkIn) => checkIn['monitor_slug'])).toEqual(['by-hand', 'by-hand']);
  });

  it('records no run unless it is added', async () => {
    sdk.init();
    const job = CronJob.from({ cronTime: NEVER, onTick: work, name: 'nightly-report' });
    await job.fireOnTick();
    expect(tree(await segmentsSent(sdk.ingest))).toEqual(['test work']);
    expect(await checkInsSent(sdk.ingest, 0)).toEqual([]);
  });
});

describe('node-cron', () => {
  const runs = {
    'the function it exports': (task: () => unknown, name: string) => {
      const scheduled = schedule(NEVER, task, { name, timezone: 'Etc/UTC' });
      sdk.after(() => scheduled.destroy());
      return scheduled.execute();
    },
    'its default export': (task: () => unknown, name: string) => {
      const scheduled = nodeCron.createTask(NEVER, task, { name, timezone: 'Etc/UTC' });
      sdk.after(() => scheduled.destroy());
      return scheduled.execute();
    },
    'its version 3': (task: () => unknown, name: string) => {
      const scheduled = nodeCron3.schedule(NEVER, task, { name, timezone: 'Etc/UTC' });
      sdk.after(() => {
        scheduled.stop();
      });
      scheduled.now();
      return undefined;
    },
  };
  it.each(Object.entries(runs))('checks in the named tasks of %s', async (_label, run) => {
    sdk.init({ integrations: [Probara.nodeCronIntegration()] });
    await run(work, 'clean-up');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual(['function clean-up', '  test work']);
    const task = spans.find(({ name }) => name === 'clean-up');
    expect(attribute(task, 'sentry.origin')).toBe('auto.function.node-cron');
    const checkIns = await checkInsSent(sdk.ingest, 2);
    expect(checkIns.map(({ status }) => status)).toEqual(['in_progress', 'ok']);
    expect(checkIns[0]).toMatchObject({
      monitor_slug: 'clean-up',
      monitor_config: { schedule: { type: 'crontab', value: NEVER }, timezone: 'UTC' },
    });
  });
});

describe('node-schedule', () => {
  it('checks in the named jobs with a crontab, by the schedule they have now', async () => {
    sdk.init({ integrations: [Probara.nodeScheduleIntegration()] });
    const named = scheduleJob('invoices', { rule: NEVER, tz: 'Etc/UTC' }, work);
    const unnamed = scheduleJob(NEVER, work);
    const once = scheduleJob('once', new Date(Date.now() + 60_000), work);
    sdk.after(() => {
      for (const job of [named, unnamed, once]) job.cancel();
    });
    named.reschedule('30 2 * * *');
    named.invoke();
    unnamed.invoke();
    once.invoke();
    const spans = await segmentsSent(sdk.ingest, 3);
    expect(tree(spans)).toEqual([
      'function invoices',
      '  test work',
      'function work',
      '  test work',
      'function once',
      '  test work',
    ]);
    const checkIns = await checkInsSent(sdk.ingest, 2);
    expect(checkIns.map(({ monitor_slug: slug }) => slug)).toEqual(['invoices', 'invoices']);
    expect(checkIns[0]).toMatchObject({
      monitor_config: { schedule: { type: 'crontab', value: '30 2 * * *' } },
    });
  });
});
