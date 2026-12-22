/** The logs of the console, Pino, Winston and Consola, with the real libraries. */
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import { createConsola } from 'consola';
import pino from 'pino';
import type { pino as Pino8 } from 'pino8';
import { afterEach, describe, expect, it, vi } from 'vitest';
import winston from 'winston';
import Transport from 'winston-transport';
import { sdkFixture } from '../../test/fixture.js';
import { eventsSent, logsSent, ownAttributes } from '../../test/spans.js';
import * as Probara from '../index.js';

const load = createRequire(import.meta.url);
const sdk = sdkFixture();

/** Where a logger writes, and what it wrote. */
function sink(): { stream: Writable; lines: string[] } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  return { stream, lines };
}

const said = (logs: Awaited<ReturnType<typeof logsSent>>) =>
  logs.map((log) => [log.level, log.body]);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('consoleLoggingIntegration', () => {
  it('sends the console with the trace of what runs, and leaves it as it was once closed', async () => {
    const printed = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const before = console.info;
    sdk.init({ integrations: [Probara.consoleLoggingIntegration({ levels: ['info'] })] });
    const trace = Probara.startSpan({ name: 'request' }, (span) => {
      console.info('paid', 3);
      return span.spanContext().traceId;
    });
    const [log] = await logsSent(sdk.ingest, 1);
    expect(log).toMatchObject({
      level: 'info',
      severity_number: 9,
      body: 'paid 3',
      trace_id: trace,
    });
    expect(ownAttributes(log)).toEqual({
      'sentry.origin': 'auto.log.console',
      'sentry.message.template': 'paid {}',
      'sentry.message.parameter.0': 3,
    });
    expect(printed).toHaveBeenCalledWith('paid', 3);
    await Probara.close();
    expect(console.info).toBe(before);
  });

  it('does not send what the SDK prints in debug mode', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sdk.init({ debug: true, integrations: [Probara.consoleLoggingIntegration()] });
    console.warn('slow');
    await logsSent(sdk.ingest, 1);
    await Probara.flush();
    expect(said(await logsSent(sdk.ingest, 1))).toEqual([['warn', 'slow']]);
  });
});

describe.each([
  { version: 'pino 10, which publishes its logs', create: () => pino },
  { version: 'pino 8', create: () => load('pino8') as typeof Pino8 as unknown as typeof pino },
])('pinoIntegration with $version', ({ create }) => {
  it('sends each log once, with its fields, bindings and trace, as the app redacts them', async () => {
    sdk.init({ integrations: [Probara.pinoIntegration()] });
    const { stream, lines } = sink();
    const logger = create()({ level: 'trace', redact: ['card'] }, stream).child({ module: 'cart' });
    const trace = Probara.startSpan({ name: 'request' }, (span) => {
      logger.info({ total: 5, card: '4242', items: { sku: 'A-1' } }, 'paid %s', 'now');
      return span.spanContext().traceId;
    });
    for (const level of ['trace', 'debug', 'warn', 'error', 'fatal'] as const) logger[level]('x');
    const logs = await logsSent(sdk.ingest, 6);
    expect(logs.map(({ level }) => level)).toEqual([
      ...['info', 'trace', 'debug', 'warn', 'error', 'fatal'],
    ]);
    expect(logs[0]).toMatchObject({ body: 'paid now', trace_id: trace });
    expect(ownAttributes(logs[0])).toEqual({
      'sentry.origin': 'auto.log.pino',
      'pino.logger.level': 30,
      module: 'cart',
      total: 5,
      card: '[Redacted]',
      items: '{"sku":"A-1"}',
      msg: 'paid now',
    });
    expect(lines).toHaveLength(6);
    expect(sdk.ingest.events()).toEqual([]);
  });

  it('follows the levels and the loggers asked for', async () => {
    sdk.init({
      integrations: [Probara.pinoIntegration({ autoInstrument: false, log: { levels: ['warn'] } })],
    });
    const { stream } = sink();
    const tracked = create()(stream);
    Probara.pinoIntegration.trackLogger(tracked);
    tracked.child({}).warn('sent');
    tracked.info('too low');
    create()(stream).warn('not followed');
    const untracked = create()(stream);
    Probara.pinoIntegration.trackLogger(untracked);
    Probara.pinoIntegration.untrackLogger(untracked);
    untracked.warn('left out');
    expect(said(await logsSent(sdk.ingest, 1))).toEqual([['warn', 'sent']]);
  });

  it('sends the errors of the levels asked for as events', async () => {
    sdk.init({
      integrations: [Probara.pinoIntegration({ error: { levels: ['error'], handled: false } })],
    });
    const logger = create()({ messageKey: 'message' }, sink().stream);
    logger.error({ err: new TypeError('no total'), order: 7 }, 'checkout failed');
    logger.error({ order: 8 }, 'no error given');
    logger.warn('not an event');
    const [thrown, message] = await eventsSent(sdk.ingest, 2);
    expect(thrown).toMatchObject({
      level: 'error',
      logger: 'pino',
      contexts: { pino: { order: 7, message: 'checkout failed' } },
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'no total',
            mechanism: { type: 'auto.log.pino', handled: false },
          },
        ],
      },
    });
    expect(thrown?.contexts?.['pino']).not.toHaveProperty('err');
    expect(message).toMatchObject({
      level: 'error',
      logger: 'pino',
      message: 'no error given',
      contexts: { pino: { order: 8, message: 'no error given' } },
    });
    expect(sdk.ingest.events()).toHaveLength(2);
  });

  it('gives the levels of the app the nearest of ours', async () => {
    sdk.init({ integrations: [Probara.pinoIntegration()] });
    const logger = create()({ customLevels: { notice: 35, audit: 70 } }, sink().stream);
    logger.notice('noted');
    logger.audit('kept');
    const logs = await logsSent(sdk.ingest, 2);
    expect(said(logs)).toEqual([
      ['info', 'noted'],
      ['fatal', 'kept'],
    ]);
    expect(ownAttributes(logs[0])['pino.logger.level']).toBe(35);
  });

  it('never breaks the app, whatever a log holds or beforeSendLog does', async () => {
    const unhandled = vi.fn();
    process.on('uncaughtException', unhandled);
    sdk.after(() => process.off('uncaughtException', unhandled));
    const { stream, lines } = sink();
    const logger = create()(stream);
    sdk.init({
      integrations: [Probara.pinoIntegration()],
      beforeSendLog: (log) => {
        logger.info('from beforeSendLog');
        if (log.message === 'broken') throw new Error('broken');
        return log;
      },
    });
    logger.info('broken');
    logger.info('fine');
    expect(said(await logsSent(sdk.ingest, 1))).toEqual([['info', 'fine']]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).not.toHaveBeenCalled();
    expect(lines).toHaveLength(4);
  });
});

describe('createProbaraWinstonTransport', () => {
  it('sends the levels of npm and syslog, their fields and trace', async () => {
    sdk.init();
    const ProbaraTransport = Probara.createProbaraWinstonTransport(Transport);
    const npm = winston.createLogger({
      level: 'silly',
      defaultMeta: { service: 'shop' },
      format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
      transports: [new ProbaraTransport()],
    });
    const trace = Probara.startSpan({ name: 'request' }, (span) => {
      npm.info('paid', { total: 5, cart: { id: 1 } });
      return span.spanContext().traceId;
    });
    for (const level of ['silly', 'debug', 'verbose', 'http', 'warn', 'error']) npm.log(level, 'x');
    const syslog = winston.createLogger({
      level: 'debug',
      levels: winston.config.syslog.levels,
      transports: [new ProbaraTransport()],
    });
    for (const level of ['emerg', 'alert', 'crit', 'error', 'warning', 'notice', 'info', 'debug']) {
      syslog.log(level, 'y');
    }
    const logs = await logsSent(sdk.ingest, 15);
    expect(logs.map(({ level }) => level)).toEqual([
      ...['info', 'trace', 'debug', 'debug', 'debug', 'warn', 'error'],
      ...['fatal', 'fatal', 'fatal', 'error', 'warn', 'info', 'info', 'debug'],
    ]);
    expect(logs[0]).toMatchObject({ body: 'paid', trace_id: trace });
    expect(ownAttributes(logs[0])).toEqual({
      'sentry.origin': 'auto.log.winston',
      service: 'shop',
      total: 5,
      cart: '{"id":1}',
    });
  });

  it('follows the levels asked for and those of the app, and says when each log is done', async () => {
    sdk.init();
    const ProbaraTransport = Probara.createProbaraWinstonTransport(Transport, {
      levels: ['fatal', 'info'],
      customLevelMap: { disaster: 'fatal' },
    });
    const transport = new ProbaraTransport({ level: 'chat' });
    const logged = vi.fn();
    transport.on('logged', logged);
    const logger = winston.createLogger({
      levels: { disaster: 0, error: 1, chat: 2, whisper: 3 },
      transports: [transport],
    });
    for (const level of ['disaster', 'error', 'chat', 'whisper']) logger.log(level, level);
    expect(said(await logsSent(sdk.ingest, 2))).toEqual([
      ['fatal', 'disaster'],
      ['info', 'chat'],
    ]);
    expect(logged).toHaveBeenCalledTimes(3);
  });

  it('never breaks the logger, with the SDK off or a log it cannot read', async () => {
    const { stream, lines } = sink();
    const ProbaraTransport = Probara.createProbaraWinstonTransport(Transport);
    const logger = winston.createLogger({
      transports: [new ProbaraTransport(), new winston.transports.Stream({ stream })],
    });
    logger.info('off');
    sdk.init({
      beforeSendLog: () => {
        throw new Error('broken');
      },
    });
    logger.info('on');
    await Probara.flush();
    expect(lines).toHaveLength(2);
  });
});

describe('createConsolaReporter', () => {
  it('sends what a consola instance logs, with its tag, beside its other reporters', async () => {
    sdk.init();
    const printed = vi.fn();
    const consola = createConsola({ level: 5, reporters: [{ log: printed }], throttle: 0 });
    consola.addReporter(Probara.createConsolaReporter());
    consola.withTag('cart').success('paid', 3);
    consola.error({ message: 'refused', reason: 'funds' });
    const logs = await logsSent(sdk.ingest, 2);
    expect(said(logs)).toEqual([
      ['info', 'paid 3'],
      ['error', 'refused'],
    ]);
    expect(ownAttributes(logs[0])).toEqual({
      'sentry.origin': 'auto.log.consola',
      'consola.tag': 'cart',
      'consola.type': 'success',
      'consola.level': 3,
      'sentry.message.template': 'paid {}',
      'sentry.message.parameter.0': 3,
    });
    expect(ownAttributes(logs[1])).toMatchObject({ reason: 'funds', 'consola.type': 'error' });
    expect(printed).toHaveBeenCalledTimes(2);
  });
});
