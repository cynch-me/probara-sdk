import Fastify from 'fastify';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startIngest, type FakeIngest } from '../test/ingest.js';
import * as Probara from './index.js';

let ingest: FakeIngest;
beforeEach(async () => {
  ingest = await startIngest();
  Probara.init({ dsn: ingest.dsn, onUncaughtException: 'keep-alive' });
});
afterEach(async () => {
  await Probara.close(1000);
  await ingest.close();
});

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);

function eventsByMessage(): Map<string, ReturnType<FakeIngest['events']>[number]> {
  return new Map(
    ingest.events().map((event) => [event.exception?.values.at(-1)?.value ?? '', event]),
  );
}

describe('replay link across requests', () => {
  it('Fastify with a custom setErrorHandler still sends the error and names it', async () => {
    const app = Fastify();
    await app.register(Probara.probaraFastify);
    app.setErrorHandler((_error, _request, reply) => {
      void reply.code(500).send({ message: 'oops' });
    });
    app.get('/boom', () => {
      throw new Error('custom handler broke');
    });
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    let result: { status: number; answer: string | null };
    try {
      const response = await fetch(origin + '/boom', { headers: { 'probara-replay-id': A } });
      result = { status: response.status, answer: response.headers.get('probara-replay-event') };
      await response.text();
    } finally {
      await app.close();
    }
    await Probara.flush(2000);
    const events = ingest.events();
    expect(result.status).toBe(500);
    expect(events.map((e) => e.exception?.values.at(-1)?.value)).toEqual(['custom handler broke']);
    expect(result.answer).toBe(events[0]?.event_id);
  });

  it('Fastify concurrent requests with body parsing keep their own replay id and answer', async () => {
    const app = Fastify();
    await app.register(Probara.probaraFastify);
    app.post('/orders', async (request) => {
      const { id } = request.body as { id: string };
      await new Promise((resolve) => setTimeout(resolve, id === 'slow' ? 40 : 1));
      throw new Error('order ' + id);
    });
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const answers: Record<string, string | null> = {};
    try {
      const requests: [string, string][] = [
        ['slow', A],
        ['fast', B],
      ];
      await Promise.all(
        requests.map(async ([id, replay]) => {
          const response = await fetch(origin + '/orders', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'probara-replay-id': replay },
            body: JSON.stringify({ id }),
          });
          answers[id] = response.headers.get('probara-replay-event');
          await response.text();
        }),
      );
    } finally {
      await app.close();
    }
    await Probara.flush(2000);
    const byValue = eventsByMessage();
    expect(byValue.get('order slow')?.contexts?.['replay']).toEqual({ replay_id: A });
    expect(byValue.get('order fast')?.contexts?.['replay']).toEqual({ replay_id: B });
    expect(answers['slow']).toBe(byValue.get('order slow')?.event_id);
    expect(answers['fast']).toBe(byValue.get('order fast')?.event_id);
  });

  it('Hono concurrent requests keep their own replay id and answer', async () => {
    const app = new Hono();
    app.use(Probara.probaraHono());
    app.get('/:id', async (c) => {
      const id = c.req.param('id');
      await new Promise((resolve) => setTimeout(resolve, id === 'slow' ? 40 : 1));
      throw new Error('hono ' + id);
    });
    app.onError((_e, c) => c.text('x', 500));
    const [slow, fast] = await Promise.all([
      app.request('http://api.test/slow', { headers: { 'probara-replay-id': A } }),
      app.request('http://api.test/fast', { headers: { 'probara-replay-id': B } }),
    ]);
    await Probara.flush(2000);
    const byValue = eventsByMessage();
    expect(byValue.get('hono slow')?.contexts?.['replay']).toEqual({ replay_id: A });
    expect(byValue.get('hono fast')?.contexts?.['replay']).toEqual({ replay_id: B });
    expect(slow.headers.get('probara-replay-event')).toBe(byValue.get('hono slow')?.event_id);
    expect(fast.headers.get('probara-replay-event')).toBe(byValue.get('hono fast')?.event_id);
  });

  it('Hono with a Response whose headers are immutable still answers', async () => {
    const app = new Hono();
    app.use(Probara.probaraHono());
    app.get('/boom', () => {
      throw new Error('immutable');
    });
    app.onError(() => Response.redirect('http://elsewhere.test/', 302));
    const response = await app.request('http://api.test/boom', {
      headers: { 'probara-replay-id': A },
    });
    await Probara.flush(2000);
    expect(response.headers.get('probara-replay-event')).toBe(ingest.events()[0]?.event_id);
  });
});
