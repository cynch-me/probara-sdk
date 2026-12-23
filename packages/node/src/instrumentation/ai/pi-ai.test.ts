import '../../register.js';
import { stream as streamResponses } from '@earendil-works/pi-ai/api/openai-responses';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { complete, stream, type Model } from '@earendil-works/pi-ai/compat';
import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import { normalizeContext } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { RECORD, TOOL_CALL, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, tree } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const options = { apiKey: 'test' };

function modelAt<T extends 'openai-completions' | 'openai-responses'>(
  origin: string,
  api: T,
): Model<T> {
  return {
    id: 'gpt-test',
    name: 'Test',
    api,
    provider: 'openai',
    baseUrl: `${origin}/v1`,
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 1000,
  };
}

async function connect() {
  const { origin, requests } = await models(sdk);
  const model = modelAt(origin, 'openai-completions');
  const client = createModels();
  client.setProvider(
    createProvider({
      id: 'openai',
      auth: { apiKey: { name: 'key', resolve: () => Promise.resolve({ auth: options }) } },
      models: [model],
      api: openAICompletionsApi(),
    }),
  );
  return { client, model, origin, requests };
}

const ask = (content: string) => ({
  systemPrompt: 'Be brief.',
  messages: [{ role: 'user' as const, content, timestamp: 1 }],
});

const CHAT = 'gen_ai.chat chat gpt-test';

describe('pi-ai', () => {
  it('traces a streamed and a whole answer once, whatever client is below', async () => {
    sdk.init();
    const { client, model, requests } = await connect();
    await inRequest(async () => {
      const events: string[] = [];
      for await (const { type } of client.stream(model, ask('secret'))) events.push(type);
      expect(events.at(-1)).toBe('done');
      const { content } = await client.complete(model, ask('secret'), { temperature: 0.5 });
      expect(content).toMatchObject([{ type: 'text', text: 'It is sunny.' }]);
    });
    expect(requests).toHaveLength(2);
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([CHAT, CHAT]);
    const [streamed, whole] = spans;
    expect(genAi(streamed)).toEqual({
      'operation.name': 'chat',
      'provider.name': 'openai',
      'request.model': 'gpt-test',
      'response.id': 'chatcmpl-1',
      'response.model': 'gpt-test-2026-01-01',
      'response.finish_reasons': '["stop"]',
      'response.streaming': true,
      'response.time_to_first_chunk': expect.any(Number) as number,
      'usage.input_tokens': 20,
      'usage.output_tokens': 9,
      'usage.total_tokens': 29,
      'usage.cache_read.input_tokens': 8,
      'usage.cache_creation.input_tokens': 0,
      'usage.reasoning.output_tokens': 4,
    });
    expect(attribute(streamed, 'sentry.origin')).toBe('auto.ai.pi_ai');
    expect(genAi(whole)).toMatchObject({ 'request.temperature': 0.5 });
    expect(genAi(whole)).not.toHaveProperty(['response.streaming']);
    expect(JSON.stringify(spans)).not.toMatch(/secret|Be brief/);
  });

  it('records what was asked and answered when it is told to', async () => {
    sdk.init(RECORD);
    const { model } = await connect();
    const context = ask('How is the weather in Lisbon?');
    const answered = await inRequest(() => complete(model, context, options));
    expect(answered.stopReason).toBe('toolUse');
    const [span] = await aiSpans(sdk.ingest);
    expect(parsed(span, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'How is the weather in Lisbon?' }] },
    ]);
    expect(attribute(span, 'gen_ai.system_instructions')).toContain('Be brief.');
    expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
      {
        role: 'assistant',
        parts: [{ ...TOOL_CALL, id: 'call_1', arguments: { city: 'Lisbon' } }],
        finish_reason: 'toolUse',
      },
    ]);
  });

  it('marks a failure and an abort, which the library answers without throwing', async () => {
    sdk.init();
    const { client, model } = await connect();
    await inRequest(async () => {
      expect((await stream(model, ask('break'), options).result()).stopReason).toBe('error');
      const signal = AbortSignal.abort();
      expect((await client.complete(model, ask('hello'), { signal })).stopReason).toBe('aborted');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map((span) => attribute(span, 'sentry.status.message'))).toEqual([
      'internal_error',
      'cancelled',
    ]);
    expect(JSON.stringify(spans)).not.toContain('secret prompt');
  });

  it('traces an API module that the app calls by itself', async () => {
    sdk.init();
    const { origin } = await connect();
    const model = modelAt(origin, 'openai-responses');
    await inRequest(() => streamResponses(model, normalizeContext(ask('hello')), options).result());
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([CHAT]);
    expect(attribute(spans[0], 'sentry.origin')).toBe('auto.ai.pi_ai');
  });

  it('instruments the models of a bundled app by hand, and never twice', async () => {
    sdk.init();
    const { client, model } = await connect();
    const instrumented = Probara.instrumentPiAiClient(client, { recordInputs: true });
    expect(instrumented).toBe(client);
    await inRequest(() => instrumented.complete(model, ask('hello')));
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([CHAT]);
    expect(attribute(spans[0], 'gen_ai.input.messages')).toBeDefined();
  });
});
