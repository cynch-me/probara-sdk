/** The trace a page continues (SK15) and the settings of the environment (SK77). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { listen, segmentsSent } from '../test/spans.js';
import { createServer, type OutgoingHttpHeaders } from 'node:http';
import * as Probara from './index.js';

const sdk = sdkFixture();

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the Server-Timing header of a page', () => {
  const headersOf = async (headers: object, set?: string): Promise<string | null> => {
    sdk.init();
    const server = await listen(
      createServer((_request, response) => {
        if (set !== undefined) response.setHeader('x-shop', set);
        response.writeHead(200, headers as OutgoingHttpHeaders).end('<html></html>');
      }),
    );
    sdk.after(() => {
      server.close();
    });
    return (await fetch(server.origin)).headers.get('server-timing');
  };

  it('names the trace of an HTML response', async () => {
    expect(await headersOf({ 'content-type': 'text/html' })).toMatch(
      /sentry-trace;desc="[\da-f]{32}-[\da-f]{16}-1".*baggage;desc="/,
    );
  });

  const own = ['Server-Timing', 'db;dur=53'];
  it.each([
    ['an object', { 'content-type': 'text/html', 'Server-Timing': 'db;dur=53' }],
    ['an object of lists', { 'content-type': 'text/html', 'server-timing': ['db;dur=53', 'app'] }],
    ['a flat list', ['content-type', 'text/html', ...own]],
    ['a list of pairs', [['content-type', 'text/html'], own]],
  ])('keeps the values the app gives writeHead in %s', async (_name, headers) => {
    const given = structuredClone(headers);
    expect(await headersOf(headers)).toMatch(/^db;dur=53, .*sentry-trace;desc=".*baggage;desc="/);
    expect(headers).toEqual(given);
  });

  it('keeps those values when other headers were set before', async () => {
    const headers = { 'content-type': 'text/html', 'server-timing': 'db;dur=53' };
    expect(await headersOf(headers, '7')).toMatch(/^db;dur=53, sentry-trace;desc="/);
    expect(await headersOf(['content-type', 'text/html', ...own], '7')).toMatch(
      /^db;dur=53, sentry-trace;desc="/,
    );
  });

  it('leaves alone a trace the app names by itself', async () => {
    const headers = { 'content-type': 'text/html', 'server-timing': 'sentry-trace;desc="mine"' };
    expect(await headersOf(headers)).toBe('sentry-trace;desc="mine"');
  });

  it.each([
    ['of another type', { 'content-type': 'application/json' }],
    [
      'a shared cache keeps',
      { 'content-type': 'text/html', 'cache-control': 'public, max-age=60' },
    ],
  ])('is left out of a response %s', async (_name, headers) => {
    expect(await headersOf(headers)).toBeNull();
  });
});

describe('the environment', () => {
  it('sets the share of traces PROBARA_TRACES_SAMPLE_RATE names', async () => {
    vi.stubEnv('PROBARA_TRACES_SAMPLE_RATE', '1');
    Probara.init({ dsn: sdk.ingest.dsn });
    Probara.startSpan({ name: 'job' }, () => undefined);
    expect((await segmentsSent(sdk.ingest)).map((span) => span.name)).toEqual(['job']);
  });
});
