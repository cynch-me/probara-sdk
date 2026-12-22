/** The trace a page continues (SK15) and the settings of the environment (SK77). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { listen, segmentsSent } from '../test/spans.js';
import { createServer } from 'node:http';
import * as Probara from './index.js';

const sdk = sdkFixture();

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the Server-Timing header of a page', () => {
  const headersOf = async (headers: Record<string, string>): Promise<string | null> => {
    sdk.init();
    const server = await listen(
      createServer((_request, response) => {
        response.writeHead(200, headers).end('<html></html>');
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
