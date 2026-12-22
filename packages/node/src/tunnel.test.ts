/** The envelopes this server passes on for its pages, and those it shows in Spotlight. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { startIngest } from '../test/ingest.js';
import { eventsSent, fetchRaw, spansOf } from '../test/spans.js';
import * as Probara from './index.js';

const sdk = sdkFixture();

afterEach(() => {
  vi.unstubAllEnvs();
});

const envelope = (dsn: string) =>
  `${JSON.stringify({ dsn })}\n{"type":"event","length":18}\n{"message":"page"}\n`;

const send = (origin: string, body: string, path = '/probara-tunnel', method = 'POST') =>
  fetchRaw(`${origin}${path}`, {
    method,
    body,
    headers: { 'user-agent': 'Page/1', cookie: 'session=secret', 'x-forwarded-for': '203.0.113.7' },
  });

describe('the tunnel', () => {
  const serve = () => sdk.serve((_request, response) => response.end('the app'));

  it('passes on the envelopes of its own DSN, and what the ingest answered', async () => {
    sdk.init({ integrations: [Probara.serveTunnelIntegration()] });
    const origin = await serve();
    sdk.ingest.answer(() => ({
      status: 429,
      headers: { 'retry-after': '60', 'set-cookie': 'own=1' },
      body: { id: 'x' },
    }));
    expect(await send(origin, envelope(sdk.ingest.dsn))).toEqual({
      status: 429,
      body: '{"id":"x"}',
    });
    const [received] = sdk.ingest.received;
    expect(received?.items[0]?.payload.toString()).toBe('{"message":"page"}');
    expect(received?.url).toContain('key=pek_test');
    expect(received?.headers).toMatchObject({
      'user-agent': 'Page/1',
      'x-forwarded-for': '203.0.113.7',
    });
    expect(received?.headers.cookie).toBeUndefined();
  });

  it('answers the rest with the app, and records neither', async () => {
    sdk.init({ integrations: [Probara.serveTunnelIntegration({ path: '/t' })] });
    const origin = await serve();
    expect((await send(origin, envelope(sdk.ingest.dsn), '/t')).status).toBe(200);
    expect((await send(origin, 'x', '/other')).body).toBe('the app');
    expect((await send(origin, '', '/t', 'GET')).body).toBe('the app');
    await vi.waitFor(async () => {
      await Probara.flush();
      expect(spansOf(sdk.ingest)).toHaveLength(2);
    });
  });

  it('refuses another DSN, and what is no envelope', async () => {
    const other = await startIngest();
    sdk.after(() => other.close());
    sdk.init({ integrations: [Probara.serveTunnelIntegration()] });
    const origin = await serve();
    expect((await send(origin, envelope(other.dsn))).status).toBe(403);
    expect((await send(origin, envelope(`${sdk.ingest.dsn}@evil.test/1`))).status).toBe(403);
    expect((await send(origin, 'not json')).status).toBe(400);
    expect((await send(origin, '{}\n')).status).toBe(400);
    expect((await send(origin, '')).status).toBe(400);
    expect(other.received).toEqual([]);
    expect(sdk.ingest.received).toEqual([]);
  });

  it('serves the DSN it is told to, and answers 502 when the ingest is gone', async () => {
    const other = await startIngest();
    sdk.init({
      integrations: [Probara.serveTunnelIntegration({ allowedDsns: [other.dsn] })],
    });
    const origin = await serve();
    expect((await send(origin, envelope(other.dsn))).status).toBe(200);
    expect(other.received).toHaveLength(1);
    await other.close();
    expect((await send(origin, envelope(other.dsn))).status).toBe(502);
  });

  it('handles the request of a framework with fetch requests', async () => {
    sdk.init();
    const request = (body: string) =>
      new Request('https://shop.test/tunnel', { method: 'POST', body });
    const passed = await Probara.handleTunnelRequest(request(envelope(sdk.ingest.dsn)));
    expect(passed.status).toBe(200);
    expect(sdk.ingest.received).toHaveLength(1);
    expect((await Probara.handleTunnelRequest(request('{}'))).status).toBe(400);
  });
});

describe('Spotlight', () => {
  it('gets a copy of each envelope, and is left alone once it does not answer', async () => {
    const sidecar = await startIngest();
    sdk.init({ spotlight: `${sidecar.origin}/stream` });
    Probara.captureMessage('hello');
    await eventsSent(sdk.ingest);
    await vi.waitFor(() => {
      expect(sidecar.events().map(({ message }) => message)).toEqual(['hello']);
    });
    expect(sidecar.received[0]?.url).toBe('/stream');
    expect(sidecar.received[0]?.headers['content-type']).toBe('application/x-sentry-envelope');
    await sidecar.close();
    for (let count = 2; count < 8; count += 1) {
      Probara.captureMessage(`message ${String(count)}`);
      expect(await eventsSent(sdk.ingest, count)).toHaveLength(count);
    }
  });

  it('is told by the environment or an integration, and by neither unless asked', async () => {
    const sidecar = await startIngest();
    sdk.after(() => sidecar.close());
    const url = `${sidecar.origin}/stream`;
    sdk.init();
    Probara.captureMessage('nobody');
    await eventsSent(sdk.ingest);
    sdk.init({ integrations: [Probara.spotlightIntegration({ sidecarUrl: url })] });
    Probara.captureMessage('integration');
    await eventsSent(sdk.ingest, 2);
    vi.stubEnv('PROBARA_SPOTLIGHT', url);
    sdk.init();
    Probara.captureMessage('environment');
    await eventsSent(sdk.ingest, 3);
    await vi.waitFor(() => {
      expect(sidecar.events().map(({ message }) => message)).toEqual([
        'integration',
        'environment',
      ]);
    });
  });
});
