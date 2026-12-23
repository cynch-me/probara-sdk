/** The spans of mongodb and mongoose, against a server that speaks the protocol of MongoDB. */
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import mongoose from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startMongo, type FakeMongo } from '../../test/servers/mongo.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const load = createRequire(import.meta.url);
const { MongoClient: MongoClient6 } = load('mongodb6') as { MongoClient: typeof MongoClient };
const mongoose8 = load('mongoose8') as typeof mongoose;

const sdk = sdkFixture();
let server: FakeMongo;
beforeEach(async () => {
  server = await startMongo();
  sdk.after(() => {
    server.close();
  });
});

const url = () => `mongodb://127.0.0.1:${String(server.port)}/shop?directConnection=true`;
const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

describe.each([
  ['mongodb', MongoClient],
  ['mongodb 6', MongoClient6],
])('%s', (_name, library) => {
  const open = async () => {
    const client = new library(url());
    await client.connect();
    sdk.after(() => client.close());
    return client.db('shop');
  };

  it('records each command with every value left out', async () => {
    sdk.init();
    const db = await open();
    const found = await inRequest(async () => {
      await db.collection('users').insertOne({ email: 'ada@example.com' });
      await db
        .collection('users')
        .aggregate([{ $match: { role: { $in: ['admin', 'owner'] } } }])
        .toArray();
      return db
        .collection('users')
        .find({ email: 'ada@example.com', age: { $gt: 30 } })
        .toArray();
    });
    expect(found).toEqual([{ _id: 1, email: 'ada@example.com' }]);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db insert users',
      '  db aggregate users',
      '  db find users',
    ]);
    const find = spans.find(({ name }) => name === 'find users');
    expect(attribute(find, 'sentry.origin')).toBe('auto.db.mongo');
    expect(attribute(find, 'db.system.name')).toBe('mongodb');
    expect(attribute(find, 'db.namespace')).toBe('shop');
    expect(attribute(find, 'db.collection.name')).toBe('users');
    expect(attribute(find, 'db.operation.name')).toBe('find');
    expect(attribute(find, 'server.address')).toBe('127.0.0.1');
    expect(attribute(find, 'server.port')).toBe(server.port);
    expect(attribute(find, 'db.query.text')).toBe(
      '{"find":"users","filter":{"email":"?","age":{"$gt":"?"}}}',
    );
    expect(
      attribute(
        spans.find(({ name }) => name === 'aggregate users'),
        'db.query.text',
      ),
    ).toBe('{"aggregate":"users","pipeline":[{"$match":{"role":{"$in":["?"]}}}],"cursor":{}}');
    expect(JSON.stringify(spans)).not.toMatch(/ada@example|admin|owner/);
  });

  it('tells what failed and leaves the error as it is', async () => {
    sdk.init();
    const db = await open();
    await expect(inRequest(() => db.collection('broken').find({}).toArray())).rejects.toMatchObject(
      { code: 26 },
    );
    const spans = await segmentsSent(sdk.ingest);
    const span = spans.find(({ name }) => name === 'find broken');
    expect(span?.status).toBe('error');
    expect(attribute(span, 'db.response.status_code')).toBe('26');
  });
});

describe.each([
  ['mongoose', mongoose],
  ['mongoose before it published its work', mongoose8],
])('%s', (_name, library) => {
  it('records what each model is asked, around its commands', async () => {
    sdk.init();
    const connection = await library
      .createConnection(url(), { autoCreate: false, autoIndex: false })
      .asPromise();
    sdk.after(() => connection.close());
    const User = connection.model('User', new library.Schema({ email: String }));
    await inRequest(async () => {
      const query = User.find({ email: 'ada@example.com' }).lean();
      expect(await query).toHaveLength(1);
      await User.aggregate([{ $match: { email: 'ada@example.com' } }]);
      await new User({ email: 'ada@example.com' }).save();
      await User.insertMany([{ email: 'ada@example.com' }]);
      await User.bulkWrite([{ deleteOne: { filter: { email: 'ada@example.com' } } }]);
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  db mongoose.users.find',
      '    db find users',
      '  db mongoose.users.aggregate',
      '    db aggregate users',
      '  db mongoose.users.save',
      '    db insert users',
      '  db mongoose.users.insertMany',
      '    db insert users',
      '  db mongoose.users.bulkWrite',
      '    db delete users',
    ]);
    const find = spans.find(({ name }) => name === 'mongoose.users.find');
    expect(attribute(find, 'sentry.origin')).toBe('auto.db.mongoose');
    expect(attribute(find, 'db.collection.name')).toBe('users');
    expect(attribute(find, 'db.operation.name')).toBe('find');
    expect(attribute(find, 'db.namespace')).toBe('shop');
    expect(attribute(find, 'server.port')).toBe(server.port);
    expect(JSON.stringify(spans)).not.toContain('ada@example');
  });
});
