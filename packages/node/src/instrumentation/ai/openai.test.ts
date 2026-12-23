import '../../register.js';
import OpenAI from 'openai';
import OpenAI4 from 'openai4';
import { describe, expect, it } from 'vitest';
import { RECORD, TOOL_CALL, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, tree } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const WEATHER = [{ role: 'user' as const, content: 'weather?' }];
const HELLO = [{ role: 'user' as const, content: 'hello secret' }];
const model = 'gpt-test';

async function connect() {
  const server = await models(sdk);
  const options = { baseURL: `${server.origin}/v1`, apiKey: 'test', maxRetries: 0 };
  return { server, client: new OpenAI(options), old: new OpenAI4(options) };
}

const USAGE = {
  'usage.input_tokens': 20,
  'usage.output_tokens': 9,
  'usage.total_tokens': 29,
  'usage.cache_read.input_tokens': 8,
  'usage.reasoning.output_tokens': 4,
};

describe('OpenAI', () => {
  it('records the model, the tokens and the settings of a chat, and no content', async () => {
    sdk.init();
    const { client } = await connect();
    const answer = await inRequest(() =>
      client.chat.completions.create({
        model,
        messages: [{ role: 'system', content: 'be kind' }, ...HELLO],
        temperature: 0.5,
        max_completion_tokens: 100,
        stop: ['END'],
      }),
    );
    expect(answer.choices[0]?.message.content).toBe('It is sunny.');
    const [span, ...others] = await aiSpans(sdk.ingest);
    expect(others).toEqual([]);
    expect(span?.name).toBe('chat gpt-test');
    expect(span?.status).toBe('ok');
    expect(attribute(span, 'sentry.op')).toBe('gen_ai.chat');
    expect(attribute(span, 'sentry.origin')).toBe('auto.ai.openai');
    expect(genAi(span)).toEqual({
      'operation.name': 'chat',
      'provider.name': 'openai',
      'request.model': 'gpt-test',
      'request.temperature': 0.5,
      'request.max_tokens': 100,
      'request.stop_sequences': '["END"]',
      'response.id': 'chatcmpl-1',
      'response.model': 'gpt-test-2026-01-01',
      'response.finish_reasons': '["stop"]',
      ...USAGE,
    });
  });

  it('records what was asked and answered when it is told to', async () => {
    sdk.init(RECORD);
    const { client } = await connect();
    const tools = [
      { type: 'function' as const, function: { name: 'weather', parameters: { type: 'object' } } },
    ];
    await inRequest(() =>
      client.chat.completions.create({
        model,
        messages: [{ role: 'system', content: 'be kind' }, ...WEATHER],
        tools,
      }),
    );
    const [span] = await aiSpans(sdk.ingest);
    expect(parsed(span, 'gen_ai.system_instructions')).toEqual([
      { type: 'text', content: 'be kind' },
    ]);
    expect(parsed(span, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'weather?' }] },
    ]);
    expect(parsed(span, 'gen_ai.output.messages')).toEqual([
      { role: 'assistant', parts: [{ ...TOOL_CALL, id: 'call_1' }], finish_reason: 'tool_calls' },
    ]);
    expect(parsed(span, 'gen_ai.tool.definitions')).toEqual(tools);
  });

  it.each(['openai', 'openai4'] as const)(
    'ends the span of a stream of %s when the stream ends, with all it said',
    async (version) => {
      sdk.init(RECORD);
      const { client, old } = await connect();
      const api = version === 'openai' ? client : old;
      const chunks = await inRequest(async () => {
        const stream = await api.chat.completions.create({
          model,
          messages: WEATHER,
          stream: true,
          stream_options: { include_usage: true },
        });
        const seen: unknown[] = [];
        for await (const chunk of stream) seen.push(chunk);
        return seen;
      });
      expect(chunks).toHaveLength(5);
      const [span] = await aiSpans(sdk.ingest);
      expect(genAi(span)).toMatchObject({
        ...USAGE,
        'request.stream': true,
        'response.streaming': true,
        'response.finish_reasons': '["tool_calls"]',
        'response.id': 'chatcmpl-1',
      });
      expect(attribute(span, 'gen_ai.response.time_to_first_chunk')).toBeGreaterThan(0);
      expect(parsed(span, 'gen_ai.output.messages')).toEqual([
        { role: 'assistant', parts: [{ ...TOOL_CALL, id: 'call_1' }], finish_reason: 'tool_calls' },
      ]);
    },
  );

  it('records responses and embeddings', async () => {
    sdk.init(RECORD);
    const { client } = await connect();
    await inRequest(async () => {
      await client.responses.create({ model, input: 'weather?', instructions: 'be kind' });
      const stream = await client.responses.create({ model, input: 'hello', stream: true });
      for await (const event of stream) expect(event.type).toContain('response.');
      await client.embeddings.create({ model: 'embed-test', input: ['a', 'b'] });
    });
    const [asked, streamed, embedded] = await aiSpans(sdk.ingest);
    expect(genAi(asked)).toMatchObject({ ...USAGE, 'response.id': 'resp_1' });
    expect(parsed(asked, 'gen_ai.system_instructions')).toEqual([
      { type: 'text', content: 'be kind' },
    ]);
    expect(parsed(asked, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ ...TOOL_CALL, id: 'call_1' }] },
    ]);
    expect(genAi(streamed)).toMatchObject({ ...USAGE, 'response.streaming': true });
    expect(parsed(streamed, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'text', content: 'It is sunny.' }] },
    ]);
    expect(embedded?.name).toBe('embeddings embed-test');
    expect(genAi(embedded)).toMatchObject({
      'usage.input_tokens': 6,
      'operation.name': 'embeddings',
    });
  });

  it('gives the same error to the app, and never its message to Probara', async () => {
    sdk.init(RECORD);
    const { client } = await connect();
    const failure: unknown = await inRequest(() =>
      client.chat.completions
        .create({ model, messages: [{ role: 'user', content: 'break' }] })
        .catch((error: unknown) => error),
    );
    expect(failure).toBeInstanceOf(OpenAI.BadRequestError);
    const [span] = await aiSpans(sdk.ingest);
    expect(span?.status).toBe('error');
    expect(attribute(span, 'error.type')).toBe('BadRequestError');
    expect(attribute(span, 'http.response.status_code')).toBe(400);
    expect(JSON.stringify(span)).not.toContain('refused');
  });

  it('marks a call the app cancels as cancelled, streamed or not', async () => {
    sdk.init();
    const { client, server } = await connect();
    const waiting = { model, messages: [{ role: 'user' as const, content: 'wait' }] };
    await inRequest(async () => {
      const controller = new AbortController();
      const asked = client.chat.completions.create(waiting, { signal: controller.signal });
      setTimeout(() => {
        controller.abort();
      }, 30);
      await expect(asked).rejects.toThrow(OpenAI.APIUserAbortError);
      const broken = await client.chat.completions.create({ ...waiting, stream: true });
      for await (const chunk of broken) if (chunk.id) break;
      const aborted = await client.chat.completions.create({ ...waiting, stream: true });
      setTimeout(() => {
        aborted.controller.abort();
      }, 30);
      for await (const chunk of aborted) expect(chunk.id).toBe('chatcmpl-1');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map((span) => attribute(span, 'sentry.status.message'))).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
    expect(server.closed).toHaveLength(3);
  });

  it('changes nothing of what the app receives', async () => {
    sdk.init();
    const { client } = await connect();
    await inRequest(async () => {
      const promise = client.chat.completions.create({ model, messages: HELLO });
      expect(promise.constructor.name).toBe('APIPromise');
      const { data, response } = await promise.withResponse();
      expect(response.headers.get('x-request-id')).toBe('req_1');
      expect(await promise).toBe(data);
      const raw = await client.chat.completions.create({ model, messages: HELLO }).asResponse();
      expect(await raw.json()).toMatchObject({ id: 'chatcmpl-1' });
      const stream = await client.chat.completions.create({ model, messages: HELLO, stream: true });
      const [left, right] = stream.tee();
      const text = async (part: typeof left) => {
        let all = '';
        for await (const chunk of part) all += chunk.choices[0]?.delta.content ?? '';
        return all;
      };
      expect(await Promise.all([text(left), text(right)])).toEqual([
        'It is sunny.',
        'It is sunny.',
      ]);
      const helper = client.chat.completions.stream({ model, messages: HELLO });
      expect(await helper.finalContent()).toBe('It is sunny.');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans).toHaveLength(4);
    expect(spans.map((span) => span.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('records a call outside any span as a trace of its own', async () => {
    sdk.init();
    const { client } = await connect();
    await client.chat.completions.create({ model, messages: HELLO });
    const [span] = await aiSpans(sdk.ingest);
    expect(span?.is_segment).toBe(true);
  });

  it('asks a function whether to record each call, and records nothing if it throws', async () => {
    sdk.init({
      integrations: [
        Probara.openAiIntegration({
          recordInputs: ({ model }) => model === 'gpt-open',
          recordOutputs: () => {
            throw new Error('no');
          },
        }),
      ],
    });
    const { client } = await connect();
    await inRequest(async () => {
      await client.chat.completions.create({ model: 'gpt-open', messages: HELLO });
      await client.chat.completions.create({ model, messages: HELLO });
    });
    const [open, closed] = await aiSpans(sdk.ingest);
    expect(attribute(open, 'gen_ai.input.messages')).toContain('hello secret');
    expect(attribute(open, 'gen_ai.output.messages')).toBeUndefined();
    expect(attribute(closed, 'gen_ai.input.messages')).toBeUndefined();
  });

  it('replaces media with a marker and shortens what is too long', async () => {
    sdk.init(RECORD);
    const { client } = await connect();
    const image = 'iVBORw0KGgo'.repeat(50);
    await inRequest(() =>
      client.chat.completions.create({
        model,
        messages: [
          ...Array.from({ length: 12 }, (_, index) => ({
            role: 'user' as const,
            content: `${String(index)} ${'long '.repeat(5000)}`,
          })),
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: `data:image/png;base64,${image}` } },
              { type: 'input_audio', input_audio: { data: image, format: 'wav' } },
            ],
          },
        ],
      }),
    );
    const [span] = await aiSpans(sdk.ingest);
    const text = String(attribute(span, 'gen_ai.input.messages'));
    expect(text.length).toBeLessThan(101_000);
    expect(text).not.toContain('iVBORw0KGgo');
    expect(text).toContain('[media image/png, 412 bytes]');
    expect(text).toContain('[media wav, 412 bytes]');
    expect(text).toMatch(/\[truncated \d+ characters\]/);
    expect(text).toMatch(/\[\d+ earlier messages omitted\]/);
    expect(parsed(span, 'gen_ai.input.messages')).toBeInstanceOf(Array);
  });

  it('instruments the client of a bundled app, once', async () => {
    sdk.init({ integrations: (defaults) => defaults.filter(({ name }) => name !== 'OpenAI') });
    const { client } = await connect();
    const instrumented = Probara.instrumentOpenAiClient(client, { recordInputs: true });
    expect(instrumented).toBe(client);
    Probara.instrumentOpenAiClient(client, { recordInputs: true });
    await inRequest(() => client.chat.completions.create({ model, messages: HELLO }));
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual(['gen_ai.chat chat gpt-test']);
    expect(attribute(spans[0], 'gen_ai.input.messages')).toContain('hello secret');
  });

  it('records one call when both the client and the library are instrumented', async () => {
    sdk.init();
    const { client } = await connect();
    Probara.instrumentOpenAiClient(client);
    await inRequest(() => client.chat.completions.create({ model, messages: HELLO }));
    expect(await aiSpans(sdk.ingest)).toHaveLength(1);
  });

  it('records the conversations it creates and the decisions it takes', async () => {
    sdk.init(RECORD);
    const { client } = await connect();
    await inRequest(async () => {
      expect((await client.conversations.create({})).id).toBe('conv_1');
      const decided = await client.decisions.create({
        model,
        input: 'the server is down',
        questions: [{ type: 'predicate', name: 'urgent', instructions: 'Is it urgent?' }],
      });
      expect(decided.answers).toHaveLength(1);
    });
    const [created, decided] = await aiSpans(sdk.ingest);
    expect(created?.name).toBe('chat');
    expect(genAi(created)).toMatchObject({ 'conversation.id': 'conv_1' });
    expect(decided?.name).toBe('decide gpt-test');
    expect(attribute(decided, 'sentry.op')).toBe('gen_ai.decide');
    expect(genAi(decided)).toMatchObject({
      'provider.name': 'openai',
      'response.model': 'gpt-test-001',
      'usage.input_tokens': 12,
      'usage.output_tokens': 3,
      'usage.total_tokens': 15,
    });
    expect(parsed(decided, 'gen_ai.input.messages')).toEqual([
      {
        role: 'user',
        parts: [
          { type: 'text', content: 'the server is down' },
          {
            type: 'questions',
            questions: [{ type: 'predicate', name: 'urgent', instructions: 'Is it urgent?' }],
          },
        ],
      },
    ]);
    expect(parsed(decided, 'gen_ai.output.messages')).toEqual([
      {
        role: 'assistant',
        parts: [
          {
            type: 'answers',
            answers: [{ type: 'predicate', name: 'urgent', probability: 0.9 }],
          },
        ],
      },
    ]);
  });

  it('keeps the spans of the clients withOptions makes, with the same options', async () => {
    sdk.init({ defaultIntegrations: false });
    const { client } = await connect();
    Probara.instrumentOpenAiClient(client, { recordInputs: true });
    const slower = client.withOptions({ timeout: 5000 });
    const slowest = slower.withOptions({ timeout: 9000 });
    expect(slowest).toBeInstanceOf(OpenAI);
    expect(slowest.timeout).toBe(9000);
    await inRequest(async () => {
      for (const made of [client, slower, slowest]) {
        await made.chat.completions.create({ model, messages: HELLO });
      }
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans).toHaveLength(3);
    for (const span of spans) {
      expect(parsed(span, 'gen_ai.input.messages')).toMatchObject([{ role: 'user' }]);
    }
  });
});
