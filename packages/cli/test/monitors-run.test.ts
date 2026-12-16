import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  startFakeProbara,
  type FakeEnvelope,
  type FakeProbara,
} from '@probara/test-support/fake-probara';
import { runCli } from './support/run-cli.js';
import type { StopSignals } from '../src/main.js';

let fake: FakeProbara;
let scratch: string;

beforeEach(async () => {
  fake = await startFakeProbara();
  scratch = mkdtempSync(join(tmpdir(), 'probara-monitors-'));
});

afterEach(async () => {
  await fake.close();
  rmSync(scratch, { recursive: true, force: true });
});

const dsnOf = (key = 'pek_cron') => fake.baseUrl.replace('://', `://${key}@`) + '/1';
const env = (extra: Record<string, string | undefined> = {}) => ({
  PROBARA_DSN: dsnOf(),
  ...extra,
});

/** A node command that waits `ms`, writes PROBARA_MONITOR_SLUG to `out`, then exits `code`. */
function job(code: number, ms = 0, out = join(scratch, 'slug.txt')): string[] {
  return [
    process.execPath,
    '-e',
    `setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(out)}, process.env.PROBARA_MONITOR_SLUG ?? ''); process.exit(${code}); }, ${ms});`,
  ];
}

function envelopes(): FakeEnvelope[] {
  return fake.requestsTo('errorEnvelope').map((request) => request.body as FakeEnvelope);
}

function checkIns(): Record<string, unknown>[] {
  return envelopes().flatMap((envelope) =>
    envelope.items.filter((item) => item.header['type'] === 'check_in').map((item) => item.payload),
  );
}

describe('probara monitors run', () => {
  it('sends in_progress with the monitor config, runs the command, then ok with its duration, and exits 0', async () => {
    const result = await runCli(
      [
        'monitors',
        'run',
        'nightly-backup',
        '-e',
        'staging',
        '--schedule',
        '0 3 * * *',
        '--check-in-margin',
        '5',
        '--max-runtime',
        '60',
        '--timezone',
        'Europe/Madrid',
        '--failure-issue-threshold',
        '2',
        '--recovery-threshold',
        '3',
        '--',
        ...job(0, 200),
      ],
      { env: env(), cwd: scratch },
    );

    expect(result).toMatchObject({ exitCode: 0, stdout: '' });
    const [started, finished] = checkIns();
    expect(started).toEqual({
      check_in_id: expect.stringMatching(/^[0-9a-f]{32}$/) as string,
      monitor_slug: 'nightly-backup',
      status: 'in_progress',
      environment: 'staging',
      monitor_config: {
        schedule: { type: 'crontab', value: '0 3 * * *' },
        checkin_margin: 5,
        max_runtime: 60,
        timezone: 'Europe/Madrid',
        failure_issue_threshold: 2,
        recovery_threshold: 3,
      },
    });
    expect(finished).toMatchObject({
      check_in_id: started?.['check_in_id'],
      monitor_slug: 'nightly-backup',
      status: 'ok',
      environment: 'staging',
    });
    expect(finished?.['duration']).toBeGreaterThanOrEqual(0.2);
    expect(finished).not.toHaveProperty('monitor_config');
    const [request] = fake.requestsTo('errorEnvelope');
    expect(request?.headers['probara-error-key']).toBe('pek_cron');
    expect(request?.path).toBe('/api/v1/public/errors/envelope');
    expect(envelopes()[0]?.header['sdk']).toMatchObject({ name: 'probara.cli' });
    expect(readFileSync(join(scratch, 'slug.txt'), 'utf8')).toBe('nightly-backup');
  });

  it('sends error and exits with the exit code of a failing command, in production unless given', async () => {
    const result = await runCli(['monitors', 'run', 'import', '--', ...job(3)], {
      env: env(),
      cwd: scratch,
    });

    expect(result.exitCode).toBe(3);
    expect(checkIns().map((payload) => [payload['status'], payload['environment']])).toEqual([
      ['in_progress', 'production'],
      ['error', 'production'],
    ]);
    expect(checkIns()[0]).not.toHaveProperty('monitor_config');
  });

  it('takes an interval schedule and the DSN from --dsn', async () => {
    const result = await runCli(
      [
        'monitors',
        'run',
        'cleanup',
        '--interval',
        '6 hour',
        '--dsn',
        dsnOf('pek_flag'),
        '--',
        ...job(0),
      ],
      { env: {}, cwd: scratch },
    );

    expect(result.exitCode).toBe(0);
    expect(checkIns()[0]?.['monitor_config']).toEqual({
      schedule: { type: 'interval', value: 6, unit: 'hour' },
    });
    expect(fake.requestsTo('errorEnvelope')[0]?.headers['probara-error-key']).toBe('pek_flag');
  });

  it('ends the command on SIGTERM, sends error, and exits 128 plus the signal number', async () => {
    let stop: (signal: string) => void = () => undefined;
    const stopSignals: StopSignals = (listener) => {
      stop = listener;
      return () => {
        stop = () => undefined;
      };
    };
    const running = runCli(['monitors', 'run', 'long', '--', ...job(0, 30_000)], {
      env: env(),
      cwd: scratch,
      stopSignals,
    });
    await expect.poll(() => checkIns().length).toBe(1);
    stop('SIGTERM');

    expect((await running).exitCode).toBe(143);
    expect(checkIns().map((payload) => payload['status'])).toEqual(['in_progress', 'error']);
  });

  it('exits 127 for a command it cannot start, after an error check-in', async () => {
    const result = await runCli(
      ['monitors', 'run', 'missing', '--', join(scratch, 'no-such-command')],
      { env: env(), cwd: scratch },
    );

    expect(result.exitCode).toBe(127);
    expect(result.stderr).toContain('Could not start');
    expect(checkIns().map((payload) => payload['status'])).toEqual(['in_progress', 'error']);
  });

  it('runs the command and keeps its exit code when the check-ins cannot be sent', async () => {
    fake.fail('errorEnvelope', { status: 503 }, { times: 99 });

    const result = await runCli(['monitors', 'run', 'unreachable', '--', ...job(4)], {
      env: env(),
      cwd: scratch,
    });

    expect(result.exitCode).toBe(4);
    expect(result.stderr).toContain(
      'Could not send the in_progress check-in of monitor unreachable',
    );
    expect(readFileSync(join(scratch, 'slug.txt'), 'utf8')).toBe('unreachable');
  });

  it('runs the command without check-ins when PROBARA_ENABLED is false', async () => {
    const result = await runCli(['monitors', 'run', 'off', '--', ...job(5)], {
      env: env({ PROBARA_ENABLED: 'false' }),
      cwd: scratch,
    });

    expect(result.exitCode).toBe(5);
    expect(fake.requestsTo('errorEnvelope')).toEqual([]);
  });

  it.each([
    [['monitors', 'run', '--', 'true'], 'Give the monitor slug'],
    [['monitors', 'run', 'job'], 'Give the command to run after --'],
    [
      ['monitors', 'run', 'job', '--max-runtime', '10', '--', 'true'],
      '--max-runtime needs --schedule or --interval',
    ],
    [
      ['monitors', 'run', 'job', '-s', '* * * * *', '--interval', '1 day', '--', 'true'],
      '--schedule and --interval cannot be given together',
    ],
    [
      ['monitors', 'run', 'job', '--interval', 'daily', '--', 'true'],
      '--interval takes a count and a unit',
    ],
    [['monitors', 'run', 'job', 'extra', '--', 'true'], 'Unexpected argument "extra"'],
  ])('is a usage error (2) for %j, and runs nothing', async (args, message) => {
    const result = await runCli(args, { env: env(), cwd: scratch });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
    expect(fake.requestsTo('errorEnvelope')).toEqual([]);
  });

  it('is a usage error (2) without a DSN, and runs nothing', async () => {
    const result = await runCli(['monitors', 'run', 'job', '--', ...job(0)], {
      env: {},
      cwd: scratch,
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('No DSN: pass --dsn or set PROBARA_DSN');
    expect(() => readFileSync(join(scratch, 'slug.txt'))).toThrow();
  });
});
