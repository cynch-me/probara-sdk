import '../../register.js';
import Anthropic from '@anthropic-ai/sdk';
import Anthropic0 from 'anthropic0';
import { describe, expect, it } from 'vitest';
import { RECORD, TOOL_CALL, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const ask = (content: string) => ({
  model: 'claude-test',
  max_tokens: 50,
  messages: [{ role: 'user' as const, content }],
});

async function connect(version = 'new') {
  const server = await models(sdk);
  const options = { baseURL: server.origin, apiKey: 'test', maxRetries: 0 };
  return version === 'new' ? new Anthropic(options) : new Anthropic0(options);
}

interface TextClient {
  completions: {
    create(request: object & { stream: true }): Promise<AsyncIterable<{ completion: string }>>;
    create(request: object): Promise<{ completion: string }>;
  };
}

const USAGE = {
  'usage.input_tokens': 20,
  'usage.output_tokens': 9,
  'usage.total_tokens': 29,
  'usage.cache_read.input_tokens': 8,
  'usage.cache_creation.input_tokens': 2,
};

describe('Anthropic', () => {
  it.each(['new', 'old'])('records messages and streams of the %s SDK', async (version) => {
    sdk.init(RECORD);
    const client = await connect(version);
    await inRequest(async () => {
      const answer = await client.messages.create({ ...ask('hello'), system: 'be kind' });
      expect(answer.content).toMatchObject([{ type: 'text', text: 'It is sunny.' }]);
      const stream = await client.messages.create({ ...ask('weather?'), stream: true });
      for await (const event of stream) expect(event.type).toBeTruthy();
      const helper = client.messages.stream(ask('hello'));
      expect(await helper.finalText()).toBe('It is sunny.');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map((span) => span.name)).toEqual(Array(3).fill('chat claude-test'));
    const [asked, streamed, helped] = spans;
    expect(attribute(asked, 'sentry.origin')).toBe('auto.ai.anthropic');
    expect(genAi(asked)).toMatchObject({
      ...USAGE,
      'provider.name': 'anthropic',
      'request.max_tokens': 50,
      'response.model': 'claude-test-2026',
      'response.finish_reasons': '["end_turn"]',
    });
    expect(parsed(asked, 'gen_ai.system_instructions')).toEqual([
      { type: 'text', content: 'be kind' },
    ]);
    expect(genAi(streamed)).toMatchObject({ ...USAGE, 'response.finish_reasons': '["tool_use"]' });
    expect(parsed(streamed, 'gen_ai.output.messages')).toEqual([
      { role: 'assistant', parts: [{ ...TOOL_CALL, id: 'toolu_1' }], finish_reason: 'tool_use' },
    ]);
    expect(genAi(helped)).toMatchObject({ ...USAGE, 'response.streaming': true });
  });

  it('marks failed and cancelled calls, and gives the app its error', async () => {
    sdk.init();
    const client = await connect();
    await inRequest(async () => {
      await expect(client.messages.create(ask('break'))).rejects.toThrow(Anthropic.BadRequestError);
      const stream = await client.messages.create({ ...ask('wait'), stream: true });
      for await (const event of stream) if (event.type === 'content_block_delta') break;
    });
    const [failed, cancelled] = await aiSpans(sdk.ingest);
    expect(failed?.status).toBe('error');
    expect(attribute(failed, 'error.type')).toBe('BadRequestError');
    expect(attribute(cancelled, 'sentry.status.message')).toBe('cancelled');
    expect(genAi(cancelled)).toMatchObject({ 'usage.input_tokens': 20 });
  });

  it('instruments the client of a bundled app, once', async () => {
    sdk.init({ defaultIntegrations: false });
    const client = await connect();
    expect(Probara.instrumentAnthropicClient(client)).toBe(client);
    Probara.instrumentAnthropicClient(client);
    await inRequest(() => client.messages.create(ask('hello')));
    expect(await aiSpans(sdk.ingest)).toHaveLength(1);
  });

  it('records the text completions of the old SDK, and their streams', async () => {
    sdk.init(RECORD);
    const client = (await connect('old')) as unknown as TextClient;
    const request = { model: 'claude-old', max_tokens_to_sample: 40, prompt: 'Human: hello' };
    await inRequest(async () => {
      expect((await client.completions.create(request)).completion).toBe('It is sunny.');
      const stream = await client.completions.create({ ...request, stream: true });
      let text = '';
      for await (const event of stream) text += event.completion;
      expect(text).toBe('It is sunny.');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map((span) => span.name)).toEqual(Array(2).fill('chat claude-old'));
    for (const span of spans) {
      expect(genAi(span)).toMatchObject({
        'provider.name': 'anthropic',
        'request.max_tokens': 40,
        'response.id': 'compl_1',
        'response.finish_reasons': '["stop_sequence"]',
      });
      expect(parsed(span, 'gen_ai.input.messages')).toEqual([
        { role: 'user', parts: [{ type: 'text', content: 'Human: hello' }] },
      ]);
      expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
        { parts: [{ type: 'text', content: 'It is sunny.' }] },
      ]);
    }
  });

  it('keeps the spans of the clients withOptions makes', async () => {
    sdk.init({ defaultIntegrations: false });
    const client = Probara.instrumentAnthropicClient(await connect());
    await inRequest(() => client.withOptions({ timeout: 5000 }).messages.create(ask('hello')));
    expect(await aiSpans(sdk.ingest)).toHaveLength(1);
  });
});
