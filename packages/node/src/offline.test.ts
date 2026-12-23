import '../test/offline.js';
import { request } from 'node:https';
import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { fetchRaw, listen } from '../test/spans.js';
import { createServer } from 'node:http';

const REFUSED = /No test may reach provider\.example/;

describe('the tests', () => {
  it('reach this machine and no other', async () => {
    const failure = await fetch('https://provider.example/v1/chat').catch(
      (error: unknown) => error,
    );
    expect(String((failure as Error).cause)).toMatch(REFUSED);
    for (const open of [
      () => connect(443, 'provider.example'),
      () => connect({ host: 'provider.example', port: 80 }),
      () => request('https://provider.example/').end(),
    ]) {
      const error = await new Promise((resolve) => open().on('error', resolve));
      expect(String(error)).toMatch(REFUSED);
    }
    const server = await listen(createServer((_request, response) => response.end('here')));
    expect((await fetchRaw(server.origin)).status).toBe(200);
    expect(await (await fetch(server.origin.replace('127.0.0.1', 'localhost'))).text()).toBe(
      'here',
    );
    server.close();
  });
});
