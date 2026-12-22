/** The spans and errors of Hapi servers, over real sockets. */
import Hapi from '@hapi/hapi';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, fetchRaw, getRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

describe('Hapi', () => {
  const application = async (): Promise<string> => {
    const server = Hapi.server({ port: 0, host: '127.0.0.1', debug: false });
    server.ext('onPreHandler', function checkSession(_request, h) {
      return h.continue;
    });
    server.route([
      {
        method: 'GET',
        path: '/rooms/{id}',
        handler: async () => {
          await Probara.startSpan({ name: 'load room', op: 'db' }, () => Promise.resolve());
          return 'room';
        },
      },
      {
        method: 'GET',
        path: '/rooms/{id}/fail',
        options: {
          handler: () => {
            throw new Error('declined');
          },
        },
      },
      {
        method: 'GET',
        path: '/rooms/{id}/missing',
        handler: (_request, h) => h.response('no such room').code(404),
      },
    ]);
    await server.register({
      name: 'health',
      register: (plugin) => {
        plugin.route({ method: 'GET', path: '/status', handler: () => 'up' });
      },
    });
    await server.start();
    sdk.after(() => server.stop());
    return server.info.uri;
  };

  it('names the request by its route and records its extensions and handler', async () => {
    sdk.init();
    const origin = await application();
    expect(await getRaw(`${origin}/rooms/7?x=1`)).toBe('room');
    await getRaw(`${origin}/status`);
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'http.server GET /rooms/{id}',
      '  middleware ext - onPreHandler - checkSession',
      '  router /rooms/{id}',
      '    db load room',
      'http.server GET /status',
      '  middleware ext - onPreHandler - checkSession',
      '  handler /status',
    ]);
    const route = spans.find((span) => span.name === '/rooms/{id}');
    expect(attribute(route, 'sentry.origin')).toBe('auto.http.hapi');
    expect(attribute(route, 'hapi.type')).toBe('router');
    expect(attribute(route, 'http.route')).toBe('/rooms/{id}');
    const plugin = spans.find((span) => span.name === '/status');
    expect(attribute(plugin, 'hapi.type')).toBe('plugin');
    expect(attribute(plugin, 'hapi.plugin.name')).toBe('health');
    const ext = spans.find((span) => span.name.startsWith('ext'));
    expect(attribute(ext, 'hapi.type')).toBe('server.ext');
    expect(attribute(ext, 'server.ext.type')).toBe('onPreHandler');
  });

  it('sends the errors of handlers once, linked to their request, but not those below 500', async () => {
    sdk.init();
    const origin = await application();
    expect((await fetchRaw(`${origin}/rooms/7/missing`)).status).toBe(404);
    expect((await fetchRaw(`${origin}/rooms/7/fail`)).status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 2);
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transaction: 'GET /rooms/{id}/fail',
      exception: {
        values: [{ value: 'declined', mechanism: { type: 'auto.function.hapi', handled: false } }],
      },
    });
    const failed = spans.find((span) => span.name === '/rooms/{id}/fail');
    expect(failed?.status).toBe('error');
    expect(events[0]?.contexts?.['trace']).toMatchObject({ span_id: failed?.span_id });
  });
});
