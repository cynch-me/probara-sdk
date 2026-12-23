/** What the header the SDK adds and the headers it records do with less common shapes. */
import { createServer, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { fetchRaw, getRaw, listen, segmentsSent } from '../test/spans.js';

const sdk = sdkFixture();

const serve = async (answer: (response: ServerResponse) => void): Promise<string> => {
  const server = await listen(
    createServer((_request, response) => {
      answer(response);
    }),
  );
  sdk.after(() => {
    server.close();
  });
  return server.origin;
};

describe('a page', () => {
  it.each([
    ['one pair', [['content-type', 'text/html']]],
    [
      'two pairs',
      [
        ['content-type', 'text/html'],
        ['x-shop', '7'],
      ],
    ],
  ])('whose headers are a list of %s is answered as without the SDK', async (_name, headers) => {
    sdk.init();
    const origin = await serve((response) => {
      try {
        response.writeHead(200, headers as never).end('page');
      } catch {
        response.destroy();
      }
    });
    expect((await fetchRaw(origin)).status).toBe(200);
  });
});

describe('the location of a response', () => {
  it.each(['https://app.example/callback#access_token=hushed', '/callback#id_token=hushed'])(
    '%s leaves without the secret of its fragment',
    async (location) => {
      sdk.init();
      const origin = await serve((response) => {
        response.setHeader('location', location).writeHead(302).end();
      });
      await getRaw(origin);
      expect(JSON.stringify(await segmentsSent(sdk.ingest))).not.toContain('hushed');
    },
  );
});
