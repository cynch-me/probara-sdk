import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import type {
  CloseRunResponse,
  CommitAttachmentsRequest,
  CommitAttachmentsResponse,
  CreateRunRequest,
  CreateRunResponse,
  CreateSnapBuildRequest,
  GherkinSyncRequest,
  GherkinSyncResponse,
  ReportRequest,
  ReportResponse,
  SnapBuild,
  StagedAttachment,
} from './api.js';
import {
  createClient,
  createIdempotencyKey,
  ProbaraApiError,
  ProbaraNetworkError,
  type ClientOptions,
} from './client.js';
import { IDEMPOTENCY_KEY_PATTERN } from './limits.js';
import type { Logger } from './logger.js';
import { VERSION } from './version.js';

const TOKEN = 'probara_live_S3CRETtoken';
const KEY = 'chunk-0f6a2c';
const NOW = Date.parse('2026-09-29T12:00:00.000Z');

const body: ReportRequest = {
  run: { name: 'Nightly', tags: ['nightly'] },
  results: [{ automationKey: 'e2e/login.spec.ts > logs in', title: 'logs in', status: 'passed' }],
  options: { close: true },
};

const recorded: ReportResponse = {
  upload: null,
  run: { ulid: '01J9Z3K4M5N6P7Q8R9S0T1V2W3', displayId: 'R-7', state: 'closed' },
  results: [
    {
      outcome: 'recorded',
      caseUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2W4',
      resultUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2W5',
    },
  ],
  summary: { recorded: 1, created: 0, unmatched: 0 },
};

function json(status: number, payload: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function created(): Response {
  return json(201, recorded);
}

function apiError(status: number, code: string, headers: Record<string, string> = {}): Response {
  return json(
    status,
    { error: { code, message: `${code} happened`, details: { at: 1 } } },
    headers,
  );
}

/** A fetch that never answers and rejects with the signal's reason once it aborts. */
function hanging(init: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason as Error);
    });
  });
}

type Step = Response | Error | ((init: RequestInit) => Promise<Response>);

function harness(steps: Step[], options: Partial<ClientOptions> = {}) {
  const calls: { url: string; init: RequestInit; headers: Headers; body: unknown }[] = [];
  const sleeps: number[] = [];
  const logs: string[] = [];
  const logger: Logger = {
    debug: (message) => logs.push(`debug: ${message}`),
    info: (message) => logs.push(`info: ${message}`),
    warn: (message) => logs.push(`warn: ${message}`),
    error: (message) => logs.push(`error: ${message}`),
  };
  const fakeFetch: typeof fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init, headers: new Headers(init.headers), body: init.body });
    const step = steps.shift();
    if (step === undefined) return Promise.reject(new Error('unexpected request'));
    if (step instanceof Error) return Promise.reject(step);
    if (typeof step === 'function') return step(init);
    return Promise.resolve(step);
  };
  const client = createClient({
    baseUrl: 'https://app.probara.test/',
    apiToken: TOKEN,
    fetch: fakeFetch,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0,
    now: () => NOW,
    logger,
    ...options,
  });
  const submit = (signal?: AbortSignal) =>
    client.submitReport('SHOP', body, {
      idempotencyKey: KEY,
      ...(signal === undefined ? {} : { signal }),
    });
  return { client, calls, sleeps, logs, submit };
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

describe('createClient', () => {
  it('posts the report with its headers and returns the recorded response', async () => {
    const { client, calls } = harness([created()], { clientName: 'probara-playwright/0.1.0' });
    const response = await client.submitReport('SHOP/web ui', body, { idempotencyKey: KEY });

    expect(response).toEqual(recorded);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe('https://app.probara.test/api/v1/projects/SHOP%2Fweb%20ui/reports');
    expect(call?.init.method).toBe('POST');
    expect(JSON.parse(call?.body as string)).toEqual(body);
    expect(Object.fromEntries(call?.headers ?? [])).toEqual({
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'idempotency-key': KEY,
      'user-agent': `probara-playwright/0.1.0 probara-core/${VERSION} node/${process.versions.node}`,
    });
  });

  it('sends a User-Agent without a client name when there is none', async () => {
    const { submit, calls } = harness([created()]);
    await submit();
    expect(calls[0]?.headers.get('user-agent')).toBe(
      `probara-core/${VERSION} node/${process.versions.node}`,
    );
  });

  it('rejects an invalid Idempotency-Key with a TypeError before sending', async () => {
    const { client, calls } = harness([created()]);
    for (const idempotencyKey of ['', 'has space', 'k'.repeat(256), 'clé']) {
      await expect(client.submitReport('SHOP', body, { idempotencyKey })).rejects.toThrow(
        TypeError,
      );
    }
    expect(calls).toHaveLength(0);
    await client.submitReport('SHOP', body, { idempotencyKey: 'k'.repeat(255) });
    expect(calls).toHaveLength(1);
  });

  it('rejects a token that cannot be sent in a header without echoing it', () => {
    const create = () =>
      createClient({ baseUrl: 'https://app.probara.test', apiToken: `${TOKEN}\n` });
    expect(create).toThrow(TypeError);
    expect(create).not.toThrow(TOKEN);
  });

  it('rejects maxRetries outside 0..10 and timeoutMs outside 1..600000 with a TypeError', () => {
    const create = (options: Partial<ClientOptions>) => () =>
      createClient({ baseUrl: 'https://app.probara.test', apiToken: TOKEN, ...options });
    for (const maxRetries of [-1, 1.5, 11, Number.NaN, '3' as unknown as number]) {
      expect(create({ maxRetries })).toThrow(TypeError);
    }
    for (const timeoutMs of [0, 1.5, 600_001, Number.POSITIVE_INFINITY]) {
      expect(create({ timeoutMs })).toThrow(TypeError);
    }
    for (const options of [
      { maxRetries: 0, timeoutMs: 1 },
      { maxRetries: 10, timeoutMs: 600_000 },
    ]) {
      expect(create(options)).not.toThrow();
    }
  });

  describe('retries', () => {
    it('waits Retry-After seconds after a 429 and resends with the same key', async () => {
      const { submit, calls, sleeps } = harness([
        apiError(429, 'too_many_requests', { 'retry-after': '2' }),
        created(),
      ]);
      await expect(submit()).resolves.toEqual(recorded);
      expect(sleeps).toEqual([2000]);
      expect(calls.map((call) => call.headers.get('idempotency-key'))).toEqual([KEY, KEY]);
      expect(calls.map((call) => call.body)).toEqual([JSON.stringify(body), JSON.stringify(body)]);
    });

    it('reads an HTTP-date Retry-After against the clock, capped at 120 s', async () => {
      const inFive = new Date(NOW + 5000).toUTCString();
      const { submit, sleeps } = harness([
        apiError(503, 'internal_error', { 'retry-after': inFive }),
        apiError(503, 'internal_error', { 'retry-after': '600' }),
        apiError(503, 'internal_error', { 'retry-after': new Date(NOW - 1000).toUTCString() }),
        created(),
      ]);
      await submit();
      expect(sleeps).toEqual([5000, 120_000, 0]);
    });

    it('reads a decimal Retry-After as seconds', async () => {
      const { submit, sleeps } = harness([
        apiError(503, 'internal_error', { 'retry-after': '1.5' }),
        apiError(503, 'internal_error', { 'retry-after': '0.25' }),
        created(),
      ]);
      await submit();
      expect(sleeps).toEqual([1500, 250]);
    });

    it('ends a wait between attempts as soon as the caller aborts', async () => {
      const controller = new AbortController();
      const reason = new Error('test run interrupted');
      let waits = 0;
      const { submit, calls } = harness(
        [apiError(503, 'internal_error', { 'retry-after': '120' }), created()],
        {
          // Resolves only once the wait is aborted: a sleep that ignored the signal would hang.
          sleep: (_ms, signal) =>
            new Promise((resolve) => {
              waits += 1;
              signal?.addEventListener(
                'abort',
                () => {
                  resolve();
                },
                { once: true },
              );
            }),
        },
      );
      const pending = submit(controller.signal);
      await vi.waitFor(() => {
        expect(waits).toBe(1);
      });
      controller.abort(reason);
      expect(await failureOf(pending)).toBe(reason);
      expect(calls).toHaveLength(1);
    });

    it('ends the default wait as soon as the caller aborts', async () => {
      const controller = new AbortController();
      const reason = new Error('test run interrupted');
      let calls = 0;
      const client = createClient({
        baseUrl: 'https://app.probara.test',
        apiToken: TOKEN,
        fetch: () => {
          calls += 1;
          return Promise.resolve(apiError(429, 'too_many_requests', { 'retry-after': '120' }));
        },
      });
      const pending = client.submitReport('SHOP', body, {
        idempotencyKey: KEY,
        signal: controller.signal,
      });
      await vi.waitFor(() => {
        expect(calls).toBe(1);
      });
      const abortedAt = performance.now();
      controller.abort(reason);
      expect(await failureOf(pending)).toBe(reason);
      expect(performance.now() - abortedAt).toBeLessThan(1000);
      expect(calls).toBe(1);
    });

    it('gives up after 5 attempts of 503 with an exponential backoff', async () => {
      const { submit, calls, sleeps } = harness(
        Array.from({ length: 5 }, () => apiError(503, 'internal_error')),
      );
      const error = await failureOf(submit());
      expect(error).toBeInstanceOf(ProbaraApiError);
      expect(error).toMatchObject({ status: 503, code: 'internal_error', retryable: true });
      expect(calls).toHaveLength(5);
      expect(sleeps).toEqual([1000, 2000, 4000, 8000]);
    });

    it('caps the backoff at 30 s and adds up to 20% jitter', async () => {
      const failures = () => Array.from({ length: 8 }, () => apiError(502, 'internal_error'));
      const low = harness(failures(), { maxRetries: 7, random: () => 0 });
      await failureOf(low.submit());
      expect(low.sleeps).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);

      const high = harness(failures(), { maxRetries: 7, random: () => 0.999 });
      await failureOf(high.submit());
      high.sleeps.forEach((ms, attempt) => {
        const base = low.sleeps[attempt] ?? 0;
        expect(ms).toBeGreaterThan(base * 1.19);
        expect(ms).toBeLessThanOrEqual(base * 1.2);
      });

      const half = harness(failures().slice(0, 2), { maxRetries: 1, random: () => 0.5 });
      await failureOf(half.submit());
      expect(half.sleeps).toEqual([1100]);
    });

    it('retries 408, 500, 502, 503 and 504', async () => {
      for (const status of [408, 500, 502, 503, 504]) {
        const { submit, calls } = harness([apiError(status, 'internal_error'), created()]);
        await expect(submit()).resolves.toEqual(recorded);
        expect(calls).toHaveLength(2);
      }
    });

    it('retries a 409 in-flight duplicate (with Retry-After) but not a plain 409', async () => {
      const inFlight = harness([apiError(409, 'conflict', { 'retry-after': '1' }), created()]);
      await expect(inFlight.submit()).resolves.toEqual(recorded);
      expect(inFlight.sleeps).toEqual([1000]);

      const conflict = harness([apiError(409, 'api_result_limit_exceeded'), created()]);
      const error = await failureOf(conflict.submit());
      expect(error).toMatchObject({
        status: 409,
        code: 'api_result_limit_exceeded',
        retryable: false,
      });
      expect(conflict.calls).toHaveLength(1);
    });

    it('never retries other client errors and keeps the parsed error body', async () => {
      const unprocessable = harness([apiError(422, 'validation_failed'), created()]);
      const error = await failureOf(unprocessable.submit());
      expect(error).toBeInstanceOf(ProbaraApiError);
      expect(error).toMatchObject({
        status: 422,
        code: 'validation_failed',
        details: { at: 1 },
        retryable: false,
      });
      expect(String(error)).toContain('validation_failed happened');
      expect(unprocessable.calls).toHaveLength(1);

      for (const status of [400, 401, 403, 404, 413, 415]) {
        const { submit, calls, sleeps } = harness([apiError(status, 'forbidden'), created()]);
        expect(await failureOf(submit())).toMatchObject({ status, retryable: false });
        expect(calls).toHaveLength(1);
        expect(sleeps).toEqual([]);
      }
    });

    it('stops at the first attempt with maxRetries 0', async () => {
      const { submit, calls } = harness([apiError(503, 'internal_error'), created()], {
        maxRetries: 0,
      });
      expect(await failureOf(submit())).toMatchObject({ status: 503, retryable: true });
      expect(calls).toHaveLength(1);
    });
  });

  describe('network failures', () => {
    it('retries a failed fetch', async () => {
      const { submit, calls, sleeps } = harness([new TypeError('fetch failed'), created()]);
      await expect(submit()).resolves.toEqual(recorded);
      expect(calls).toHaveLength(2);
      expect(sleeps).toEqual([1000]);
    });

    it('throws a ProbaraNetworkError describing the cause once retries are exhausted', async () => {
      const cause = new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      });
      const { submit, calls } = harness([cause, cause, cause], { maxRetries: 2 });
      const error = await failureOf(submit());
      expect(error).toBeInstanceOf(ProbaraNetworkError);
      expect((error as Error).cause).toMatchObject({
        name: 'TypeError',
        message: 'fetch failed',
        cause: { message: 'connect ECONNREFUSED', code: 'ECONNREFUSED' },
      });
      expect((error as Error).message).toContain('fetch failed');
      expect(calls).toHaveLength(3);
    });

    it('retries a 201 whose body could not be read', async () => {
      const broken = () =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new TypeError('terminated'));
              },
            }),
            { status: 201 },
          ),
        );
      const { submit, calls, sleeps } = harness([broken, created()]);
      await expect(submit()).resolves.toEqual(recorded);
      expect(calls).toHaveLength(2);
      expect(sleeps).toEqual([1000]);
    });

    it('times out a 201 whose body stalls, and retries it', async () => {
      /** A 201 whose body never arrives: it errors once the request signal aborts. */
      const stalled = (init: RequestInit) =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                init.signal?.addEventListener('abort', () => {
                  controller.error(init.signal?.reason);
                });
              },
            }),
            { status: 201 },
          ),
        );
      const retried = harness([stalled, created()], { timeoutMs: 5 });
      await expect(retried.submit()).resolves.toEqual(recorded);
      expect(retried.calls).toHaveLength(2);

      const exhausted = harness([stalled, stalled], { timeoutMs: 5, maxRetries: 1 });
      const error = await failureOf(exhausted.submit());
      expect(error).toBeInstanceOf(ProbaraNetworkError);
      expect((error as Error).message).toContain('timed out after 5 ms');

      const controller = new AbortController();
      const reason = new Error('test run interrupted');
      const aborted = harness([stalled, created()]);
      const pending = aborted.submit(controller.signal);
      await vi.waitFor(() => {
        expect(aborted.calls).toHaveLength(1);
      });
      controller.abort(reason);
      expect(await failureOf(pending)).toBe(reason);
      expect(aborted.calls).toHaveLength(1);
    });

    it('times out a stalled attempt and retries it', async () => {
      const { submit, calls } = harness([hanging, created()], { timeoutMs: 5 });
      await expect(submit()).resolves.toEqual(recorded);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.init.signal?.aborted).toBe(true);
    });

    it('reports a timeout once every attempt timed out', async () => {
      const { submit } = harness([hanging, hanging], { timeoutMs: 5, maxRetries: 1 });
      const error = await failureOf(submit());
      expect(error).toBeInstanceOf(ProbaraNetworkError);
      expect((error as Error).message).toContain('timed out after 5 ms');
    });

    it('never retries once the caller aborts', async () => {
      const controller = new AbortController();
      const { submit, calls, sleeps } = harness([hanging, created()]);
      const pending = submit(controller.signal);
      const reason = new Error('test run interrupted');
      controller.abort(reason);
      expect(await failureOf(pending)).toBe(reason);
      expect(calls).toHaveLength(1);
      expect(sleeps).toEqual([]);

      const aborted = harness([created()]);
      expect(await failureOf(aborted.submit(AbortSignal.abort(reason)))).toBe(reason);
      expect(aborted.calls).toHaveLength(0);
    });
  });

  describe('responses', () => {
    it('names an error without a JSON body after its status', async () => {
      const { submit } = harness([
        new Response('<html>Bad Gateway</html>', {
          status: 400,
          headers: { 'content-type': 'text/html' },
        }),
      ]);
      expect(await failureOf(submit())).toMatchObject({ status: 400, code: 'http_400' });
    });

    it('rejects a 201 whose body is not a report response', async () => {
      for (const response of [
        new Response('not json', { status: 201 }),
        json(201, { run: { ulid: 'x' } }),
        json(201, null),
      ]) {
        const { submit, calls } = harness([response, created()]);
        expect(await failureOf(submit())).toMatchObject({
          status: 201,
          code: 'invalid_response',
          retryable: false,
        });
        expect(calls).toHaveLength(1);
      }
    });

    it('marks an error replayed from the idempotency store', async () => {
      const replayed = harness([
        apiError(422, 'validation_failed', { 'idempotency-replayed': 'true' }),
      ]);
      expect(await failureOf(replayed.submit())).toMatchObject({ replayed: true });
      const fresh = harness([apiError(422, 'validation_failed')]);
      expect(await failureOf(fresh.submit())).not.toHaveProperty('replayed');
    });
  });

  describe('closeRun', () => {
    const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2X9';
    const closedRun = {
      ulid: RUN,
      displayId: 'R-7',
      state: 'closed',
      closedAt: 1_790_000_000_000,
    } as unknown as CloseRunResponse;
    const close = (client: ReturnType<typeof harness>['client'], signal?: AbortSignal) =>
      client.closeRun(RUN, { idempotencyKey: KEY, ...(signal === undefined ? {} : { signal }) });

    it('posts an empty JSON body to the close route of the run and returns the closed run', async () => {
      const { client, calls } = harness([json(200, closedRun)], {
        clientName: 'probara-cli/0.1.0',
      });
      await expect(
        client.closeRun('01J9Z3K4M5N6P7Q8R9S0T1V2X9/../x', { idempotencyKey: KEY }),
      ).resolves.toEqual(closedRun);

      const [call] = calls;
      expect(call?.url).toBe(
        'https://app.probara.test/api/v1/runs/01J9Z3K4M5N6P7Q8R9S0T1V2X9%2F..%2Fx/close',
      );
      expect(call?.init.method).toBe('POST');
      expect(call?.body).toBe('{}');
      expect(Object.fromEntries(call?.headers ?? [])).toEqual({
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
        'idempotency-key': KEY,
        'user-agent': `probara-cli/0.1.0 probara-core/${VERSION} node/${process.versions.node}`,
      });
    });

    it('waits Retry-After after a 429 and resends with the same key', async () => {
      const { client, calls, sleeps, logs } = harness([
        apiError(429, 'too_many_requests', { 'retry-after': '3' }),
        new TypeError('fetch failed'),
        json(200, closedRun),
      ]);
      await expect(close(client)).resolves.toEqual(closedRun);
      expect(calls.map((call) => call.headers.get('idempotency-key'))).toEqual([KEY, KEY, KEY]);
      expect(calls.map((call) => call.url)).toEqual(Array(3).fill(calls[0]?.url));
      expect(sleeps).toEqual([3000, 2000]);
      expect(logs).toContainEqual(
        'warn: Close request attempt 1 of 5 got 429; retrying in 3000 ms',
      );
    });

    it('throws the API error of a closed or unknown run without retrying it', async () => {
      const conflict = harness([apiError(409, 'conflict'), json(200, closedRun)]);
      expect(await failureOf(close(conflict.client))).toMatchObject({
        status: 409,
        code: 'conflict',
        retryable: false,
      });
      expect(conflict.calls).toHaveLength(1);

      const missing = harness([apiError(404, 'not_found')]);
      const error = await failureOf(close(missing.client));
      expect(error).toBeInstanceOf(ProbaraApiError);
      expect(error).toMatchObject({ status: 404, code: 'not_found' });
    });

    it('rejects a 200 whose body is not a run', async () => {
      const open = { ...closedRun, state: 'open' };
      for (const response of [json(200, { ulid: RUN }), json(200, [closedRun]), json(200, open)]) {
        const { client } = harness([response]);
        expect(await failureOf(close(client))).toMatchObject({
          status: 200,
          code: 'invalid_response',
        });
      }
    });

    it('describes the close in a network error once retries are exhausted', async () => {
      const { client } = harness([new TypeError('fetch failed')], { maxRetries: 0 });
      const error = await failureOf(close(client));
      expect(error).toBeInstanceOf(ProbaraNetworkError);
      expect((error as Error).message).toBe(
        'Could not send the close request after 1 attempts: the last one failed: fetch failed',
      );
    });

    it('rejects an invalid Idempotency-Key and honours an aborted signal before sending', async () => {
      const { client, calls } = harness([json(200, closedRun)]);
      await expect(client.closeRun(RUN, { idempotencyKey: 'has space' })).rejects.toThrow(
        TypeError,
      );
      const reason = new Error('stopped');
      expect(await failureOf(close(client, AbortSignal.abort(reason)))).toBe(reason);
      expect(calls).toHaveLength(0);
    });
  });

  describe('listRunCaseKeys', () => {
    const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2X9';
    const page = {
      items: [
        { caseDisplayId: 'PRB-1', automationKey: 'cart.test.ts > pays' },
        { caseDisplayId: 'PRB-2', automationKey: null },
      ],
      nextCursor: '01J9Z3K4M5N6P7Q8R9S0T1V2W3',
    };

    it('gets one page of the case keys of a run, with its limit and cursor, without a body or an idempotency key', async () => {
      const { client, calls } = harness([json(200, page), json(200, page)], {
        clientName: 'probara-jest-reporter/0.1.0',
      });
      await expect(client.listRunCaseKeys(`${RUN}/x`, { limit: 200 })).resolves.toEqual(page);
      await client.listRunCaseKeys(RUN, { limit: 50, cursor: page.nextCursor });

      expect(calls.map((call) => call.url)).toEqual([
        `https://app.probara.test/api/v1/runs/${RUN}%2Fx/case-keys?limit=200`,
        `https://app.probara.test/api/v1/runs/${RUN}/case-keys?limit=50&cursor=${page.nextCursor}`,
      ]);
      expect(calls[0]?.init.method).toBe('GET');
      expect(calls[0]?.body).toBeUndefined();
      expect(Object.fromEntries(calls[0]?.headers ?? [])).toEqual({
        authorization: `Bearer ${TOKEN}`,
        accept: 'application/json',
        'user-agent': `probara-jest-reporter/0.1.0 probara-core/${VERSION} node/${process.versions.node}`,
      });
    });

    it('retries a 429, a network error and a 503, then returns the page', async () => {
      const { client, calls, sleeps, logs } = harness([
        apiError(429, 'too_many_requests', { 'retry-after': '2' }),
        new TypeError('fetch failed'),
        apiError(503, 'internal_error'),
        json(200, page),
      ]);
      await expect(client.listRunCaseKeys(RUN)).resolves.toEqual(page);
      expect(calls).toHaveLength(4);
      expect(sleeps).toEqual([2000, 2000, 4000]);
      expect(logs).toContainEqual(
        'warn: Run case keys request attempt 1 of 5 got 429; retrying in 2000 ms',
      );
    });

    it('throws the 404 of an unknown run without retrying, and rejects a 200 that is not a page', async () => {
      const missing = harness([apiError(404, 'not_found'), json(200, page)]);
      expect(await failureOf(missing.client.listRunCaseKeys(RUN))).toMatchObject({
        status: 404,
        code: 'not_found',
      });
      expect(missing.calls).toHaveLength(1);
      for (const wrong of [
        { items: [{ caseDisplayId: 'PRB-1' }], nextCursor: null },
        { items: [], nextCursor: 3 },
        { items: {} },
      ]) {
        const { client } = harness([json(200, wrong)]);
        expect(await failureOf(client.listRunCaseKeys(RUN))).toMatchObject({
          status: 200,
          code: 'invalid_response',
        });
      }
    });
  });

  describe('createRun', () => {
    const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2X9';
    const request: CreateRunRequest = {
      name: 'Nightly',
      tags: ['nightly'],
      source: { branch: 'main', commit: 'abc1234' },
    };
    const createdRun = {
      ulid: RUN,
      displayId: 'R-12',
      name: 'Nightly',
      state: 'open',
    } as unknown as CreateRunResponse;
    const create = (client: ReturnType<typeof harness>['client']) =>
      client.createRun('SHOP', request, { idempotencyKey: KEY });

    it('posts the run as JSON to the runs route of the project and returns the created run', async () => {
      const { client, calls } = harness([json(201, createdRun)], {
        clientName: 'probara-cli/0.1.0',
      });
      await expect(
        client.createRun('SHOP/../x', request, { idempotencyKey: KEY }),
      ).resolves.toEqual(createdRun);

      const [call] = calls;
      expect(call?.url).toBe('https://app.probara.test/api/v1/projects/SHOP%2F..%2Fx/runs');
      expect(call?.init.method).toBe('POST');
      expect(JSON.parse(call?.body as string)).toEqual(request);
      expect(Object.fromEntries(call?.headers ?? [])).toEqual({
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
        'idempotency-key': KEY,
        'user-agent': `probara-cli/0.1.0 probara-core/${VERSION} node/${process.versions.node}`,
      });
    });

    it('retries a 429, a network error and a 503 under the same key, then returns the run', async () => {
      const { client, calls, sleeps, logs } = harness([
        apiError(429, 'too_many_requests', { 'retry-after': '3' }),
        new TypeError('fetch failed'),
        apiError(503, 'unavailable'),
        json(201, createdRun),
      ]);
      await expect(create(client)).resolves.toEqual(createdRun);
      expect(calls.map((call) => call.headers.get('idempotency-key'))).toEqual([
        KEY,
        KEY,
        KEY,
        KEY,
      ]);
      expect(sleeps).toEqual([3000, 2000, 4000]);
      expect(logs).toContainEqual('warn: Run creation attempt 1 of 5 got 429; retrying in 3000 ms');
    });

    it('throws the API error of a refused run without retrying it', async () => {
      const { client, calls } = harness([
        apiError(422, 'validation_failed'),
        json(201, createdRun),
      ]);
      const error = await failureOf(create(client));
      expect(error).toBeInstanceOf(ProbaraApiError);
      expect(error).toMatchObject({ status: 422, code: 'validation_failed', retryable: false });
      expect(calls).toHaveLength(1);
    });

    it('rejects a 201 whose body is not a run', async () => {
      for (const response of [
        json(201, { ulid: RUN }),
        json(201, [createdRun]),
        json(201, { ...createdRun, state: 'archived' }),
      ]) {
        const { client } = harness([response]);
        const error = await failureOf(create(client));
        expect(error).toMatchObject({ status: 201, code: 'invalid_response' });
        expect((error as Error).message).toBe(
          'Probara answered 201 with a body that is not a created run',
        );
      }
    });

    it('describes the run creation in a network error once retries are exhausted', async () => {
      const { client } = harness([new TypeError('fetch failed')], { maxRetries: 0 });
      const error = await failureOf(create(client));
      expect(error).toBeInstanceOf(ProbaraNetworkError);
      expect((error as Error).message).toBe(
        'Could not send the run creation after 1 attempts: the last one failed: fetch failed',
      );
    });
  });

  describe('syncGherkin', () => {
    const request: GherkinSyncRequest = {
      scope: ['features/**/*.feature'],
      features: [
        {
          path: 'features/checkout/pay.feature',
          name: 'Checkout',
          tags: ['checkout'],
          scenarios: [
            {
              automationKey: 'features/checkout/pay.feature > Checkout > Pay by card',
              name: 'Pay by card',
              line: 9,
              tags: ['smoke'],
              steps: [{ keyword: 'Given', text: 'a cart with a book' }],
            },
          ],
        },
      ],
    };
    const synced: GherkinSyncResponse = {
      dryRun: false,
      summary: { created: 1, updated: 0, moved: 0, restored: 0, archived: 0, unchanged: 0 },
      cases: [
        {
          action: 'created',
          automationKey: 'features/checkout/pay.feature > Checkout > Pay by card',
          previousAutomationKey: null,
          caseUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2X9',
          caseDisplayId: 'SHOP-41',
          path: 'features/checkout/pay.feature',
          line: 9,
        },
      ],
    };
    const sync = (client: ReturnType<typeof harness>['client']) =>
      client.syncGherkin('SHOP', request, { idempotencyKey: KEY });

    it('posts the sync as JSON to the gherkin-sync route of the project and returns the answer', async () => {
      const { client, calls } = harness([json(200, synced)], { clientName: 'probara-cli/0.1.0' });
      await expect(
        client.syncGherkin('SHOP/../x', request, { idempotencyKey: KEY }),
      ).resolves.toEqual(synced);

      const [call] = calls;
      expect(call?.url).toBe('https://app.probara.test/api/v1/projects/SHOP%2F..%2Fx/gherkin-sync');
      expect(call?.init.method).toBe('POST');
      expect(JSON.parse(call?.body as string)).toEqual(request);
      expect(Object.fromEntries(call?.headers ?? [])).toEqual({
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
        'idempotency-key': KEY,
        'user-agent': `probara-cli/0.1.0 probara-core/${VERSION} node/${process.versions.node}`,
      });
    });

    it('retries a 429 and a 503 under the same key, then returns the answer', async () => {
      const { client, calls, sleeps, logs } = harness([
        apiError(429, 'too_many_requests', { 'retry-after': '3' }),
        apiError(503, 'unavailable'),
        json(200, synced),
      ]);
      await expect(sync(client)).resolves.toEqual(synced);
      expect(calls.map((call) => call.headers.get('idempotency-key'))).toEqual([KEY, KEY, KEY]);
      expect(sleeps).toEqual([3000, 2000]);
      expect(logs).toContainEqual('warn: Gherkin sync attempt 1 of 5 got 429; retrying in 3000 ms');
    });

    it('throws the API error of a refused sync without retrying it', async () => {
      const { client, calls } = harness([apiError(422, 'validation_failed'), json(200, synced)]);
      const error = await failureOf(sync(client));
      expect(error).toBeInstanceOf(ProbaraApiError);
      expect(error).toMatchObject({ status: 422, code: 'validation_failed', retryable: false });
      expect(calls).toHaveLength(1);
    });

    it('rejects a 200 whose body is not a sync answer', async () => {
      for (const response of [
        json(200, { summary: synced.summary }),
        json(200, { ...synced, cases: undefined }),
        json(200, { ...synced, summary: { created: 1 } }),
        json(200, [synced]),
      ]) {
        const { client } = harness([response]);
        const error = await failureOf(sync(client));
        expect(error).toMatchObject({ status: 200, code: 'invalid_response' });
        expect((error as Error).message).toBe(
          'Probara answered 200 with a body that is not a Gherkin sync answer',
        );
      }
    });

    it('describes the sync in a network error once retries are exhausted', async () => {
      const { client } = harness([new TypeError('fetch failed')], { maxRetries: 0 });
      const error = await failureOf(sync(client));
      expect(error).toBeInstanceOf(ProbaraNetworkError);
      expect((error as Error).message).toBe(
        'Could not send the Gherkin sync after 1 attempts: the last one failed: fetch failed',
      );
    });
  });

  describe('result attachments', () => {
    const RUN = '01J9Z3K4M5N6P7Q8R9S0T1V2X9';
    const RESULT = '01J9Z3K4M5N6P7Q8R9S0T1V2W5';
    const STAGE_URL = `https://app.probara.test/api/v1/runs/${RUN}/results/${RESULT}/attachments:stage`;
    const files = [
      {
        name: 'screenshot.png',
        content: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
      },
      { name: 'log.txt', content: new Blob(['hello'], { type: 'text/plain' }) },
    ];
    const ref = (index: number, name: string): StagedAttachment => ({
      ulid: `01J9Z3K4M5N6P7Q8R9S0T1V3A${index}`,
      objectKey: `staging/org/${index}`,
      mime: 'text/plain',
      byteSize: 5,
      originalFilename: name,
      disposition: 'attachment',
      thumbKey: null,
      width: null,
      height: null,
    });
    const staged = { attachments: [ref(0, 'screenshot.png'), ref(1, 'log.txt')] };

    async function partsOf(body: unknown) {
      expect(body).toBeInstanceOf(FormData);
      const parts = (body as FormData).getAll('file') as File[];
      return Promise.all(
        parts.map(async (part) => ({
          name: part.name,
          type: part.type,
          text: Buffer.from(await part.arrayBuffer()).toString('hex'),
        })),
      );
    }

    it('stages files as repeated multipart file parts, without an idempotency key', async () => {
      const { client, calls } = harness([json(200, staged)]);
      await expect(client.stageResultAttachments(RUN, RESULT, files)).resolves.toEqual(staged);

      const [call] = calls;
      expect(call?.url).toBe(STAGE_URL);
      expect(call?.init.method).toBe('POST');
      expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(call?.headers.get('accept')).toBe('application/json');
      // fetch writes the multipart Content-Type with its boundary.
      expect(call?.headers.has('content-type')).toBe(false);
      expect(call?.headers.has('idempotency-key')).toBe(false);
      expect(await partsOf(call?.body)).toEqual([
        { name: 'screenshot.png', type: 'image/png', text: '89504e47' },
        { name: 'log.txt', type: 'text/plain', text: Buffer.from('hello').toString('hex') },
      ]);
    });

    it('rebuilds the multipart body on every attempt of a retried stage', async () => {
      const { client, calls, sleeps } = harness([
        apiError(503, 'internal_error'),
        new TypeError('fetch failed'),
        json(200, staged),
      ]);
      await expect(client.stageResultAttachments(RUN, RESULT, files)).resolves.toEqual(staged);

      expect(calls).toHaveLength(3);
      expect(sleeps).toEqual([1000, 2000]);
      expect(new Set(calls.map((call) => call.body)).size).toBe(3);
      for (const call of calls) expect(await partsOf(call.body)).toHaveLength(2);
    });

    it('gives an upload at least 120 s per attempt, whatever timeoutMs', async () => {
      const slow = (init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve(json(200, staged));
          }, 40);
          init.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(init.signal?.reason as Error);
          });
        });
      const { client, calls } = harness([slow], { timeoutMs: 5 });
      await expect(client.stageResultAttachments(RUN, RESULT, files)).resolves.toEqual(staged);
      expect(calls).toHaveLength(1);

      // A report under the same timeoutMs gives up on the same delay.
      const report = harness([slow, slow], { timeoutMs: 5, maxRetries: 1 });
      expect(await failureOf(report.submit())).toBeInstanceOf(ProbaraNetworkError);
    });

    it('throws a 409 of a closed run without retrying, and rejects refs that do not answer the files', async () => {
      const closed = harness([apiError(409, 'conflict'), json(200, staged)]);
      expect(
        await failureOf(closed.client.stageResultAttachments(RUN, RESULT, files)),
      ).toMatchObject({
        status: 409,
        code: 'conflict',
        retryable: false,
      });
      expect(closed.calls).toHaveLength(1);

      for (const body of [{ attachments: [ref(0, 'a')] }, { attachments: 'no' }, [staged]]) {
        const { client } = harness([json(200, body)]);
        expect(await failureOf(client.stageResultAttachments(RUN, RESULT, files))).toMatchObject({
          status: 200,
          code: 'invalid_response',
        });
      }
    });

    it('commits the attachment list as JSON with a PATCH under one idempotency key', async () => {
      const body: CommitAttachmentsRequest = {
        attachments: staged.attachments.map((item, position) => ({ ...item, position })),
      };
      const committed: CommitAttachmentsResponse = {
        attachments: staged.attachments.map((item, position) => ({
          ...item,
          position,
          stepIndex: null,
        })),
      };
      const { client, calls } = harness([
        apiError(429, 'too_many_requests', { 'retry-after': '1' }),
        json(200, committed),
      ]);
      await expect(
        client.commitResultAttachments(RUN, RESULT, body, { idempotencyKey: KEY }),
      ).resolves.toEqual(committed);

      expect(calls.map((call) => call.url)).toEqual(
        Array(2).fill(`https://app.probara.test/api/v1/runs/${RUN}/results/${RESULT}/attachments`),
      );
      expect(calls.map((call) => call.init.method)).toEqual(['PATCH', 'PATCH']);
      expect(calls.map((call) => call.headers.get('idempotency-key'))).toEqual([KEY, KEY]);
      expect(calls[0]?.headers.get('content-type')).toBe('application/json');
      expect(JSON.parse(calls[0]?.body as string)).toEqual(body);

      const quota = harness([apiError(413, 'storage_quota_exceeded')]);
      expect(
        await failureOf(
          quota.client.commitResultAttachments(RUN, RESULT, body, { idempotencyKey: KEY }),
        ),
      ).toMatchObject({ status: 413, code: 'storage_quota_exceeded', retryable: false });
      const invalid = harness([json(200, { attachments: {} })]);
      expect(
        await failureOf(
          invalid.client.commitResultAttachments(RUN, RESULT, body, { idempotencyKey: KEY }),
        ),
      ).toMatchObject({ code: 'invalid_response' });
    });
  });

  it('logs each retry without the token, and keeps the token out of every error', async () => {
    const echo = json(503, {
      error: { code: 'internal_error', message: `bad header Bearer ${TOKEN}`, details: TOKEN },
    });
    const { submit, logs } = harness(
      [new TypeError(`fetch failed for ${TOKEN}`), apiError(429, 'too_many_requests'), echo],
      { maxRetries: 2 },
    );
    const error = await failureOf(submit());
    expect(error).toBeInstanceOf(ProbaraApiError);
    expect(logs.filter((line) => line.startsWith('warn: '))).toHaveLength(2);
    expect(logs.join('\n')).toContain('retrying in 1000 ms');
    for (const text of [...logs, (error as Error).message, String(error)]) {
      expect(text).not.toContain(TOKEN);
    }

    const network = harness([new TypeError(`connect ${TOKEN}`)], { maxRetries: 0 });
    const networkError = await failureOf(network.submit());
    expect(String(networkError)).not.toContain(TOKEN);
    expect(network.logs.join('\n')).not.toContain(TOKEN);
  });

  it('keeps the token out of the cause of a network error', async () => {
    const cause = new TypeError(`fetch failed for Bearer ${TOKEN}`, {
      cause: Object.assign(new Error(`bad header ${TOKEN}`), { code: 'UND_ERR_INVALID_ARG' }),
    });
    const { submit } = harness([cause], { maxRetries: 0 });
    const error = await failureOf(submit());
    expect(error).toBeInstanceOf(ProbaraNetworkError);
    expect(inspect(error, { depth: Number.POSITIVE_INFINITY })).not.toContain(TOKEN);
    expect((error as Error).cause).toMatchObject({
      name: 'TypeError',
      message: 'fetch failed for Bearer [redacted]',
      cause: { message: 'bad header [redacted]', code: 'UND_ERR_INVALID_ARG' },
    });
  });

  it('redacts the token from every string of the error details', async () => {
    const details = {
      header: `Bearer ${TOKEN}`,
      fields: [{ path: 'run.name', message: `echoes ${TOKEN}` }, 3, null],
      count: 2,
    };
    const { submit } = harness([
      json(422, { error: { code: 'validation_failed', message: 'invalid', details } }),
    ]);
    const error = await failureOf(submit());
    expect(error).toMatchObject({
      details: {
        header: 'Bearer [redacted]',
        fields: [{ path: 'run.name', message: 'echoes [redacted]' }, 3, null],
        count: 2,
      },
    });

    const flat = harness([
      json(422, { error: { code: 'validation_failed', message: 'invalid', details: TOKEN } }),
    ]);
    expect(await failureOf(flat.submit())).toMatchObject({ details: '[redacted]' });
  });
});

const VIS_ULID = '01KC0000000000000000000V15';
const LINK_ULID = '01KC0000000000000000000R1K';

const vis = {
  ulid: VIS_ULID,
  visNumber: 12,
  displayId: 'VIS-12',
  title: 'Checkout fails',
  kind: 'video',
  status: 'ready',
};

const link = {
  ulid: LINK_ULID,
  title: 'Support recordings',
  folderUlid: null,
  reference: 'TICKET-42',
  mode: 'reusable',
  expiresAt: null,
  microphone: false,
  status: 'active',
  url: 'https://app.probara.test/record/abc',
  creatorUlid: '01KC0000000000000000000001',
  submissionCount: 0,
  lastSubmissionAt: null,
  canEdit: true,
  revokedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

describe('Vis requests', () => {
  it('listVises sends only the filters given, in the query string, and returns the page', async () => {
    const page = { items: [vis], page: 2, pageSize: 10, total: 11 };
    const { client, calls } = harness([json(200, page), json(200, page)]);

    expect(
      await client.listVises({ kind: 'video', page: 2, pageSize: 10, q: 'check out' }),
    ).toEqual(page);
    await client.listVises();

    expect(calls.map((call) => [call.init.method, call.url])).toEqual([
      ['GET', 'https://app.probara.test/api/v1/vises?kind=video&page=2&pageSize=10&q=check+out'],
      ['GET', 'https://app.probara.test/api/v1/vises'],
    ]);
  });

  it('getVis, createVis and deleteVis call their routes with their keys', async () => {
    const { client, calls } = harness([
      json(200, vis),
      json(201, vis),
      new Response(null, { status: 204 }),
    ]);

    expect(await client.getVis(VIS_ULID)).toEqual(vis);
    expect(
      await client.createVis(
        { title: 'Checkout fails', kind: 'video', source: 'cli' },
        { idempotencyKey: KEY },
      ),
    ).toEqual(vis);
    await client.deleteVis(VIS_ULID, { idempotencyKey: KEY });

    expect(
      calls.map((call) => [call.init.method, call.url, call.headers.get('idempotency-key')]),
    ).toEqual([
      ['GET', `https://app.probara.test/api/v1/vises/${VIS_ULID}`, null],
      ['POST', 'https://app.probara.test/api/v1/vises', KEY],
      ['DELETE', `https://app.probara.test/api/v1/vises/${VIS_ULID}`, KEY],
    ]);
    expect(JSON.parse(calls[1]?.body as string)).toEqual({
      title: 'Checkout fails',
      kind: 'video',
      source: 'cli',
    });
  });
});

describe('Vis settings', () => {
  const settings = {
    defaultLinkSharing: 'members',
    retentionDays: 90,
    limits: { recordingMaxMinutes: 30, recordingLinksPerMonth: 9007199254740991 },
  };

  it("reads the organization's Vis settings with the plan's limits", async () => {
    const { client, calls } = harness([json(200, settings)]);

    expect(await client.getVisSettings()).toEqual(settings);
    expect([
      calls[0]?.init.method,
      calls[0]?.url,
      calls[0]?.headers.get('idempotency-key'),
    ]).toEqual(['GET', 'https://app.probara.test/api/v1/vis-settings', null]);
  });

  it('reads settings answered without limits, and rejects limits that are not whole numbers', async () => {
    const { defaultLinkSharing, retentionDays } = settings;
    const { client } = harness([
      json(200, { defaultLinkSharing, retentionDays: null }),
      json(200, { ...settings, limits: { recordingMaxMinutes: '30', recordingLinksPerMonth: 1 } }),
      json(200, { ...settings, limits: { recordingMaxMinutes: -1, recordingLinksPerMonth: 1 } }),
      json(200, { retentionDays }),
    ]);

    expect(await client.getVisSettings()).toEqual({ defaultLinkSharing, retentionDays: null });
    for (let index = 0; index < 3; index += 1) {
      const failure = await failureOf(client.getVisSettings());
      expect(failure).toBeInstanceOf(ProbaraApiError);
      expect((failure as ProbaraApiError).code).toBe('invalid_response');
    }
  });
});

describe('Vis recording links', () => {
  const base = 'https://app.probara.test/api/v1/vis-recording-links';

  it('lists the links with only the filters given, and returns the page', async () => {
    const page = { items: [link], page: 1, pageSize: 50, total: 1 };
    const { client, calls } = harness([json(200, page), json(200, page)]);

    expect(await client.listVisRecordingLinks({ status: 'revoked', page: 3 })).toEqual(page);
    await client.listVisRecordingLinks();

    expect(calls.map((call) => [call.init.method, call.url])).toEqual([
      ['GET', `${base}?status=revoked&page=3`],
      ['GET', base],
    ]);
  });

  it('reads one link by its ULID', async () => {
    const { client, calls } = harness([json(200, link)]);

    expect(await client.getVisRecordingLink(LINK_ULID)).toEqual(link);
    expect(calls[0]?.url).toBe(`${base}/${LINK_ULID}`);
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('creates, changes and revokes a link under the idempotency key given', async () => {
    const revoked = { ...link, status: 'revoked', url: null, revokedAt: NOW };
    const { client, calls } = harness([json(201, link), json(200, link), json(200, revoked)]);
    const body = {
      title: 'Support recordings',
      reference: 'TICKET-42',
      mode: 'one_time' as const,
      expiresAt: NOW + 86_400_000,
      microphone: true,
    };

    expect(await client.createVisRecordingLink(body, { idempotencyKey: KEY })).toEqual(link);
    expect(
      await client.updateVisRecordingLink(
        LINK_ULID,
        { reference: null, folderUlid: null },
        { idempotencyKey: 'key-2' },
      ),
    ).toEqual(link);
    expect(await client.revokeVisRecordingLink(LINK_ULID, { idempotencyKey: 'key-3' })).toEqual(
      revoked,
    );

    expect(
      calls.map((call) => [call.init.method, call.url, call.headers.get('idempotency-key')]),
    ).toEqual([
      ['POST', base, KEY],
      ['PATCH', `${base}/${LINK_ULID}`, 'key-2'],
      ['POST', `${base}/${LINK_ULID}/revoke`, 'key-3'],
    ]);
    expect(calls.map((call) => JSON.parse(call.body as string) as unknown)).toEqual([
      body,
      { reference: null, folderUlid: null },
      {},
    ]);
  });

  it('deletes a link, answered 204', async () => {
    const { client, calls } = harness([new Response(null, { status: 204 })]);

    await expect(
      client.deleteVisRecordingLink(LINK_ULID, { idempotencyKey: KEY }),
    ).resolves.toBeUndefined();
    expect([
      calls[0]?.init.method,
      calls[0]?.url,
      calls[0]?.headers.get('idempotency-key'),
    ]).toEqual(['DELETE', `${base}/${LINK_ULID}`, KEY]);
  });

  it('rejects a success body that is not a link, and a refusal with its code', async () => {
    const { client } = harness([
      json(200, { ulid: LINK_ULID }),
      json(200, { items: [{ ulid: LINK_ULID }], page: 1, pageSize: 50, total: 1 }),
      apiError(409, 'vis_recording_link_limit_exceeded'),
    ]);

    const malformed = await failureOf(client.getVisRecordingLink(LINK_ULID));
    expect(malformed).toBeInstanceOf(ProbaraApiError);
    expect((malformed as ProbaraApiError).code).toBe('invalid_response');
    const page = await failureOf(client.listVisRecordingLinks());
    expect((page as ProbaraApiError).code).toBe('invalid_response');
    const refused = await failureOf(
      client.createVisRecordingLink({ title: 'Support' }, { idempotencyKey: KEY }),
    );
    expect(refused).toMatchObject({ status: 409, code: 'vis_recording_link_limit_exceeded' });
  });

  it('refuses an invalid idempotency key before sending anything', async () => {
    const { client, calls } = harness([]);

    for (const call of [
      () => client.createVisRecordingLink({ title: 'Support' }, { idempotencyKey: 'has space' }),
      () => client.updateVisRecordingLink(LINK_ULID, { title: 'x' }, { idempotencyKey: '' }),
      () => client.revokeVisRecordingLink(LINK_ULID, { idempotencyKey: 'clé' }),
      () => client.deleteVisRecordingLink(LINK_ULID, { idempotencyKey: '' }),
    ]) {
      await expect(call()).rejects.toThrow(TypeError);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('listResultStatuses', () => {
  const items = [
    {
      slug: 'known_issue',
      name: 'Known issue',
      outcome: 'none',
      icon: 'bug',
      color: 'amber',
      visible: true,
      builtIn: false,
    },
  ];
  const read = async (body: unknown) => {
    const urls: string[] = [];
    const client = createClient({
      baseUrl: 'https://app.probara.test',
      apiToken: 'probara_live_x',
      maxRetries: 0,
      fetch: (url, init) => {
        urls.push(`${init?.method ?? 'GET'} ${url as string}`);
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      },
    });
    return { urls, catalog: await client.listResultStatuses('SHOP') };
  };

  it('reads the statuses of the organization of a project', async () => {
    const { urls, catalog } = await read({ items });
    expect(urls).toEqual(['GET https://app.probara.test/api/v1/projects/SHOP/result-statuses']);
    expect(catalog.items).toEqual(items);
  });

  it('rejects an answer whose statuses have no outcome it knows', async () => {
    await expect(read({ items: [{ ...items[0], outcome: 'maybe' }] })).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});

describe('createIdempotencyKey', () => {
  it('returns a fresh valid key on each call', () => {
    const first = createIdempotencyKey();
    const second = createIdempotencyKey();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(first).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(second).not.toBe(first);
  });
});

describe('the Snap methods of the client', () => {
  const BUILD = '01J9Z3K4M5N6P7Q8R9S0T1V2B1';
  const BASE = '01J9Z3K4M5N6P7Q8R9S0T1V2B0';
  const SHARD = '01J9Z3K4M5N6P7Q8R9S0T1V2S1';
  const SHA = 'c'.repeat(64);
  const build: SnapBuild = {
    ulid: BUILD,
    number: 4,
    name: 'default',
    commit: 'a'.repeat(40),
    branch: 'feat/cart',
    baseBranch: 'main',
    pullRequestNumber: 17,
    ciNonce: null,
    jobStatus: 'pending',
    errorCode: null,
    type: null,
    conclusion: null,
    reviewStatus: null,
    base: { ulid: BASE, number: 3, commit: 'b'.repeat(40), branch: 'main' },
    shardTotal: null,
    shardsFinalized: 0,
    screenshotCount: 0,
    diffCounts: {
      pending: 0,
      added: 0,
      removed: 0,
      unchanged: 0,
      changed: 0,
      error: 0,
      skipped: 0,
      failure: 0,
      'retried-failure': 0,
    },
    runUlid: null,
    run: null,
    url: `https://app.probara.test/projects/SHOP/snap/${BUILD}`,
    repository: null,
    headCommit: null,
    commitDetails: null,
    baseBranchOrigin: null,
    diff: null,
    referenceBranch: null,
    referenceCommit: null,
    pullRequest: null,
    mergeQueuePullRequestNumbers: [],
    mergeQueueBaseBuildUlids: [],
    mode: 'ci',
    subset: false,
    ciProvider: null,
    ciRunId: null,
    ciRunAttempt: null,
    baselineVerdict: null,
    baselineEligibility: { eligible: false, reasons: ['incomplete'], onlyForBaseBranch: null },
    testReport: null,
    reusedShards: 0,
    tokenless: false,
    commentCount: 0,
    ignoredCount: 0,
    createdAt: 1,
    finalizedAt: null,
  };
  const builds = 'https://app.probara.test/api/v1/projects/SHOP/snap/builds';

  it('takes a skipped build, which has no shard to finalize', async () => {
    const answer = { build, shardUlid: null, missingFiles: [] };
    const { client } = harness([json(201, answer)]);
    const request = { commit: build.commit, branch: 'main', files: [], skipped: true };
    await expect(client.createSnapBuild('SHOP', request, { idempotencyKey: KEY })).resolves.toEqual(
      answer,
    );
  });

  it('reads the Snap settings of a project', async () => {
    const settings = {
      defaultBaseBranch: null,
      autoApprovedBranches: null,
      autoApprovalEnabled: true,
      effective: { defaultBaseBranch: 'main', autoApprovedBranches: 'main' },
    };
    const { client, calls } = harness([json(200, settings), json(200, { effective: {} })]);

    await expect(client.getSnapSettings('SHOP')).resolves.toEqual(settings);
    expect(calls[0]?.url).toBe('https://app.probara.test/api/v1/projects/SHOP/snap/settings');
    await expect(client.getSnapSettings('SHOP')).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('reads the build the next one is compared with, retried', async () => {
    const build = {
      ulid: BUILD,
      number: 4,
      url: 'https://app.probara.test/b',
      jobStatus: 'complete',
    };
    const { client, calls } = harness([apiError(503, 'internal_error'), json(200, build)]);

    await expect(
      client.getSnapReferenceBuild('SHOP', { name: 'web', branch: 'release/*', mode: 'ci' }),
    ).resolves.toEqual(build);
    expect(calls.map(({ url }) => url)).toEqual(
      Array(2).fill(
        'https://app.probara.test/api/v1/projects/SHOP/snap/reference-build?name=web&branch=release%2F*&mode=ci',
      ),
    );
  });

  it('lists the comparisons of a build and downloads its images as bytes, retried', async () => {
    const png = new Uint8Array([0x89, 0x50, 0xff, 0x00]);
    const image = () => new Response(png, { headers: { 'content-type': 'image/png' } });
    const page = { items: [{ ulid: 'D1' }], nextCursor: 'next' };
    const { client, calls } = harness([
      json(200, page),
      apiError(503, 'internal_error'),
      image(),
      image(),
      image(),
      apiError(403, 'forbidden'),
    ]);

    await expect(
      client.listSnapBuildDiffs('SHOP', BUILD, { status: 'changed', cursor: 'c 1' }),
    ).resolves.toEqual(page);
    await expect(client.getSnapScreenshotImage('SHOP', BUILD, 'S1')).resolves.toEqual(png);
    await expect(client.getSnapScreenshotFile('SHOP', BUILD, 'S2')).resolves.toEqual(png);
    await expect(client.getSnapDiffMask('SHOP', BUILD, 'D1')).resolves.toEqual(png);
    await expect(client.getSnapDiffMask('SHOP', BUILD, 'D1')).rejects.toMatchObject({
      status: 403,
      code: 'forbidden',
    });

    expect(calls.map(({ url }) => url)).toEqual([
      `${builds}/${BUILD}/diffs?status=changed&cursor=c+1`,
      `${builds}/${BUILD}/screenshots/S1/image`,
      `${builds}/${BUILD}/screenshots/S1/image`,
      `${builds}/${BUILD}/screenshots/S2/file`,
      `${builds}/${BUILD}/diffs/D1/mask`,
      `${builds}/${BUILD}/diffs/D1/mask`,
    ]);
  });

  it('creates a build with a JSON POST under one idempotency key, retried', async () => {
    const request: CreateSnapBuildRequest = {
      commit: build.commit,
      branch: 'feat/cart',
      files: [{ sha256: SHA }],
    };
    const answer = { build, shardUlid: SHARD, missingFiles: [SHA] };
    const { client, calls } = harness([apiError(503, 'internal_error'), json(201, answer)]);

    await expect(client.createSnapBuild('SHOP', request, { idempotencyKey: KEY })).resolves.toEqual(
      answer,
    );

    expect(calls.map((call) => [call.init.method, call.url])).toEqual([
      ['POST', builds],
      ['POST', builds],
    ]);
    expect(calls[1]?.headers.get('idempotency-key')).toBe(KEY);
    expect(calls[1]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(calls[1]?.body as string)).toEqual(request);
  });

  it('uploads a file as a raw image/png PUT named by its digest, retried without a key', async () => {
    const content = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const { client, calls } = harness([
      apiError(429, 'too_many_requests', { 'retry-after': '1' }),
      json(200, { sha256: SHA, stored: true }),
    ]);

    await expect(client.uploadSnapFile('SHOP', BUILD, SHA, content)).resolves.toEqual({
      sha256: SHA,
      stored: true,
    });

    expect(calls).toHaveLength(2);
    expect(calls[1]?.init.method).toBe('PUT');
    expect(calls[1]?.url).toBe(`${builds}/${BUILD}/files/${SHA}`);
    expect(calls[1]?.headers.get('content-type')).toBe('image/png');
    expect(calls[1]?.headers.has('idempotency-key')).toBe(false);
    expect(calls[1]?.body).toBe(content);
  });

  it('finalizes a shard, finalizes a build and reads a build', async () => {
    const screenshots = [{ name: 'home', sha256: SHA }];
    const { client, calls } = harness([
      json(200, build),
      json(200, build),
      json(200, build),
      json(200, build),
    ]);

    await expect(
      client.finalizeSnapShard('SHOP', BUILD, SHARD, { screenshots }, { idempotencyKey: KEY }),
    ).resolves.toEqual(build);
    await expect(client.finalizeSnapBuild('SHOP', BUILD, { idempotencyKey: KEY })).resolves.toEqual(
      build,
    );
    await expect(client.getSnapBuild('SHOP', BUILD)).resolves.toEqual(build);
    await expect(
      client.finalizeSnapBuildByNonce(
        'SHOP',
        { ciNonce: 'run-42', name: 'mobile' },
        { idempotencyKey: KEY },
      ),
    ).resolves.toEqual(build);

    expect(calls.map((call) => [call.init.method, call.url])).toEqual([
      ['POST', `${builds}/${BUILD}/shards/${SHARD}:finalize`],
      ['POST', `${builds}/${BUILD}:finalize`],
      ['GET', `${builds}/${BUILD}`],
      ['POST', `${builds}:finalize`],
    ]);
    expect(JSON.parse(calls[0]?.body as string)).toEqual({ screenshots });
    expect(JSON.parse(calls[3]?.body as string)).toEqual({ ciNonce: 'run-42', name: 'mobile' });
    expect(calls[3]?.headers.get('idempotency-key')).toBe(KEY);
  });

  it('fails on a 409 with the code and the details of the answer, and on a body that is no build', async () => {
    const refused = json(409, {
      error: { code: 'conflict', message: 'not held', details: { missingFiles: [SHA] } },
    });
    const { client } = harness([refused, json(200, { ulid: BUILD })]);
    const finalize = () =>
      client.finalizeSnapShard(
        'SHOP',
        BUILD,
        SHARD,
        { screenshots: [{ name: 'home', sha256: SHA }] },
        { idempotencyKey: KEY },
      );

    await expect(finalize()).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
      details: { missingFiles: [SHA] },
      retryable: false,
    });
    await expect(finalize()).rejects.toMatchObject({ status: 200, code: 'invalid_response' });
  });
});
