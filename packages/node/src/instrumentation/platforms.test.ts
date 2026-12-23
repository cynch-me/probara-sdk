/** What the process and the platform it runs on tell: worker threads, AWS Lambda and Vercel. */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, checkInsSent, eventsSent, getRaw, segmentsSent } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('worker threads', () => {
  it('sends the error that ended a worker, once, and leaves it to the app too', async () => {
    sdk.init();
    const worker = new Worker('setImmediate(() => { throw new TypeError("no seat") })', {
      eval: true,
    });
    const { threadId } = worker;
    const [error] = (await once(worker, 'error')) as [Error];
    expect(error.message).toBe('no seat');
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]?.exception?.values.at(-1)).toMatchObject({
      type: 'TypeError',
      value: 'no seat',
      mechanism: { type: 'auto.node.worker_threads', handled: false, data: { threadId } },
    });
  });
});

describe('AWS Lambda web functions', () => {
  const serve = () =>
    sdk.serve((request, response) => {
      Probara.captureException(
        new Error(`lost ${String(request.headers['lambda-web-request-id'])}`),
      );
      response.end('ok');
    });
  const headers = {
    'lambda-web-request-id': 'request-1',
    'lambda-web-endpoint-name': 'orders',
  };

  it('adds the request, the memory and the cold start to errors and requests', async () => {
    vi.stubEnv('AWS_LAMBDA_HTTP_ENDPOINT', 'http://127.0.0.1:9001');
    vi.stubEnv('AWS_LAMBDA_FUNCTION_MEMORY_SIZE', '256');
    vi.stubEnv('AWS_LAMBDA_INITIALIZATION_TYPE', 'on-demand');
    sdk.init();
    const origin = await serve();
    await getRaw(origin, { headers });
    await getRaw(origin, { headers: { ...headers, 'lambda-web-request-id': 'request-2' } });
    const [first, second] = await eventsSent(sdk.ingest, 2);
    expect(first?.contexts?.['aws.lambda']).toEqual({
      memory_size: 268_435_456,
      initialization_type: 'on-demand',
      cold_start: true,
      aws_request_id: 'request-1',
      endpoint_name: 'orders',
    });
    expect(second?.contexts?.['aws.lambda']).toMatchObject({
      cold_start: false,
      aws_request_id: 'request-2',
    });
    const [span] = await segmentsSent(sdk.ingest, 2);
    expect(attribute(span, 'faas.coldstart')).toBe(true);
    expect(attribute(span, 'faas.invocation_id')).toBe('request-1');
    expect(attribute(span, 'faas.max_memory')).toBe(268_435_456);
  });

  it('adds nothing elsewhere', async () => {
    sdk.init();
    await getRaw(await serve(), { headers });
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.contexts).not.toHaveProperty(['aws.lambda']);
  });
});

describe('Vercel crons', () => {
  const crons = [
    { path: '/api/clean', schedule: '0 3 * * *' },
    { path: '/api/mail?kind=weekly', schedule: '0 8 * * 1' },
    { path: '/api/mail?kind=daily', schedule: '0 8 * * *' },
  ];
  const serve = () =>
    sdk.serve((request, response) => {
      response.statusCode = request.url === '/api/mail?kind=daily' ? 500 : 200;
      response.end();
    });
  const agent = { headers: { 'user-agent': 'vercel-cron/1.0' } };

  it('checks in each run as the monitor of its path', async () => {
    sdk.init({ integrations: [Probara.vercelCronsIntegration({ crons })] });
    const origin = await serve();
    await getRaw(`${origin}/api/clean?attempt=1`, agent);
    await getRaw(`${origin}/api/mail?kind=daily`, agent);
    const checkIns = await checkInsSent(sdk.ingest, 4);
    expect(checkIns.map(({ monitor_slug, status }) => [monitor_slug, status])).toEqual([
      ['/api/clean', 'in_progress'],
      ['/api/clean', 'ok'],
      ['/api/mail?kind=daily', 'in_progress'],
      ['/api/mail?kind=daily', 'error'],
    ]);
    expect(checkIns[1]).toMatchObject({
      check_in_id: checkIns[0]?.['check_in_id'],
      duration: expect.any(Number) as number,
      monitor_config: { schedule: { type: 'crontab', value: '0 3 * * *' }, max_runtime: 720 },
    });
    const [span] = await segmentsSent(sdk.ingest, 2);
    expect(attribute(span, 'faas.cron')).toBe('0 3 * * *');
    expect(attribute(span, 'faas.trigger')).toBe('timer');
  });

  it('checks in without tracing, and not for other visitors or unknown paths', async () => {
    sdk.init({
      tracesSampleRate: undefined,
      integrations: [Probara.vercelCronsIntegration({ crons })],
    } as never);
    const origin = await serve();
    await getRaw(`${origin}/api/clean`);
    await getRaw(`${origin}/api/mail?kind=other`, agent);
    await getRaw(`${origin}/api/clean`, agent);
    expect(await checkInsSent(sdk.ingest, 2)).toHaveLength(2);
  });
});

describe('withIsolationScope', () => {
  it('keeps what is set inside from what runs outside', async () => {
    sdk.init();
    Probara.setTag('app', 'shop');
    const answer = await Probara.withIsolationScope(async (scope) => {
      scope.setTag('job', 'one');
      await Promise.resolve();
      Probara.setUser({ id: 'user-1' });
      Probara.captureException(new Error('inside'));
      return 'done';
    });
    expect(answer).toBe('done');
    Probara.captureException(new Error('outside'));
    const [inside, outside] = await eventsSent(sdk.ingest, 2);
    expect(inside).toMatchObject({ tags: { app: 'shop', job: 'one' }, user: { id: 'user-1' } });
    expect(outside?.tags).toEqual({ app: 'shop' });
    expect(outside?.user).toBeUndefined();
  });

  it('runs its callback while the SDK is off', () => {
    expect(Probara.withIsolationScope(() => 'ran')).toBe('ran');
  });
});
