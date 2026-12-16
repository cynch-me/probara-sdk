import { describe, expect, it } from 'vitest';
import {
  createClient,
  parseRateLimits,
  type ClientOptions,
  type TransportResponse,
} from './index.js';

const DSN = 'https://pek_test@ingest.probara.test/';
const HEX_ID = /^[0-9a-f]{32}$/;

interface Sent {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: Record<string, unknown> }[];
}

function decode(body: Uint8Array): Sent {
  const lines = new TextDecoder().decode(body).split('\n');
  const [header = '{}', ...rest] = lines;
  const items: Sent['items'] = [];
  for (let index = 0; index + 1 < rest.length; index += 2) {
    items.push({
      header: JSON.parse(rest[index] ?? '{}') as Record<string, unknown>,
      payload: JSON.parse(rest[index + 1] ?? '{}') as Record<string, unknown>,
    });
  }
  return { header: JSON.parse(header) as Record<string, unknown>, items };
}

function setUp(
  options: Partial<ClientOptions> = {},
  respond: () => TransportResponse = () => ({ status: 200 }),
) {
  const sent: Sent[] = [];
  let now = 1_700_000_000_000;
  const client = createClient({
    dsn: DSN,
    platform: 'node',
    sdk: { name: 'probara.javascript.test', version: '1.2.3' },
    send: (body) => {
      sent.push(decode(body));
      return Promise.resolve(respond());
    },
    now: () => now,
    random: () => 0.5,
    ...options,
  });
  if (client === null) throw new Error('no client');
  const checkIns = () =>
    sent.flatMap((envelope) =>
      envelope.items
        .filter((item) => item.header['type'] === 'check_in')
        .map((item) => item.payload),
    );
  return {
    client,
    sent,
    checkIns,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('captureCheckIn', () => {
  it('sends a check_in item with the monitor slug, status, a new check_in_id, environment, release and trace', async () => {
    const { client, sent, checkIns } = setUp({ release: 'jobs@2.0.0', environment: 'staging' });

    const id = client.captureCheckIn({ monitorSlug: 'nightly-backup', status: 'in_progress' });
    await client.flush();

    expect(id).toMatch(HEX_ID);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.items.map((item) => item.header['type'])).toEqual(['check_in']);
    expect(sent[0]?.header).toMatchObject({
      sdk: { name: 'probara.javascript.test', version: '1.2.3' },
      sent_at: new Date(1_700_000_000_000).toISOString(),
      trace: {
        trace_id: client.traceContext().trace_id,
        public_key: 'pek_test',
        release: 'jobs@2.0.0',
        environment: 'staging',
      },
    });
    expect(checkIns()).toEqual([
      {
        check_in_id: id,
        monitor_slug: 'nightly-backup',
        status: 'in_progress',
        release: 'jobs@2.0.0',
        environment: 'staging',
        contexts: { trace: client.traceContext() },
      },
    ]);
  });

  it('keeps the check_in_id of the in_progress check-in it closes, with the duration in seconds', async () => {
    const { client, checkIns } = setUp();

    const id = client.captureCheckIn({ monitorSlug: 'import', status: 'in_progress' });
    const closed = client.captureCheckIn({
      monitorSlug: 'import',
      status: 'error',
      checkInId: id,
      duration: 12.5,
    });
    await client.flush();

    expect(closed).toBe(id);
    expect(checkIns()[1]).toMatchObject({
      check_in_id: id,
      monitor_slug: 'import',
      status: 'error',
      duration: 12.5,
    });
  });

  it('sends a heartbeat ok without an in_progress first, with its own id and no duration', async () => {
    const { client, checkIns } = setUp();

    const id = client.captureCheckIn({ monitorSlug: 'heartbeat', status: 'ok' });
    await client.flush();

    expect(checkIns()).toEqual([expect.objectContaining({ check_in_id: id, status: 'ok' })]);
    expect(checkIns()[0]).not.toHaveProperty('duration');
  });

  it('upserts the monitor with monitor_config in snake_case, leaving out what was not given and isolateTrace', async () => {
    const { client, checkIns } = setUp();

    client.captureCheckIn(
      { monitorSlug: 'reports', status: 'in_progress' },
      {
        schedule: { type: 'crontab', value: '0 9 * * 1-5' },
        checkinMargin: 5,
        maxRuntime: 60,
        timezone: 'Europe/Madrid',
        failureIssueThreshold: 2,
        recoveryThreshold: 3,
        isolateTrace: true,
      },
    );
    client.captureCheckIn(
      { monitorSlug: 'cleanup', status: 'ok' },
      { schedule: { type: 'interval', value: 6, unit: 'hour' } },
    );
    await client.flush();

    expect(checkIns()[0]?.['monitor_config']).toEqual({
      schedule: { type: 'crontab', value: '0 9 * * 1-5' },
      checkin_margin: 5,
      max_runtime: 60,
      timezone: 'Europe/Madrid',
      failure_issue_threshold: 2,
      recovery_threshold: 3,
    });
    expect(checkIns()[1]?.['monitor_config']).toEqual({
      schedule: { type: 'interval', value: 6, unit: 'hour' },
    });
  });

  it('carries the trace of the current scope', async () => {
    const { client, checkIns } = setUp();
    const trace = { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16) };

    client.withScope((scope) => {
      scope.setContext('trace', trace);
      client.captureCheckIn({ monitorSlug: 'traced', status: 'ok' });
    });
    await client.flush();

    expect(checkIns()[0]?.['contexts']).toEqual({ trace });
  });

  it('drops check-ins while the monitor category is rate limited, and counts them in the client report', async () => {
    const { client, sent, checkIns } = setUp({}, () => ({
      status: 429,
      rateLimits: '60:monitor:organization',
    }));

    client.captureCheckIn({ monitorSlug: 'limited', status: 'in_progress' });
    await client.flush();
    client.captureCheckIn({ monitorSlug: 'limited', status: 'ok' });
    client.captureMessage('errors still go out');
    await client.flush();
    client.sendClientReport();
    await client.flush();

    expect(checkIns().map((payload) => payload['status'])).toEqual(['in_progress']);
    expect(sent.map((envelope) => envelope.items[0]?.header['type'])).toEqual([
      'check_in',
      'event',
      'client_report',
    ]);
    expect(sent[2]?.items[0]?.payload['discarded_events']).toEqual([
      { reason: 'ratelimit_backoff', category: 'monitor', quantity: 1 },
    ]);
  });

  it('reads the monitor category of an X-Sentry-Rate-Limits header', () => {
    expect(parseRateLimits('30:monitor;error:organization', 1000)).toEqual({
      monitor: 31_000,
      error: 31_000,
    });
  });
});

describe('withMonitor', () => {
  it('sends in_progress with the config, runs the callback, then ok with the same id and its duration', async () => {
    const { client, checkIns, advance } = setUp();

    const result = client.withMonitor(
      'sync-job',
      () => {
        advance(1500);
        return 'done';
      },
      { schedule: { type: 'crontab', value: '*/5 * * * *' } },
    );
    await client.flush();

    expect(result).toBe('done');
    const [started, finished] = checkIns();
    expect(started).toMatchObject({
      monitor_slug: 'sync-job',
      status: 'in_progress',
      monitor_config: { schedule: { type: 'crontab', value: '*/5 * * * *' } },
    });
    expect(started).not.toHaveProperty('duration');
    expect(finished).toEqual(
      expect.objectContaining({
        check_in_id: started?.['check_in_id'],
        monitor_slug: 'sync-job',
        status: 'ok',
        duration: 1.5,
      }),
    );
    expect(finished).not.toHaveProperty('monitor_config');
  });

  it('sends error and rethrows when the callback throws', async () => {
    const { client, checkIns } = setUp();
    const failure = new Error('disk full');

    expect(() =>
      client.withMonitor('backup', () => {
        throw failure;
      }),
    ).toThrow(failure);
    await client.flush();

    expect(checkIns().map((payload) => payload['status'])).toEqual(['in_progress', 'error']);
    expect(checkIns()[1]?.['check_in_id']).toBe(checkIns()[0]?.['check_in_id']);
    expect(checkIns()[1]?.['duration']).toBe(0);
  });

  it('waits for an async callback: ok once it resolves, with its value', async () => {
    const { client, checkIns, advance } = setUp();
    let resolve: (value: number) => void = () => undefined;

    const result = client.withMonitor(
      'async-job',
      () =>
        new Promise<number>((done) => {
          resolve = done;
        }),
    );
    await Promise.resolve();
    expect(checkIns().map((payload) => payload['status'])).toEqual(['in_progress']);
    advance(2000);
    resolve(42);

    await expect(result).resolves.toBe(42);
    await client.flush();
    expect(checkIns().map((payload) => [payload['status'], payload['duration']])).toEqual([
      ['in_progress', undefined],
      ['ok', 2],
    ]);
  });

  it('sends error and rejects with the reason when an async callback rejects', async () => {
    const { client, checkIns } = setUp();
    const failure = new Error('timeout');

    await expect(client.withMonitor('async-fail', () => Promise.reject(failure))).rejects.toBe(
      failure,
    );
    await client.flush();

    expect(checkIns().map((payload) => payload['status'])).toEqual(['in_progress', 'error']);
  });

  it('gives the run a new trace with isolateTrace, and keeps the current one without it', async () => {
    const { client, checkIns } = setUp();
    const outer = client.traceContext().trace_id;

    client.withMonitor('kept', () => undefined);
    client.withMonitor('isolated', () => undefined, {
      schedule: { type: 'crontab', value: '* * * * *' },
      isolateTrace: true,
    });
    await client.flush();

    const traceOf = (index: number) =>
      (checkIns()[index]?.['contexts'] as { trace: { trace_id: string } }).trace.trace_id;
    expect(traceOf(0)).toBe(outer);
    expect(traceOf(1)).toBe(outer);
    expect(traceOf(2)).not.toBe(outer);
    expect(traceOf(3)).toBe(traceOf(2));
  });
});
