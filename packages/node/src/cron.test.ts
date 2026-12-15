import { CronJob } from 'cron';
import * as nodeCron from 'node-cron';
import * as nodeSchedule from 'node-schedule';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startIngest, type FakeIngest } from '../test/ingest.js';
import * as Probara from './index.js';

let ingest: FakeIngest;
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
  ingest = await startIngest();
  Probara.init({
    dsn: ingest.dsn,
    onUncaughtException: 'keep-alive',
    onUnhandledRejection: 'warn',
  });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await Probara.close(1000);
  await ingest.close();
});

function checkIns(): Record<string, unknown>[] {
  return ingest.received.flatMap((entry) =>
    entry.items
      .filter((item) => item.header['type'] === 'check_in')
      .map((item) => JSON.parse(item.payload.toString('utf8')) as Record<string, unknown>),
  );
}

async function checkInsAfterRun(count: number): Promise<Record<string, unknown>[]> {
  await vi.waitFor(async () => {
    await Probara.flush(500);
    expect(checkIns()).toHaveLength(count);
  });
  return checkIns();
}

describe('cron.instrumentCron', () => {
  it('sends in_progress with the crontab and time zone, then ok, for each tick of a new CronJob', async () => {
    const MonitoredJob = Probara.cron.instrumentCron(CronJob, 'cron-report');
    const ticks: string[] = [];
    const job = new MonitoredJob(
      '0 30 9 * * mon-fri',
      () => {
        ticks.push('tick');
      },
      null,
      false,
      'America/New_York',
    );
    cleanups.push(() => job.stop());

    await job.fireOnTick();
    const [started, finished] = await checkInsAfterRun(2);

    expect(ticks).toEqual(['tick']);
    expect(started).toMatchObject({
      monitor_slug: 'cron-report',
      status: 'in_progress',
      monitor_config: {
        schedule: { type: 'crontab', value: '30 9 * * 1-5' },
        timezone: 'America/New_York',
      },
    });
    expect(finished).toMatchObject({ check_in_id: started?.['check_in_id'], status: 'ok' });
  });

  it('monitors CronJob.from, sends error and captures the error of a failing tick', async () => {
    const MonitoredJob = Probara.cron.instrumentCron(CronJob, 'cron-from');
    const job = MonitoredJob.from({
      cronTime: '@hourly',
      onTick: () => {
        throw new Error('tick failed');
      },
      timeZone: 'UTC',
    });
    cleanups.push(() => job.stop());

    await job.fireOnTick().catch(() => undefined);
    const [started, finished] = await checkInsAfterRun(2);

    expect(started?.['monitor_config']).toEqual({
      schedule: { type: 'crontab', value: '0 * * * *' },
      timezone: 'UTC',
    });
    expect(finished?.['status']).toBe('error');
    expect(ingest.events()[0]?.exception?.values.at(-1)).toMatchObject({
      value: 'tick failed',
      mechanism: { type: 'auto.function.cron.instrumentCron', handled: false },
    });
  });

  it('sends no monitor config for a utcOffset or an expression a monitor reads otherwise', async () => {
    const MonitoredJob = Probara.cron.instrumentCron(CronJob, 'cron-offset');
    const job = MonitoredJob.from({
      cronTime: '0 9 * * *',
      onTick: () => undefined,
      utcOffset: 120,
    });
    cleanups.push(() => job.stop());

    await job.fireOnTick();
    const sent = await checkInsAfterRun(2);

    expect(sent[0]).not.toHaveProperty('monitor_config');
  });

  it('refuses a Date as cronTime, and a second job with the same slug', () => {
    const MonitoredJob = Probara.cron.instrumentCron(CronJob, 'cron-once');

    expect(() => new MonitoredJob(new Date(), () => undefined)).toThrow(
      'Automatic instrumentation of CronJob only supports crontab string',
    );
    const job = new MonitoredJob('* * * * *', () => undefined);
    cleanups.push(() => job.stop());
    expect(() => MonitoredJob.from({ cronTime: '* * * * *', onTick: () => undefined })).toThrow(
      "A job named 'cron-once' has already been scheduled",
    );
  });
});

describe('cron.instrumentNodeCron', () => {
  it('monitors a named task with its schedule and time zone', async () => {
    const cron = Probara.cron.instrumentNodeCron(nodeCron);
    const task = cron.schedule('*/5 * * * *', () => undefined, {
      name: 'node-cron-sync',
      timezone: 'Europe/Madrid',
    });
    cleanups.push(() => task.destroy());

    await task.execute();
    const [started, finished] = await checkInsAfterRun(2);

    expect(started).toMatchObject({
      monitor_slug: 'node-cron-sync',
      status: 'in_progress',
      monitor_config: {
        schedule: { type: 'crontab', value: '*/5 * * * *' },
        timezone: 'Europe/Madrid',
      },
    });
    expect(finished).toMatchObject({ check_in_id: started?.['check_in_id'], status: 'ok' });
  });

  it('captures the error a task throws, as node-cron swallows it, and sends error', async () => {
    const cron = Probara.cron.instrumentNodeCron(nodeCron);
    const task = cron.schedule(
      '0 9 * * *',
      () => {
        throw new Error('task failed');
      },
      { name: 'node-cron-fail', timezone: 'UTC' },
    );
    cleanups.push(() => task.destroy());

    await task.execute().catch(() => undefined);
    const sent = await checkInsAfterRun(2);

    expect(sent.map((payload) => payload['status'])).toEqual(['in_progress', 'error']);
    expect(ingest.events()[0]?.exception?.values.at(-1)).toMatchObject({
      value: 'task failed',
      mechanism: { type: 'auto.function.node-cron.instrumentNodeCron', handled: false },
    });
  });

  it('sends no monitor config for a step node-cron 3 reads otherwise', async () => {
    const cron = Probara.cron.instrumentNodeCron(nodeCron);
    const task = cron.schedule('0 9 */2 * *', () => undefined, { name: 'node-cron-step' });
    cleanups.push(() => task.destroy());

    await task.execute();
    const sent = await checkInsAfterRun(2);

    expect(sent[0]).not.toHaveProperty('monitor_config');
  });

  it('requires a name', () => {
    const cron = Probara.cron.instrumentNodeCron(nodeCron);

    expect(() => cron.schedule('* * * * *', () => undefined)).toThrow(
      'Missing "name" for scheduled job. A name is required for Probara check-in monitoring.',
    );
  });
});

describe('cron.instrumentNodeSchedule', () => {
  it('monitors a job named by its first argument, in the time zone of the process', async () => {
    const schedule = Probara.cron.instrumentNodeSchedule(nodeSchedule);
    const job = schedule.scheduleJob('node-schedule-job', '0 9 * * 5L', () => undefined);
    cleanups.push(() => job.cancel());

    job.invoke();
    const [started, finished] = await checkInsAfterRun(2);

    expect(started).toMatchObject({
      monitor_slug: 'node-schedule-job',
      status: 'in_progress',
      monitor_config: {
        schedule: { type: 'crontab', value: '0 9 * * 5L' },
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    expect(finished).toMatchObject({ check_in_id: started?.['check_in_id'], status: 'ok' });
  });

  it('refuses a job without a name and a crontab string', () => {
    const schedule = Probara.cron.instrumentNodeSchedule(nodeSchedule);

    expect(() => schedule.scheduleJob('* * * * *', () => undefined)).toThrow(
      "Automatic instrumentation of 'node-schedule' requires the first parameter of 'scheduleJob' to be a job name string and the second parameter to be a crontab string",
    );
  });
});
