/** A call that fails and that nobody awaits stays an unhandled rejection of the app, once. */
import './register.js';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ConverseCommand,
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { createOpenAI } from '@ai-sdk/openai';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import { ChatOpenAI } from '@langchain/openai';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { Mistral } from '@mistralai/mistralai';
import { Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { chat, embed } from '@tanstack/ai';
import { createOpenaiChat, createOpenaiEmbedding } from '@tanstack/ai-openai';
import { initTRPC } from '@trpc/server';
import { TypeSafeClient, noul } from '@typesafe-ai/sdk';
import { generateText } from 'ai';
import DataLoader from 'dataloader';
import Groq from 'groq-sdk';
import { Redis } from 'ioredis5';
import { Kafka, logLevel } from 'kafkajs';
import { MongoClient } from 'mongodb';
import OpenAI from 'openai';
import pg from 'pg';
import postgres from 'postgres';
import postgres3 from 'postgres3';
import Together from 'together-ai';
import { describe, expect, it } from 'vitest';
import { inRequest, models } from '../test/ai.js';
import { sdkFixture } from '../test/fixture.js';
import { startBedrock } from '../test/servers/bedrock.js';
import { startPostgres } from '../test/servers/postgres.js';
import { startRedis } from '../test/servers/redis.js';
import * as Probara from './index.js';

const sdk = sdkFixture();

type Call = () => unknown;
/** Makes what a case calls, against the stub of the models. */
type Make = (origin: string) => Call | Promise<Call>;

const messages = [{ role: 'user' as const, content: 'break' }];
const model = 'model-test';
const key = { apiKey: 'test', maxRetries: 0 };
const refuse = () => Promise.reject(new TypeError('refused'));

const aws = (endpoint: string) => ({
  endpoint,
  region: 'eu-west-1',
  credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'hunter2' },
  maxAttempts: 1,
});

async function bedrock(): Promise<BedrockRuntimeClient> {
  const server = await startBedrock();
  const client = new BedrockRuntimeClient(aws(server.origin));
  sdk.after(() => {
    client.destroy();
    server.close();
  });
  return client;
}

async function database(open: (options: { host: string; port: number; user: string }) => Call) {
  const server = await startPostgres();
  sdk.after(() => {
    server.close();
  });
  return open({ host: '127.0.0.1', port: server.port, user: 'app' });
}

const postgresJs = (library: typeof postgres) => () =>
  database((options) => {
    const sql = library({ ...options, max: 1, fetch_types: false });
    sdk.after(() => sql.end({ timeout: 0 }));
    return () => sql`SELECT 1 FROM broken`.execute();
  });

const CALLS: Readonly<Record<string, Make>> = {
  'Bedrock Converse': async () => {
    const client = await bedrock();
    return () =>
      client.send(
        new ConverseCommand({
          modelId: model,
          messages: [{ role: 'user', content: [{ text: 'break' }] }],
        }),
      );
  },
  'Bedrock InvokeModel': async () => {
    const client = await bedrock();
    const body = JSON.stringify({ messages });
    return () => client.send(new InvokeModelCommand({ modelId: model, body }));
  },
  SQS: () => {
    const client = new SQSClient(aws('http://127.0.0.1:1'));
    return () =>
      client.send(new SendMessageCommand({ QueueUrl: 'http://127.0.0.1:1/q', MessageBody: 'x' }));
  },
  'OpenAI chat': (origin) => {
    const client = new OpenAI({ ...key, baseURL: `${origin}/v1` });
    return () => client.chat.completions.create({ model, messages });
  },
  'OpenAI chat, then': (origin) => {
    const client = new OpenAI({ ...key, baseURL: `${origin}/v1` });
    return () => client.chat.completions.create({ model, messages }).then(() => undefined);
  },
  'OpenAI withResponse': (origin) => {
    const client = new OpenAI({ ...key, baseURL: `${origin}/v1` });
    return () => client.chat.completions.create({ model, messages }).withResponse();
  },
  'OpenAI asResponse': (origin) => {
    const client = new OpenAI({ ...key, baseURL: `${origin}/v1` });
    return () => client.chat.completions.create({ model, messages }).asResponse();
  },
  Anthropic: (origin) => {
    const client = new Anthropic({ ...key, baseURL: origin });
    return () => client.messages.create({ model, max_tokens: 5, messages });
  },
  'Anthropic tool runner': (origin) => {
    const client = new Anthropic({ ...key, baseURL: origin });
    return () =>
      client.beta.messages.toolRunner({ model, max_tokens: 5, messages, tools: [] }).runUntilDone();
  },
  'Google generateContent': (origin) => {
    const client = new GoogleGenAI({ apiKey: 'test', httpOptions: { baseUrl: origin } });
    return () => client.models.generateContent({ model, contents: 'break' });
  },
  'Google stream': (origin) => {
    const client = new GoogleGenAI({ apiKey: 'test', httpOptions: { baseUrl: origin } });
    return () => client.models.generateContentStream({ model, contents: 'break' });
  },
  'Google interactions': (origin) => {
    const client = new GoogleGenAI({ apiKey: 'test', httpOptions: { baseUrl: origin } });
    return () => client.interactions.create({ model, input: 'break' });
  },
  Mistral: (serverURL) => {
    const client = new Mistral({ serverURL, apiKey: 'test' });
    return () => client.chat.complete({ model, messages });
  },
  Groq: (baseURL) => {
    const client = new Groq({ ...key, baseURL });
    return () => client.chat.completions.create({ model, messages });
  },
  Together: (baseURL) => {
    const client = new Together({ ...key, baseURL });
    return () => client.chat.completions.create({ model, messages });
  },
  TypeSafe: (baseURL) => {
    const client = new TypeSafeClient({ baseURL, apiKey: 'test' });
    return () => client.systemOne({ state: 'break', questions: { urgent: noul('Urgent?') } });
  },
  'TanStack chat': (origin) => {
    const adapter = createOpenaiChat('gpt-5.5', 'test', {
      baseURL: `${origin}/v1`,
      maxRetries: 0,
    });
    return () => chat({ adapter, threadId: 't', messages, stream: false });
  },
  'TanStack embed': (origin) => {
    const adapter = createOpenaiEmbedding('text-embedding-3-small', 'test', {
      baseURL: `${origin}/v1`,
      maxRetries: 0,
    });
    return () => embed({ adapter, input: 'break' });
  },
  'Vercel AI': (origin) => {
    const provider = createOpenAI({ apiKey: 'test', baseURL: `${origin}/v1` });
    return () => generateText({ model: provider.chat(model), prompt: 'break', maxRetries: 0 });
  },
  LangChain: (origin) => {
    const client = new ChatOpenAI({
      ...key,
      model,
      useResponsesApi: false,
      configuration: { baseURL: `${origin}/v1` },
    });
    return () => client.invoke('break');
  },
  Mastra: (origin) => {
    const provider = createOpenAI({ apiKey: 'test', baseURL: `${origin}/v1` });
    const guide = new Agent({
      id: 'guide',
      name: 'Guide',
      instructions: 'Be brief',
      model: provider.chat(model),
      maxRetries: 0,
    } as never);
    const agent = new Mastra({ agents: { guide }, logger: false }).getAgent('guide');
    return () => agent.generate('break');
  },
  'pi-durable': () => () =>
    Harness.open(new MemoryStorage(), { models: undefined } as never, undefined as never),
  'Workers AI': () => {
    const binding = Probara.instrumentWorkersAiClient({ run: refuse });
    return () => binding.run();
  },
  traceAgent: () => () => Probara.traceAgent({ name: 'guide' }, refuse),
  traceTool: () => () => Probara.traceTool({ name: 'find' }, refuse),
  startSpan: () => () => Probara.startSpan({ name: 'work' }, refuse),
  tRPC: () => {
    const t = initTRPC.create();
    const fails = t.procedure.use(Probara.trpcMiddleware()).query(refuse);
    const caller = t.router({ fails }).createCaller({});
    return () => caller.fails();
  },
  pg: () =>
    database((options) => {
      const pool = new pg.Pool(options);
      pool.on('error', () => undefined);
      sdk.after(() => pool.end());
      return () => pool.query('SELECT 1 FROM broken');
    }),
  'postgres.js': postgresJs(postgres),
  'postgres.js 3': postgresJs(postgres3 as unknown as typeof postgres),
  MongoDB: () => {
    const client = new MongoClient('mongodb://127.0.0.1:1', { serverSelectionTimeoutMS: 20 });
    sdk.after(() => client.close());
    return () => client.db('shop').collection('users').findOne({});
  },
  // Version 6 silences its commands itself, as soon as anything subscribes to its channel.
  'ioredis 5': async () => {
    const server = await startRedis();
    const client = new Redis({ host: '127.0.0.1', port: server.port, lazyConnect: true });
    client.on('error', () => undefined);
    await client.connect();
    sdk.after(() => {
      client.disconnect();
      server.close();
    });
    return () => client.get('broken');
  },
  'Kafka, one topic': () => {
    const producer = new Kafka({
      brokers: ['127.0.0.1:1'],
      logLevel: logLevel.NOTHING,
      retry: { retries: 0 },
    }).producer();
    return () => producer.send({ topic: 'a', messages: [{ value: 'x' }] });
  },
  'Kafka, many topics': () => {
    const producer = new Kafka({
      brokers: ['127.0.0.1:1'],
      logLevel: logLevel.NOTHING,
      retry: { retries: 0 },
    }).producer();
    const topicMessages = ['a', 'b'].map((topic) => ({ topic, messages: [{ value: 'x' }] }));
    return () => producer.sendBatch({ topicMessages });
  },
  dataloader: () => {
    const loader = new DataLoader<number, number>(refuse);
    return () => loader.load(1);
  },
  'node:fs': () => () => readFile('/no/such/file'),
};

/**
 * How many rejections nobody handled while `call`, never awaited, failed. It waits until `isOver`,
 * and a little longer for what should not come.
 */
async function unhandledIn(
  call: Call,
  isOver: (count: number) => boolean = () => true,
): Promise<number> {
  const own = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  let count = 0;
  process.on('unhandledRejection', () => (count += 1));
  try {
    await inRequest(async () => {
      void call();
      for (let waited = 0; !isOver(count) && waited < 2_000; waited += 10) await sleep(10);
      await sleep(100);
    });
  } finally {
    process.removeAllListeners('unhandledRejection');
    for (const listener of own) process.on('unhandledRejection', listener);
  }
  return count;
}

const failed = (count: number) => count > 0;

describe('a failure nobody awaits', () => {
  it.each(Object.entries(CALLS))('stays unhandled, once: %s', async (_name, make) => {
    const { origin } = await models(sdk);
    expect(await unhandledIn(await make(origin), failed)).toBe(1);
    sdk.init({ integrations: [Probara.fileSystemIntegration()] });
    expect(await unhandledIn(await make(origin), failed)).toBe(1);
  });

  it.each(Object.entries(CALLS))('is handled by who awaits it: %s', async (_name, make) => {
    const { origin } = await models(sdk);
    sdk.init({ integrations: [Probara.fileSystemIntegration()] });
    const call = await make(origin);
    const caught: unknown[] = [];
    const count = await unhandledIn(
      async () => {
        try {
          await call();
        } catch (error) {
          caught.push(error);
        }
      },
      () => caught.length > 0,
    );
    expect(caught).toHaveLength(1);
    expect(count).toBe(0);
  });
});

describe('a promise of the app', () => {
  class Request extends Promise<string> {
    cancelled = false;
    cancel(): string {
      this.cancelled = true;
      return 'cancelled';
    }
  }
  const failing = () => new Request((_resolve, reject) => setTimeout(reject, 5, new Error('no')));
  const trace = <T>(run: () => T): T => Probara.traceTool({ name: 'find' }, run);

  it('keeps its class and its failure, and is handled once it is asked', async () => {
    sdk.init();
    const own = failing();
    expect(await unhandledIn(() => trace(() => own), failed)).toBe(1);
    const asked = failing();
    expect(trace(() => asked)).toBe(asked);
    expect(asked.cancel()).toBe('cancelled');
    expect(asked.cancelled).toBe(true);
    await expect(asked).rejects.toThrow('no');
    for (const handle of [
      (it: Request) => it.catch(() => undefined),
      (it: Request) => Promise.allSettled([it]),
      (it: Request) => it.finally(() => undefined).then(undefined, () => undefined),
    ]) {
      expect(await unhandledIn(() => handle(trace(failing)))).toBe(0);
    }
  });

  it('keeps what the app put on it', async () => {
    sdk.init();
    const answer = trace(() => Object.assign(Promise.resolve(1), { id: 'request-1' }));
    expect(answer.id).toBe('request-1');
    expect(await answer).toBe(1);
  });

  it('is handled by the methods the app put on it', async () => {
    sdk.init();
    const refused = () => Promise.reject<string>(new Error('no'));
    const withHelper = () => {
      const promise = refused();
      return Object.assign(promise, { text: () => promise.catch(() => 'handled') });
    };
    expect(await unhandledIn(() => trace(withHelper).text())).toBe(0);
    expect(await unhandledIn(() => trace(withHelper), failed)).toBe(1);
  });

  it('is not one: an object that is only awaited', async () => {
    sdk.init();
    const lazy = () => ({
      then: (_done: unknown, fail: (error: Error) => void) => {
        fail(new Error('no'));
      },
    });
    expect(await unhandledIn(() => trace(lazy))).toBe(0);
  });
});
