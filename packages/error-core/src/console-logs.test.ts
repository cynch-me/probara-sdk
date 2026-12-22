/** The console and Consola as logs: what is sent of each call, and that the app never notices. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createConsolaReporter,
  setCurrentClient,
  watchConsole,
  type ConsoleLogLevel,
  type Log,
} from './index.js';
import { startClient, type Json, type TestIngest } from '../test/ingest.js';

const METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'log', 'assert'] as const;
const LIBRARY_KEYS = /^(?:sentry\.(?:message|origin)|consola\.|user|cart|items|name)/;

/** What a sent log says, without what every log carries. */
function said(log: Json | undefined): Json {
  const attributes = (log?.['attributes'] ?? {}) as Record<string, Json>;
  return {
    level: log?.['level'],
    severity: log?.['severity_number'],
    body: log?.['body'],
    ...Object.fromEntries(
      Object.entries(attributes)
        .filter(([key]) => LIBRARY_KEYS.test(key))
        .map(([key, attribute]) => [key, attribute['value']]),
    ),
  };
}

async function logsOf({ client, entries }: TestIngest): Promise<Json[]> {
  await client.flush();
  return entries('log').map(said);
}

describe('watchConsole', () => {
  const printed = vi.fn();
  const originals = new Map<string, unknown>();
  const target = console as unknown as Record<string, unknown>;
  let stops: (() => void)[] = [];

  beforeEach(() => {
    for (const method of METHODS) {
      originals.set(method, target[method]);
      target[method] = (...args: unknown[]) => {
        printed(method, ...args);
      };
    }
  });
  afterEach(() => {
    for (const stop of stops) stop();
    stops = [];
    for (const [method, original] of originals) target[method] = original;
    printed.mockReset();
  });

  function watch(ingest: TestIngest, levels?: readonly ConsoleLogLevel[]): TestIngest {
    stops.push(watchConsole(ingest.client, levels));
    return ingest;
  }

  it('sends each level with its severity, and still prints it', async () => {
    const ingest = watch(startClient());
    for (const method of METHODS) {
      if (method !== 'assert') console[method]('said');
    }
    const origin = { 'sentry.origin': 'auto.log.console', body: 'said' };
    expect(await logsOf(ingest)).toEqual([
      { level: 'trace', severity: 1, ...origin },
      { level: 'debug', severity: 5, ...origin },
      { level: 'info', severity: 9, ...origin },
      { level: 'warn', severity: 13, ...origin },
      { level: 'error', severity: 17, ...origin },
      { level: 'info', severity: 10, ...origin },
    ]);
    expect(printed.mock.calls.map(([method]) => method as string)).toEqual(METHODS.slice(0, 6));
  });

  it('makes a template of a text and its values, but not of one with substitutions', async () => {
    const ingest = watch(startClient());
    console.info('paid', 3, { sku: 'A-1' });
    console.info('paid %d items', 3);
    console.info(7, 'paid');
    expect(await logsOf(ingest)).toMatchObject([
      {
        body: 'paid 3 {"sku":"A-1"}',
        'sentry.message.template': 'paid {} {}',
        'sentry.message.parameter.0': 3,
        'sentry.message.parameter.1': '{"sku":"A-1"}',
      },
      { body: 'paid %d items 3' },
      { body: '7 paid' },
    ]);
    const [, substituted, number] = await logsOf(ingest);
    expect(Object.keys({ ...substituted, ...number })).not.toContain('sentry.message.template');
  });

  it('takes the properties of an object given first as attributes', async () => {
    const ingest = watch(startClient());
    console.warn({ user: 'ada', items: [1, 2], cart: { total: 5 } }, 'slow cart', 9);
    console.warn({ user: 'ada' }, 9);
    expect(await logsOf(ingest)).toEqual([
      {
        level: 'warn',
        severity: 13,
        body: '{"user":"ada","items":[1,2],"cart":{"total":5}} slow cart 9',
        'sentry.origin': 'auto.log.console',
        user: 'ada',
        items: [1, 2],
        cart: '{"total":5}',
        'sentry.message.parameter.0': 9,
      },
      {
        level: 'warn',
        severity: 13,
        body: '{"user":"ada"} 9',
        'sentry.origin': 'auto.log.console',
        user: 'ada',
        'sentry.message.parameter.0': 9,
      },
    ]);
  });

  it('sends a console.assert that fails, as an error', async () => {
    const ingest = watch(startClient());
    console.assert(true, 'fine');
    console.assert(false, 'total is', 0);
    console.assert(false);
    expect(await logsOf(ingest)).toMatchObject([
      { level: 'error', severity: 17, body: 'Assertion failed: total is 0' },
      { level: 'error', body: 'Assertion failed' },
    ]);
  });

  it('sends only the levels asked for', async () => {
    const ingest = watch(startClient(), ['error']);
    console.log('quiet');
    console.error('loud');
    expect((await logsOf(ingest)).map(({ body }) => body)).toEqual(['loud']);
  });

  it('never loops on what the SDK or beforeSendLog print', async () => {
    const ingest = watch(
      startClient({
        beforeSendLog: (log: Log) => {
          console.log('about to send', log.message);
          return log;
        },
        log: (message) => {
          console.warn(`[probara] ${message}`);
        },
      }),
    );
    console.info('once');
    console.warn('[probara] The SDK is off');
    expect((await logsOf(ingest)).map(({ body }) => body)).toEqual(['once']);
    expect((await logsOf(ingest)).map(({ body }) => body)).toEqual(['once']);
  });

  it('never breaks the app over a value that cannot be read', async () => {
    const ingest = watch(startClient());
    const hostile = {
      get total(): number {
        throw new Error('no total');
      },
    };
    expect(() => {
      console.info(hostile);
      console.info('order', hostile);
    }).not.toThrow();
    console.info('after');
    expect((await logsOf(ingest)).at(-1)).toMatchObject({ body: 'after' });
    expect(printed).toHaveBeenCalledTimes(3);
  });

  it('puts the console back, and stays silent under what wrapped it since', async () => {
    const before = console.info;
    const first = startClient();
    const stop = watchConsole(first.client);
    expect(console.info).not.toBe(before);
    stop();
    expect(console.info).toBe(before);

    const second = startClient();
    const stopSecond = watchConsole(second.client);
    const ours = console.info;
    const theirs = (...args: unknown[]): void => {
      ours(...args);
    };
    console.info = theirs;
    stopSecond();
    expect(console.info).toBe(theirs);
    console.info('late');
    expect(printed).toHaveBeenCalledWith('info', 'late');
    expect(await logsOf(second)).toEqual([]);
  });

  it('sends each call once when the SDK starts again', async () => {
    watchConsole(startClient().client)();
    const stale = startClient();
    stops.push(watchConsole(stale.client));
    const ingest = watch(startClient());
    console.info('once');
    expect((await logsOf(ingest)).map(({ body }) => body)).toEqual(['once']);
    expect(printed).toHaveBeenCalledTimes(1);
    expect(await logsOf(stale)).toEqual([]);
  });
});

describe('createConsolaReporter', () => {
  it('names the level of each type, and of the number of the others', async () => {
    const ingest = startClient();
    const reporter = createConsolaReporter();
    const types = [
      ...['silent', 'trace', 'debug', 'verbose', 'log', 'info', 'success', 'ready', 'start'],
      ...['box', 'notice', 'warn', 'fail', 'error', 'fatal', 'critical'],
    ];
    for (const type of types) reporter.log({ type, level: 3, args: [type] });
    for (const level of [0, 1, 2, 3, 4, 5, 9]) reporter.log({ level, args: ['own type'] });
    reporter.log({ type: 'own', args: ['neither'] });
    const levels = (await logsOf(ingest)).map(({ level }) => level);
    expect(Object.fromEntries(types.map((type, index) => [type, levels[index]]))).toEqual({
      silent: 'trace',
      trace: 'trace',
      debug: 'debug',
      verbose: 'debug',
      log: 'info',
      info: 'info',
      success: 'info',
      ready: 'info',
      start: 'info',
      box: 'info',
      notice: 'info',
      warn: 'warn',
      fail: 'error',
      error: 'error',
      fatal: 'fatal',
      critical: 'fatal',
    });
    expect(levels.slice(types.length)).toEqual([
      ...['fatal', 'warn', 'info', 'info', 'debug', 'trace', 'info'],
      'info',
    ]);
  });

  it('sends the tag, type, level and own properties, and the template of the arguments', async () => {
    const ingest = startClient();
    const reporter = createConsolaReporter();
    reporter.log({
      type: 'success',
      level: 3,
      tag: 'cart',
      date: new Date(),
      args: ['paid', 3],
      user: 'ada',
    });
    reporter.log({ type: 'info', level: 3, tag: '', args: [{ cart: { total: 5 } }, 'slow', 9] });
    reporter.log({ type: 'verbose', level: Infinity, message: 'given as message' });
    expect(await logsOf(ingest)).toEqual([
      {
        level: 'info',
        severity: 9,
        body: 'paid 3',
        user: 'ada',
        'sentry.origin': 'auto.log.consola',
        'consola.tag': 'cart',
        'consola.type': 'success',
        'consola.level': 3,
        'sentry.message.template': 'paid {}',
        'sentry.message.parameter.0': 3,
      },
      {
        level: 'info',
        severity: 9,
        body: '{"cart":{"total":5}} slow 9',
        cart: '{"total":5}',
        'sentry.origin': 'auto.log.consola',
        'consola.type': 'info',
        'consola.level': 3,
        'sentry.message.parameter.0': 9,
      },
      {
        level: 'debug',
        severity: 5,
        body: 'given as message',
        'sentry.origin': 'auto.log.consola',
        'consola.type': 'verbose',
      },
    ]);
  });

  it('sends only the levels asked for, nothing of the SDK, and never throws', async () => {
    const ingest = startClient();
    const reporter = createConsolaReporter({ levels: ['error'] });
    reporter.log({ type: 'info', args: ['quiet'] });
    reporter.log({ type: 'error', args: ['[probara] The SDK is off'] });
    const hostile = {
      get total(): number {
        throw new Error('no total');
      },
    };
    expect(() => {
      reporter.log({ type: 'error', args: [hostile] });
    }).not.toThrow();
    reporter.log({ type: 'error', args: ['loud'] });
    expect((await logsOf(ingest)).at(-1)).toMatchObject({ body: 'loud' });
    expect((await logsOf(ingest)).some(({ body }) => String(body).includes('SDK'))).toBe(false);
    setCurrentClient(undefined);
    expect(() => {
      reporter.log({ type: 'error', args: ['off'] });
    }).not.toThrow();
  });
});
