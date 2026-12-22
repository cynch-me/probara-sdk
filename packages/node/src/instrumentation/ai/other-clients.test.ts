import '../../register.js';
import { Mistral } from '@mistralai/mistralai';
import Groq from 'groq-sdk';
import Together from 'together-ai';
import { describe, expect, it } from 'vitest';
import { RECORD, TOOL_CALL, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const ask = (content: string) => ({
  model: 'open-test',
  messages: [{ role: 'user' as const, content }],
});
const USAGE = { 'usage.input_tokens': 20, 'usage.output_tokens': 9, 'usage.total_tokens': 29 };

async function read(stream: AsyncIterable<unknown>): Promise<number> {
  let count = 0;
  for await (const chunk of stream) if (chunk !== undefined) count += 1;
  return count;
}

describe.each([
  ['Groq', 'groq', 'auto.ai.groq'],
  ['Together', 'together_ai', 'auto.ai.together'],
])('%s', (library, provider, origin) => {
  it('records chats, streams and embeddings', async () => {
    sdk.init(RECORD);
    const server = await models(sdk);
    const client = new (library === 'Groq' ? Groq : (Together as unknown as typeof Groq))({
      baseURL: server.origin,
      apiKey: 'test',
      maxRetries: 0,
    });
    await inRequest(async () => {
      await client.chat.completions.create(ask('hello'));
      expect(
        await read(await client.chat.completions.create({ ...ask('weather?'), stream: true })),
      ).toBe(5);
      await client.embeddings.create({ model: 'embed-test', input: 'a' });
      await expect(client.chat.completions.create(ask('break'))).rejects.toThrow();
    });
    const [asked, streamed, embedded, failed] = await aiSpans(sdk.ingest);
    expect(attribute(asked, 'sentry.origin')).toBe(origin);
    expect(genAi(asked)).toMatchObject({ ...USAGE, 'provider.name': provider });
    expect(genAi(streamed)).toMatchObject({ ...USAGE, 'response.streaming': true });
    expect(parsed(streamed, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ ...TOOL_CALL, id: 'call_1' }] },
    ]);
    expect(embedded?.name).toBe('embeddings embed-test');
    expect(failed?.status).toBe('error');
  });
});

describe('Mistral', () => {
  const connect = async () =>
    new Mistral({ serverURL: (await models(sdk)).origin, apiKey: 'test' });

  it('records chats, streams and embeddings', async () => {
    sdk.init(RECORD);
    const client = await connect();
    await inRequest(async () => {
      const answer = await client.chat.complete({ ...ask('hello'), maxTokens: 30 });
      expect(answer.choices[0]?.message?.content).toBe('It is sunny.');
      expect(await read(await client.chat.stream(ask('hello')))).toBe(4);
      const left = await client.chat.stream(ask('wait'));
      for await (const chunk of left) if (chunk.data.id !== '') break;
      await expect(client.chat.complete(ask('break'))).rejects.toThrow();
      await client.embeddings.create({ model: 'embed-test', inputs: ['a'] });
    });
    const [asked, streamed, left, failed, embedded] = await aiSpans(sdk.ingest);
    expect(attribute(asked, 'sentry.origin')).toBe('auto.ai.mistral');
    expect(genAi(asked)).toMatchObject({
      ...USAGE,
      'provider.name': 'mistral_ai',
      'request.max_tokens': 30,
      'response.finish_reasons': '["stop"]',
    });
    expect(genAi(streamed)).toMatchObject({ ...USAGE, 'request.stream': true });
    expect(parsed(streamed, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'text', content: 'It is sunny.' }] },
    ]);
    expect(attribute(left, 'sentry.status.message')).toBe('cancelled');
    expect(failed?.status).toBe('error');
    expect(embedded?.name).toBe('embeddings embed-test');
  });

  it('records the agents it runs', async () => {
    sdk.init(RECORD);
    const client = await connect();
    const request = { agentId: 'ag_1', messages: [{ role: 'user' as const, content: 'hello' }] };
    await inRequest(async () => {
      await client.agents.complete(request);
      expect(await read(await client.agents.stream(request))).toBe(4);
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map((span) => span.name)).toEqual(Array(2).fill('invoke_agent ag_1'));
    for (const span of spans) {
      expect(genAi(span)).toMatchObject({ ...USAGE, 'agent.name': 'ag_1' });
      expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
        { parts: [{ type: 'text', content: 'It is sunny.' }] },
      ]);
    }
  });

  it('instruments the client of a bundled app, once', async () => {
    sdk.init({ defaultIntegrations: false });
    const client = await connect();
    expect(Probara.instrumentMistralClient(client)).toBe(client);
    Probara.instrumentMistralClient(client);
    await inRequest(() => client.chat.complete(ask('hello')));
    expect(await aiSpans(sdk.ingest)).toHaveLength(1);
  });
});
