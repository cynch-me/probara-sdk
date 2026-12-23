/** The session of a process that serves no requests, such as a script or a job. */
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { getRaw } from '../test/spans.js';
import * as Probara from './index.js';

const sdk = sdkFixture();

const sessions = () =>
  sdk.ingest.received
    .flatMap(({ items }) => items)
    .filter(({ header }) => header['type'] === 'session')
    .map(({ payload }) => JSON.parse(payload.toString()) as Record<string, unknown>);

async function endProcess(): Promise<void> {
  process.emit('beforeExit', 0);
  await Probara.flush();
}

describe('the session of the process', () => {
  it('is sent as exited, once, when the process ends', async () => {
    sdk.init();
    await Probara.flush();
    expect(sessions()).toEqual([]);
    await endProcess();
    await endProcess();
    expect(sessions()).toMatchObject([
      { init: true, status: 'exited', errors: 0, attrs: { release: 'api@1.4.0' } },
    ]);
  });

  it('is errored by a handled error and crashed by another', async () => {
    sdk.init();
    Probara.captureException(new Error('one'));
    Probara.captureException(new Error('two'));
    Probara.captureException(new Error('three'), { mechanism: { type: 'x', handled: false } });
    await endProcess();
    const sent = sessions();
    expect(sent).toMatchObject([
      { init: true, status: 'ok', errors: 1 },
      { init: false, status: 'crashed', errors: 1 },
    ]);
    expect(new Set(sent.map(({ sid }) => sid)).size).toBe(1);
  });

  it('gives way to those of the requests of a server', async () => {
    sdk.init();
    await getRaw(await sdk.serve((_request, response) => response.end()));
    Probara.captureException(new Error('later'));
    await endProcess();
    expect(sessions()).toEqual([]);
  });

  it('ends with the first request, when it was sent for an error before', async () => {
    sdk.init();
    Probara.captureException(new Error('at startup'));
    const origin = await sdk.serve((_request, response) => response.end());
    await getRaw(origin);
    await getRaw(origin);
    await endProcess();
    const sent = sessions();
    expect(sent).toMatchObject([
      { init: true, status: 'ok', errors: 1 },
      { init: false, status: 'exited', errors: 1 },
    ]);
    expect(new Set(sent.map(({ sid }) => sid)).size).toBe(1);
  });

  it('is not sent with autoSessionTracking off, nor without its integration', async () => {
    sdk.init({ autoSessionTracking: false });
    await endProcess();
    sdk.init({
      integrations: (defaults) => defaults.filter(({ name }) => name !== 'ProcessSession'),
    });
    await endProcess();
    expect(sessions()).toEqual([]);
  });
});
