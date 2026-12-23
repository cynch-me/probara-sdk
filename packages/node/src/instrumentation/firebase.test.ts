/**
 * The spans of Firebase: Firestore against a server that answers as its REST API does, and its
 * functions called as the framework that runs them calls them.
 */
import '../register.js';
import { createServer } from 'node:http';
import { deleteApp, initializeApp } from '@firebase/app';
import {
  addDoc,
  collection,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  getDocs,
  getFirestore,
  setDoc,
} from '@firebase/firestore/lite';
import express, { type RequestHandler } from 'express';
import { onRequest } from 'firebase-functions/v2/https';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import {
  attribute,
  elsewhere,
  eventsSent,
  fetchRaw,
  listen,
  segmentsSent,
  tree,
} from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
const NOW = '2026-01-01T00:00:00.000000Z';

async function firestore() {
  const server = await listen(
    elsewhere(
      createServer((request, response) => {
        request.resume().on('end', () => {
          response.setHeader('content-type', 'application/json');
          const isQuery = request.url?.includes(':runQuery') === true;
          const answer = isQuery
            ? [{ readTime: NOW }]
            : { writeResults: [{ updateTime: NOW }], commitTime: NOW };
          response.end(JSON.stringify(answer));
        });
      }),
    ),
  );
  const app = initializeApp({ projectId: 'shop', apiKey: 'hunter2' });
  sdk.after(() => deleteApp(app));
  sdk.after(() => {
    server.close();
  });
  const database = getFirestore(app);
  connectFirestoreEmulator(database, '127.0.0.1', server.port);
  return database;
}

describe('Firestore', () => {
  it('records what is read and written, with neither the documents nor their names', async () => {
    sdk.init();
    const database = await firestore();
    await Probara.startSpan({ name: 'request', op: 'test' }, async () => {
      const orders = collection(database, 'users', 'ada@example.com', 'orders');
      const added = await addDoc(orders, { total: 'secret' });
      expect(added.path).toMatch(/^users\/ada@example\.com\/orders\/\w+$/);
      await setDoc(doc(orders, 'first-order'), { total: 'secret' });
      expect((await getDocs(orders)).size).toBe(0);
      await deleteDoc(doc(orders, 'first-order'));
    });
    const spans = await segmentsSent(sdk.ingest);
    const own = spans.filter((span) => attribute(span, 'sentry.op') !== 'http.client');
    expect(tree(own)).toEqual([
      'test request',
      '  db addDoc users/orders',
      '  db setDoc users/orders',
      '  db getDocs users/orders',
      '  db deleteDoc users/orders',
    ]);
    const add = own.find(({ name }) => name.startsWith('addDoc'));
    expect(attribute(add, 'sentry.origin')).toBe('auto.db.firestore');
    expect(attribute(add, 'db.system.name')).toBe('gcp.firestore');
    expect(attribute(add, 'db.namespace')).toBe('shop');
    expect(attribute(add, 'db.operation.name')).toBe('addDoc');
    expect(attribute(add, 'db.collection.name')).toBe('users/orders');
    expect(JSON.stringify(own)).not.toMatch(/ada@|secret|hunter2|first-order/);
  });
});

describe('Firebase functions', () => {
  it('records the function a request runs, and sends the error Firebase answers', async () => {
    sdk.init();
    const app = express();
    app.all(
      '/hello',
      onRequest((_request, response) => {
        Probara.startSpan({ name: 'work', op: 'test' }, () => undefined);
        response.send('hello');
      }) as unknown as RequestHandler,
    );
    app.all(
      '/fail',
      onRequest(() => {
        throw new Error('declined');
      }) as unknown as RequestHandler,
    );
    const origin = await sdk.serve(app);
    expect(await fetchRaw(`${origin}/hello`)).toEqual({ status: 200, body: 'hello' });
    expect((await fetchRaw(`${origin}/fail`)).status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 2);
    const lines = tree(spans).map((line) => line.trim());
    const started = lines.indexOf('function firebase.function.https');
    expect(lines[started + 1]).toBe('test work');
    const run = spans.find(({ name }) => name === 'firebase.function.https');
    expect(attribute(run, 'sentry.origin')).toBe('auto.function.firebase');
    expect(attribute(run, 'faas.trigger')).toBe('http');
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]).toMatchObject({
      value: 'declined',
      mechanism: { type: 'auto.function.firebase', handled: false },
    });
  });

  it('records the function an event runs as a segment', async () => {
    sdk.init();
    const received: unknown[] = [];
    const run = onMessagePublished('orders', ({ data }) => {
      received.push(data.message.json);
      return Promise.resolve();
    });
    const message = { data: Buffer.from('{"id":1}').toString('base64'), messageId: '1' };
    await run({
      specversion: '1.0',
      id: '1',
      source: 'test',
      type: 'google.cloud.pubsub.topic.v1.messagePublished',
      time: NOW,
      data: { message, subscription: 'test' },
    } as unknown as Parameters<typeof run>[0]);
    expect(received).toEqual([{ id: 1 }]);
    const [span] = await segmentsSent(sdk.ingest);
    expect(tree(span === undefined ? [] : [span])).toEqual(['function firebase.function.pubsub']);
    expect(attribute(span, 'faas.trigger')).toBe('pubsub');
  });
});
