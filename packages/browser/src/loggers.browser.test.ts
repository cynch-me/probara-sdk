/** The logs of the page's console and of Consola, in a real Chromium page. */
import { SHARED_CAPTURE_KEY, attachSharedCapture } from '@probara/vis-capture';
import { createConsola } from 'consola';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureMessage,
  close,
  consoleLoggingIntegration,
  createConsolaReporter,
  flush,
  init,
  type BrowserOptions,
  type Log,
  type ProbaraEvent,
} from './index.js';

let logs: Log[] = [];
let events: ProbaraEvent[] = [];
const originalFetch = globalThis.fetch;

beforeEach(() => {
  logs = [];
  events = [];
  globalThis.fetch = () => Promise.resolve(Response.json({}));
});

afterEach(async () => {
  await close();
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function start(options: Partial<BrowserOptions> = {}): void {
  init({
    dsn: 'https://pek_browser@ingest.probara.test/',
    autoSessionTracking: false,
    beforeSendLog: (log) => {
      logs.push(log);
      return log;
    },
    beforeSend: (event) => {
      events.push(event);
      return event;
    },
    ...options,
  });
}

const said = () =>
  logs.map(({ level, severityNumber, message }) => [level, severityNumber, message]);

describe('consoleLoggingIntegration', () => {
  it('sends the console as logs, which stays in the breadcrumbs', async () => {
    const printed = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'assert').mockImplementation(() => undefined);
    start({ integrations: [consoleLoggingIntegration()] });
    console.log('cart', { total: 5 });
    console.assert(false, 'no total');
    captureMessage('after');
    await flush();
    expect(said()).toEqual([
      ['info', 10, 'cart {"total":5}'],
      ['error', 17, 'Assertion failed: no total'],
    ]);
    expect(logs[0]?.attributes).toMatchObject({
      'sentry.origin': 'auto.log.console',
      'sentry.message.template': 'cart {}',
      'sentry.message.parameter.0': { total: 5 },
    });
    const crumbs = events[0]?.breadcrumbs?.values.filter(({ category }) => category === 'console');
    expect(crumbs).toEqual([
      expect.objectContaining({ message: expect.stringContaining('cart') as string }),
    ]);
    expect(printed).toHaveBeenCalledExactlyOnceWith('cart', { total: 5 });
  });

  it('keeps the caller as the source of what the page capture records', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    start({ integrations: [consoleLoggingIntegration()] });
    const capture = attachSharedCapture({});
    const stacks: (string | undefined)[] = [];
    capture.subscribe((record) => {
      if (record.stream === 'console') stacks.push(record.entry.stack);
    });
    console.warn('slow');
    capture.release();
    expect(stacks[0]?.split('\n')[0]).toContain('loggers.browser.test');
  });

  it('stops on close, and sends each call once after a second init', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    start({ integrations: [consoleLoggingIntegration()] });
    start({ integrations: [consoleLoggingIntegration({ levels: ['info'] })] });
    console.info('once');
    await flush();
    expect(said()).toEqual([['info', 9, 'once']]);
    await close();
    console.info('closed');
    expect(logs).toHaveLength(1);
    start();
    console.info('without the integration');
    await flush();
    expect(logs).toHaveLength(1);
  });

  it('never loops on what the SDK prints in debug mode', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    start({ debug: true, integrations: [consoleLoggingIntegration()] });
    console.warn('slow');
    await flush();
    await flush();
    expect(said()).toEqual([['warn', 13, 'slow']]);
    expect(warned.mock.calls.length).toBeGreaterThan(1);
  });
});

describe('createConsolaReporter', () => {
  it('sends what a consola instance of the page logs', async () => {
    start();
    const consola = createConsola({ reporters: [createConsolaReporter()] });
    consola.withTag('cart').warn('slow', 9);
    await flush();
    expect(said()).toEqual([['warn', 13, 'slow 9']]);
    expect(logs[0]?.attributes).toMatchObject({
      'sentry.origin': 'auto.log.consola',
      'consola.tag': 'cart',
      'consola.type': 'warn',
      'consola.level': 1,
    });
  });
});
