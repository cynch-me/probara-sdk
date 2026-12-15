import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startIngest, type FakeIngest } from '../test/ingest.js';
import * as Probara from './index.js';

let ingest: FakeIngest;

beforeEach(async () => {
  ingest = await startIngest();
});

afterEach(async () => {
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

describe('cron monitoring check-ins', () => {
  it('posts captureCheckIn to the envelope endpoint with the release and environment of the options', async () => {
    Probara.init({
      dsn: ingest.dsn,
      release: 'jobs@1.0.0',
      environment: 'production',
      onUncaughtException: 'keep-alive',
    });

    const id = Probara.captureCheckIn(
      { monitorSlug: 'nightly', status: 'in_progress' },
      { schedule: { type: 'crontab', value: '0 3 * * *' }, timezone: 'UTC', maxRuntime: 30 },
    );
    Probara.captureCheckIn({ monitorSlug: 'nightly', status: 'ok', checkInId: id, duration: 4 });
    expect(await Probara.flush(2000)).toBe(true);

    expect(ingest.received[0]?.url.startsWith('/api/v1/public/errors/envelope')).toBe(true);
    expect(checkIns()).toEqual([
      expect.objectContaining({
        check_in_id: id,
        monitor_slug: 'nightly',
        status: 'in_progress',
        release: 'jobs@1.0.0',
        environment: 'production',
        monitor_config: {
          schedule: { type: 'crontab', value: '0 3 * * *' },
          timezone: 'UTC',
          max_runtime: 30,
        },
      }),
      expect.objectContaining({ check_in_id: id, status: 'ok', duration: 4 }),
    ]);
  });

  it('wraps an async job with withMonitor: in_progress, then ok with the same id and a duration', async () => {
    Probara.init({ dsn: ingest.dsn, onUncaughtException: 'keep-alive' });

    const value = await Probara.withMonitor('report', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return 'sent';
    });
    expect(await Probara.flush(2000)).toBe(true);

    expect(value).toBe('sent');
    const [started, finished] = checkIns();
    expect(started).toMatchObject({ monitor_slug: 'report', status: 'in_progress' });
    expect(finished).toMatchObject({
      check_in_id: started?.['check_in_id'],
      status: 'ok',
      duration: expect.any(Number) as number,
    });
    expect(finished?.['duration']).toBeGreaterThan(0);
  });

  it('sends error for a job that throws, and rethrows', async () => {
    Probara.init({ dsn: ingest.dsn, onUncaughtException: 'keep-alive' });

    await expect(
      Probara.withMonitor('failing', () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect(await Probara.flush(2000)).toBe(true);

    expect(checkIns().map((payload) => payload['status'])).toEqual(['in_progress', 'error']);
  });

  it('still runs the job and returns an id while the SDK is off', () => {
    expect(Probara.withMonitor('off', () => 7)).toBe(7);
    expect(Probara.captureCheckIn({ monitorSlug: 'off', status: 'ok' })).toMatch(/^[0-9a-f]{32}$/);
    expect(
      Probara.captureCheckIn({ monitorSlug: 'off', status: 'ok', checkInId: 'c'.repeat(32) }),
    ).toBe('c'.repeat(32));
    expect(ingest.received).toEqual([]);
  });
});
