import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { arch, cpus, hostname, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startIngest, startUpstream, type FakeIngest } from '../test/ingest.js';
import * as Probara from './index.js';

let ingest: FakeIngest;
let scratch: string;

beforeEach(async () => {
  ingest = await startIngest();
  scratch = mkdtempSync(join(tmpdir(), 'probara-node-'));
});

afterEach(async () => {
  await Probara.close(1000);
  await ingest.close();
  rmSync(scratch, { recursive: true, force: true });
  delete process.env['PROBARA_RELEASE'];
  delete process.env['PROBARA_ENVIRONMENT'];
});

const init = (options: Partial<Probara.NodeOptions> = {}) => {
  Probara.init({ dsn: ingest.dsn, onUncaughtException: 'keep-alive', ...options });
};

/** Imports a module written to the scratch directory, so its errors have frames in a real file. */
async function moduleAt<T>(path: string, source: string): Promise<T> {
  const file = join(scratch, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, source);
  return (await import(pathToFileURL(file).href)) as T;
}

describe('@probara/node', () => {
  it('posts a node event with the key header and a text/plain body, release and environment from the environment', async () => {
    process.env['PROBARA_RELEASE'] = 'api@1.4.0';
    process.env['PROBARA_ENVIRONMENT'] = 'staging';
    init();
    const id = Probara.captureException(new Error('payment failed'));
    expect(await Probara.flush(2000)).toBe(true);
    const [received] = ingest.received;
    expect(received?.headers['probara-error-key']).toBe('pek_test');
    expect(received?.headers['content-type']).toBe('text/plain;charset=UTF-8');
    expect(received?.url.startsWith('/api/v1/public/errors/envelope')).toBe(true);
    const [event] = ingest.events();
    expect(event).toMatchObject({
      event_id: id,
      platform: 'node',
      release: 'api@1.4.0',
      environment: 'staging',
      server_name: hostname(),
      sdk: { name: Probara.SDK_NAME, version: Probara.VERSION },
    });
    expect(event?.contexts?.['runtime']).toEqual({ name: 'node', version: process.version });
    expect(event?.contexts?.['os']?.['name']).toEqual(expect.any(String));
    expect(event?.contexts?.['app']?.['app_start_time']).toEqual(expect.any(String));
    expect(event?.exception?.values.at(-1)).toMatchObject({
      type: 'Error',
      value: 'payment failed',
      mechanism: { type: 'generic', handled: true },
    });
  });

  it('lists its package and integrations in sdk, and the debug IDs of its frames in debug_meta', async () => {
    init();
    const module = await moduleAt<{ stack(): string; boom(): void }>(
      'built.mjs',
      'export function stack() { return new Error().stack; }\nexport function boom() { throw new Error("built"); }\n',
    );
    const registry = { [module.stack()]: 'c0ffee00-0000-4000-8000-000000000001' };
    (globalThis as { _probaraDebugIds?: unknown })._probaraDebugIds = registry;
    try {
      module.boom();
    } catch (error) {
      Probara.captureException(error);
    } finally {
      Reflect.deleteProperty(globalThis, '_probaraDebugIds');
    }
    await Probara.flush(2000);
    const [event] = ingest.events();
    expect(event?.sdk).toEqual({
      name: Probara.SDK_NAME,
      version: Probara.VERSION,
      packages: [{ name: 'npm:@probara/node', version: Probara.VERSION }],
      integrations: [...Probara.DEFAULT_INTEGRATION_NAMES],
    });
    expect(event?.debug_meta?.images).toEqual([
      {
        type: 'sourcemap',
        code_file: join(scratch, 'built.mjs'),
        debug_id: 'c0ffee00-0000-4000-8000-000000000001',
      },
    ]);
  });

  it('runs none of the built-in parts with defaultIntegrations: false, and the processors added', async () => {
    const listeners = process.listenerCount('uncaughtException');
    init({ defaultIntegrations: false, integrations: [{ name: 'Tenant' }] });
    expect(process.listenerCount('uncaughtException')).toBe(listeners);
    Probara.addEventProcessor((event) => ({ ...event, tags: { processed: 'yes' } }));
    Probara.captureException(new Error('captured', { cause: new Error('cause') }));
    await Probara.flush(2000);
    const [event] = ingest.events();
    expect(event?.sdk?.integrations).toEqual(['Tenant']);
    expect(event?.tags).toEqual({ processed: 'yes' });
    expect(event?.exception?.values.map((value) => value.value)).toEqual(['captured']);
    expect(event?.contexts?.['runtime']).toBeUndefined();
    expect(event?.modules).toBeUndefined();
  });

  it('logs with debug its start, its integrations and each event it sends', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    try {
      init({ debug: true, defaultIntegrations: false, integrations: [{ name: 'Tenant' }] });
      const id = Probara.captureMessage('logged');
      await Probara.flush(2000);
      expect(lines).toEqual([
        `[probara] Initialized probara.javascript.node ${Probara.VERSION} with integrations: Tenant`,
        `[probara] Sending event ${id}`,
        `[probara] Sent event ${id}: HTTP 200`,
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the feature flags of each request apart, in contexts.flags', async () => {
    init();
    await Promise.all(
      ['a', 'b'].map((tenant) =>
        Probara.withScope(async () => {
          Probara.addFeatureFlag(`beta-${tenant}`, true);
          await new Promise((resolve) => setTimeout(resolve, tenant === 'a' ? 20 : 1));
          Probara.createOpenFeatureHook().after(
            { flagKey: 'shared' },
            { flagKey: 'shared', value: tenant === 'a' },
          );
          Probara.captureMessage(`flags of ${tenant}`);
        }),
      ),
    );
    await Probara.flush(2000);
    const byMessage: Record<string, unknown> = Object.fromEntries(
      ingest
        .events()
        .map((event): [string, unknown] => [event.message ?? '', event.contexts?.['flags']]),
    );
    expect(byMessage).toEqual({
      'flags of a': {
        values: [
          { flag: 'beta-a', result: true },
          { flag: 'shared', result: true },
        ],
      },
      'flags of b': {
        values: [
          { flag: 'beta-b', result: true },
          { flag: 'shared', result: false },
        ],
      },
    });
  });

  it('sends console calls as message events with captureConsoleIntegration, never its own logs', async () => {
    const printed = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      init({
        debug: true,
        integrations: [Probara.captureConsoleIntegration({ levels: ['warn', 'error'] })],
      });
      console.warn('low stock: %d left', 3);
      console.error(new Error('printed'));
      console.info('not captured');
      await Probara.flush(2000);
      await Probara.close(1000);
      console.warn('after close');
    } finally {
      printed.mockRestore();
      errors.mockRestore();
    }
    expect(
      ingest.events().map((event) => [event.message?.split('\n')[0], event.level, event.logger]),
    ).toEqual([
      ['low stock: 3 left', 'warning', 'console'],
      ['Error: printed', 'error', 'console'],
    ]);
    expect(ingest.events()[0]?.extra).toEqual({ arguments: ['low stock: %d left', '3'] });
  });

  it('adds the local variables of in-app frames with includeLocalVariables', async () => {
    init({ includeLocalVariables: true });
    const module = await moduleAt<{ pay(order: { id: string }): void }>(
      'pay.mjs',
      [
        'export function pay(order) {',
        '  const total = 42;',
        "  const note = 'x'.repeat(300);",
        '  const card = { last4: "4242" };',
        '  throw new Error(`payment of ${order.id} failed`);',
        '}',
      ].join('\n'),
    );
    try {
      module.pay({ id: 'o-77' });
    } catch (error) {
      Probara.captureException(error);
    }
    await Probara.flush(2000);
    const frame = ingest.events()[0]?.exception?.values.at(-1)?.stacktrace?.frames.at(-1);
    expect(frame?.function).toBe('Module.pay');
    expect(frame?.vars).toEqual({
      order: '<Object>',
      total: 42,
      note: `${'x'.repeat(200)}…`,
      card: '<Object>',
    });
  });

  it('filters the variables dataCollection.stackFrameVariables leaves out', async () => {
    init({ dataCollection: { stackFrameVariables: { deny: ['card'] } } });
    const module = await moduleAt<{ pay(): void }>(
      'denied.mjs',
      'export function pay() { const total = 42; const cardNumber = 4242; throw new Error("no " + total + cardNumber); }\n',
    );
    try {
      module.pay();
    } catch (error) {
      Probara.captureException(error);
    }
    await Probara.flush(2000);
    expect(ingest.events()[0]?.exception?.values.at(-1)?.stacktrace?.frames.at(-1)?.vars).toEqual({
      total: 42,
      cardNumber: '[Filtered]',
    });
  });

  it('sends no local variables without includeLocalVariables', async () => {
    init();
    const module = await moduleAt<{ boom(): void }>(
      'quiet.mjs',
      'export function boom() { const secret = 1; throw new Error("quiet " + secret); }\n',
    );
    try {
      module.boom();
    } catch (error) {
      Probara.captureException(error);
    }
    await Probara.flush(2000);
    expect(
      ingest.events()[0]?.exception?.values.at(-1)?.stacktrace?.frames.at(-1)?.vars,
    ).toBeUndefined();
  });

  it('sends the code, errno and syscall of a Node system error, its paths only with sendDefaultPii', async () => {
    const missing = join(scratch, 'missing.json');
    const fail = () => {
      try {
        readFileSync(missing);
      } catch (error) {
        Probara.captureException(error);
      }
    };
    init();
    fail();
    await Probara.flush(2000);
    await Probara.close(1000);
    init({ sendDefaultPii: true });
    fail();
    await Probara.flush(2000);
    expect(ingest.events().map((event) => event.contexts?.['node_system_error'])).toEqual([
      { code: 'ENOENT', errno: -2, syscall: 'open' },
      { code: 'ENOENT', errno: -2, syscall: 'open', path: missing },
    ]);
  });

  it('adds a breadcrumb for a child process that fails, without its arguments', async () => {
    init();
    await new Promise<void>((resolve) => {
      execFile(process.execPath, ['-e', 'process.exit(3)', 'secret-arg'], () => {
        resolve();
      });
    });
    execFile(process.execPath, ['-e', '0']);
    Probara.captureMessage('after the child');
    await Probara.flush(2000);
    const crumbs = ingest
      .events()[0]
      ?.breadcrumbs?.values.filter((crumb) => crumb.category === 'child_process');
    expect(crumbs?.map((crumb) => ({ ...crumb, timestamp: 0 }))).toEqual([
      {
        category: 'child_process',
        level: 'warning',
        message: "Child process exited with code '3'",
        data: { spawnfile: process.execPath, code: 3, signal: null },
        timestamp: 0,
      },
    ]);
  });

  it('sends an ApplicationNotResponding event with the blocked stack when the event loop blocks past eventLoopBlock.threshold', async () => {
    init({ release: 'api@2.0.0', eventLoopBlock: { threshold: 300 } });
    const module = await moduleAt<{ spin(ms: number): void }>(
      'spin.mjs',
      [
        'export function spin(ms) {',
        '  const end = Date.now() + ms;',
        '  while (Date.now() < end) {}',
        '}',
      ].join('\n'),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    module.spin(1500);
    for (let wait = 0; wait < 40 && ingest.events().length === 0; wait += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    const events = ingest.events();
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({
      platform: 'node',
      level: 'error',
      release: 'api@2.0.0',
      server_name: hostname(),
      sdk: { name: Probara.SDK_NAME, version: Probara.VERSION },
    });
    const [value] = event?.exception?.values ?? [];
    expect(value).toMatchObject({
      type: 'ApplicationNotResponding',
      value: 'Application Not Responding for at least 300 ms',
      mechanism: { type: 'ANR', handled: false },
    });
    expect(value?.stacktrace?.frames.at(-1)).toMatchObject({
      function: 'spin',
      filename: join(scratch, 'spin.mjs'),
      in_app: true,
    });
  });

  it('sends the device and culture contexts of the host', async () => {
    init();
    Probara.captureMessage('with contexts');
    await Probara.flush(2000);
    const contexts = ingest.events()[0]?.contexts ?? {};
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    expect(contexts['culture']).toEqual({ locale: resolved.locale, timezone: resolved.timeZone });
    expect(contexts['device']).toMatchObject({
      arch: arch(),
      memory_size: totalmem(),
      free_memory: expect.any(Number) as unknown,
      processor_count: cpus().length,
      cpu_description: cpus()[0]?.model,
      boot_time: expect.any(String) as unknown,
    });
    expect(contexts['cloud_resource']).toBeUndefined();
  });

  it('sends the cloud the process runs in as contexts.cloud_resource', async () => {
    const vars = {
      AWS_LAMBDA_FUNCTION_NAME: 'checkout',
      AWS_REGION: 'eu-west-1',
    };
    Object.assign(process.env, vars);
    try {
      init();
      Probara.captureMessage('in lambda');
      await Probara.flush(2000);
    } finally {
      for (const name of Object.keys(vars)) Reflect.deleteProperty(process.env, name);
    }
    expect(ingest.events()[0]?.contexts?.['cloud_resource']).toEqual({
      'cloud.provider': 'aws',
      'cloud.platform': 'aws_lambda',
      'cloud.region': 'eu-west-1',
    });
  });

  it('takes the environment from NODE_ENV when PROBARA_ENVIRONMENT is not set, and the options over both', async () => {
    const previous = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'qa';
    try {
      init();
      Probara.captureMessage('one');
      await Probara.flush(2000);
      init({ release: 'given', environment: 'given-env', serverName: 'box-1' });
      Probara.captureMessage('two');
      await Probara.flush(2000);
    } finally {
      process.env['NODE_ENV'] = previous;
    }
    const [first, second] = ingest.events();
    expect(first?.environment).toBe('qa');
    expect(second).toMatchObject({
      release: 'given',
      environment: 'given-env',
      server_name: 'box-1',
    });
  });

  it('adds five lines of source around in-app frames, none to dependencies or files over 1 MB', async () => {
    init();
    const lines = Array.from({ length: 20 }, (_, index) => `// line ${String(index + 1)}`);
    lines[9] = 'export function boom() { throw new Error("in app"); }';
    const app = await moduleAt<{ boom(): void }>('app.mjs', lines.join('\n'));
    const dependency = await moduleAt<{ boom(): void }>(
      'node_modules/lib/index.mjs',
      'export function boom() { throw new Error("in lib"); }\n',
    );
    const big = await moduleAt<{ boom(): void }>(
      'big.mjs',
      `${'// padding\n'.repeat(100_000)}export function boom() { throw new Error("in big"); }\n`,
    );
    for (const module of [app, dependency, big]) {
      try {
        module.boom();
      } catch (error) {
        Probara.captureException(error);
      }
    }
    await Probara.flush(2000);
    const crashing = ingest
      .events()
      .map((event) => event.exception?.values.at(-1)?.stacktrace?.frames.at(-1));
    expect(crashing[0]).toMatchObject({
      in_app: true,
      lineno: 10,
      pre_context: lines.slice(4, 9),
      context_line: lines[9],
      post_context: lines.slice(10, 15),
    });
    expect(crashing[1]?.in_app).toBe(false);
    expect(crashing[1]?.context_line).toBeUndefined();
    expect(crashing[2]?.in_app).toBe(true);
    expect(crashing[2]?.context_line).toBeUndefined();
  });

  it('names the module of each frame: its path from the app root, or its package path, without extension', async () => {
    init({ appRoot: scratch });
    mkdirSync(join(scratch, 'node_modules/@shop/pay'), { recursive: true });
    writeFileSync(join(scratch, 'node_modules/@shop/pay/package.json'), '{"type":"module"}');
    const files: [string, string][] = [
      ['src/routes/orders.mjs', 'export function boom() { throw new Error("orders"); }\n'],
      [
        'node_modules/express/lib/router/index.cjs',
        'exports.boom = () => { throw new Error("router"); };\n',
      ],
      [
        'node_modules/@shop/pay/dist/charge.js',
        'export function boom() { throw new Error("charge"); }\n',
      ],
    ];
    for (const [path, source] of files) {
      const module = await moduleAt<{ boom(): void }>(path, source);
      try {
        module.boom();
      } catch (error) {
        Probara.captureException(error);
      }
    }
    await Probara.flush(2000);
    const modules = ingest
      .events()
      .map((event) => event.exception?.values.at(-1)?.stacktrace?.frames.at(-1)?.module);
    expect(modules.sort()).toEqual([
      '@shop/pay/dist/charge',
      'express/lib/router/index',
      'src/routes/orders',
    ]);
  });

  it('keeps tags, user and breadcrumbs of concurrent work apart with withScope', async () => {
    init();
    Probara.setTag('service', 'api');
    const work = async (name: string, wait: number) =>
      Probara.withScope(async (scope) => {
        scope.setTag('job', name);
        Probara.setUser({ id: `user-${name}`, email: 'not@sent.test' });
        Probara.addBreadcrumb({ message: `start ${name}` });
        await new Promise((resolve) => setTimeout(resolve, wait));
        Probara.captureMessage(`done ${name}`);
      });
    await Promise.all([work('a', 30), work('b', 5)]);
    Probara.captureMessage('outside');
    await Probara.flush(2000);
    const byMessage: Record<string, Probara.ProbaraEvent> = Object.fromEntries(
      ingest.events().map((event) => [event.message ?? '', event]),
    );
    expect(byMessage['done a']).toMatchObject({
      tags: { service: 'api', job: 'a' },
      user: { id: 'user-a' },
    });
    expect(byMessage['done a']?.breadcrumbs?.values.map((crumb) => crumb.message)).toEqual([
      'start a',
    ]);
    expect(byMessage['done b']).toMatchObject({
      tags: { service: 'api', job: 'b' },
      user: { id: 'user-b' },
    });
    expect(byMessage['outside']?.tags).toEqual({ service: 'api' });
    expect(byMessage['outside']?.user).toBeUndefined();
  });

  it('adds an excerpt of a failed text response body with captureResponseBody, never of a binary one, and the app reads the whole body', async () => {
    const upstream = await startUpstream();
    const body = (text: string, type: string, status: number) =>
      `?status=${String(status)}&type=${encodeURIComponent(type)}&body=${encodeURIComponent(text)}`;
    let read: string | undefined;
    try {
      init({ httpErrors: { targets: [upstream.origin], captureResponseBody: true } });
      const response = await fetch(
        `${upstream.origin}/pm_upload_bulk${body('{"error":"checklist missing"}', 'application/json', 500)}`,
        { method: 'POST' },
      );
      read = await response.text();
      await fetch(`${upstream.origin}/long${body('x'.repeat(5000), 'text/plain', 502)}`);
      await fetch(`${upstream.origin}/file${body('raw', 'application/octet-stream', 503)}`);
      await vi.waitFor(async () => {
        await Probara.flush(2000);
        expect(ingest.events()).toHaveLength(3);
      });
    } finally {
      await upstream.close();
    }
    expect(read).toBe('{"error":"checklist missing"}');
    const events = ingest.events();
    expect(new Set(events.map((event) => event.contexts?.['response']))).toEqual(
      new Set([
        { status_code: 500, data: '{"error":"checklist missing"}' },
        { status_code: 502, data: 'x'.repeat(4096), data_truncated: true },
        { status_code: 503 },
      ]),
    );
    expect(events.map((event) => event.exception?.values[0]?.value)).toContain(
      'POST /pm_upload_bulk → 500',
    );
  });

  it('reads a failed body only up to the excerpt, without waiting for the rest of it', async () => {
    const upstream = await startUpstream();
    try {
      init({ httpErrors: { targets: [upstream.origin], captureResponseBody: true } });
      const response = await fetch(
        `${upstream.origin}/page?status=500&type=text%2Fhtml&endless=1&body=${'y'.repeat(5000)}`,
      );
      expect(response.status).toBe(500);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await Probara.flush(2000);
    } finally {
      await upstream.close();
    }
    expect(ingest.events().map((event) => event.contexts?.['response'])).toEqual([
      { status_code: 500, data: 'y'.repeat(4096), data_truncated: true },
    ]);
  });

  it('gives each event outside a request a trace of its own', async () => {
    init();
    Probara.captureMessage('background one');
    Probara.captureException(new Error('background two'));
    await Probara.flush(2000);
    const traces = ingest.events().map((event) => event.contexts?.['trace']?.['trace_id']);
    expect(traces).toHaveLength(2);
    expect(traces[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(traces[1]).toMatch(/^[0-9a-f]{32}$/);
    expect(traces[0]).not.toBe(traces[1]);
  });

  it('records outgoing fetch requests as breadcrumbs and sends 5xx of the targets as events, never 400, 401 or 404', async () => {
    const upstream = await startUpstream();
    try {
      init({ httpErrors: { targets: [upstream.origin], statuses: [[400, 599]] } });
      for (const status of [200, 404, 401, 400, 503]) {
        await fetch(`${upstream.origin}/orders?status=${String(status)}&token=s3cret`);
      }
      Probara.captureMessage('after');
      await Probara.flush(2000);
    } finally {
      await upstream.close();
    }
    const events = ingest.events();
    const httpEvents = events.filter((event) => event.exception !== undefined);
    expect(httpEvents.map((event) => event.contexts?.['response'])).toEqual([{ status_code: 503 }]);
    expect(httpEvents[0]?.exception?.values[0]).toMatchObject({
      type: 'Error',
      value: 'GET /orders → 503',
      mechanism: { type: 'http.client', handled: false },
    });
    expect(httpEvents[0]?.transaction).toBe('GET /orders');
    expect(httpEvents[0]?.fingerprint).toEqual(['{{ default }}', 'GET', '/orders', '503']);
    const crumbs = events.find((event) => event.message === 'after')?.breadcrumbs?.values ?? [];
    expect(crumbs.map((crumb) => [crumb.data?.['status_code'], crumb.level])).toEqual([
      [200, 'info'],
      [404, 'warning'],
      [401, 'warning'],
      [400, 'warning'],
      [503, 'error'],
    ]);
    expect(JSON.stringify(crumbs)).not.toContain('s3cret');
    expect(crumbs.every((crumb) => crumb.category === 'fetch')).toBe(true);
  });

  it('pauses after a 429 for as long as Retry-After says', async () => {
    init();
    ingest.answer(() => ({ status: 429, headers: { 'retry-after': '60' } }));
    Probara.captureMessage('first');
    await Probara.flush(2000);
    Probara.captureMessage('second');
    await Probara.flush(2000);
    expect(ingest.events().map((event) => event.message)).toEqual(['first']);
  });

  it('gives up flushing after the timeout, and sends nothing once closed', async () => {
    init();
    ingest.answer(() => ({ status: 200, hang: true }));
    Probara.captureMessage('stuck');
    expect(await Probara.flush(50)).toBe(false);
    await Probara.close(50);
    ingest.answer(() => ({ status: 200 }));
    Probara.captureMessage('after close');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ingest.events().map((event) => event.message)).toEqual(['stuck']);
  });

  it('sends the attachments added with addAttachment as envelope items after the event', async () => {
    init();
    Probara.addAttachment({
      filename: 'request.json',
      data: '{"id":7}',
      contentType: 'application/json',
    });
    Probara.captureException(new Error('order failed'), {
      attachments: [{ filename: 'trace.txt', data: 'step 1' }],
    });
    await Probara.flush(2000);
    const [received] = ingest.received;
    expect(
      received?.items.map((item) => [
        item.header['type'],
        item.header['filename'],
        item.payload.toString('utf8'),
      ]),
    ).toEqual([
      ['event', undefined, expect.any(String)],
      ['attachment', 'request.json', '{"id":7}'],
      ['attachment', 'trace.txt', 'step 1'],
    ]);
  });

  it('stays off with a DSN it cannot read', async () => {
    Probara.init({ dsn: 'not a dsn' });
    expect(Probara.captureMessage('nothing')).toBe('');
    expect(await Probara.flush(100)).toBe(true);
    expect(ingest.received).toEqual([]);
  });

  it('sends user feedback as a feedback item for node, with the scope user and tags, never counted as an event', async () => {
    init({ release: 'api@1.4.0', environment: 'production' });
    Probara.setUser({ id: 'u-7', email: 'ada@example.com' });
    Probara.setTag('tenant', 'acme');
    const errorId = Probara.captureException(new Error('export failed'));
    const id = Probara.captureFeedback({
      message: 'The export never finished',
      email: 'ada@example.com',
      associatedEventId: errorId,
    });
    expect(await Probara.flush(2000)).toBe(true);
    const received = ingest.received.find((entry) => entry.header['event_id'] === id);
    expect(received?.items.map((item) => item.header['type'])).toEqual(['feedback']);
    expect(JSON.parse(received?.items[0]?.payload.toString('utf8') ?? '{}')).toMatchObject({
      event_id: id,
      platform: 'node',
      release: 'api@1.4.0',
      environment: 'production',
      user: { id: 'u-7' },
      tags: { tenant: 'acme' },
      contexts: {
        feedback: {
          message: 'The export never finished',
          contact_email: 'ada@example.com',
          associated_event_id: errorId,
          source: 'api',
        },
      },
    });
    expect(ingest.events()).toHaveLength(1);
  });

  it('sends the files given in attachments after the feedback item, in the same envelope', async () => {
    init();
    const log = Buffer.from('export job 42 timed out\n');
    const id = Probara.captureFeedback({
      message: 'The export never finished',
      attachments: [{ filename: 'export.log', data: log, contentType: 'text/plain' }],
    });
    expect(await Probara.flush(2000)).toBe(true);
    const received = ingest.received.find((entry) => entry.header['event_id'] === id);
    expect(received?.items.map((item) => item.header)).toEqual([
      expect.objectContaining({ type: 'feedback' }),
      {
        type: 'attachment',
        filename: 'export.log',
        content_type: 'text/plain',
        attachment_type: 'event.attachment',
        length: log.length,
      },
    ]);
    expect(received?.items[1]?.payload.toString('utf8')).toBe('export job 42 timed out\n');
  });

  it('returns an empty id for feedback while the SDK is off', () => {
    expect(Probara.captureFeedback({ message: 'Nobody listens' })).toBe('');
  });
});
