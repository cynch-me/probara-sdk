/** The binding exists only inside Workers: this one is a small fake with its documented shape. */
import { describe, expect, it } from 'vitest';
import { RECORD, aiSpans, genAi, inRequest, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const LLAMA = '@cf/meta/llama-test';
const encoder = new TextEncoder();

function bytes(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const left = [...chunks];
  return new ReadableStream({
    type: 'bytes',
    pull(controller) {
      const next = left.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(encoder.encode(next));
    },
  });
}

class Ai {
  readonly #name = 'binding';
  aiGatewayLogId: string | null = 'log_1';

  gateway(id: string): string {
    return `${this.#name}/${id}`;
  }

  async run(model: string, inputs: Record<string, unknown>, options: Record<string, unknown> = {}) {
    await Promise.resolve(this.#name);
    if (inputs['prompt'] === 'break') throw new TypeError('secret prompt refused');
    if (options['returnRawResponse'] === true) return new Response('{"response":"raw"}');
    if (inputs['stream'] === true) {
      return inputs['prompt'] === 'openai'
        ? bytes([
            'data: {"id":"c1","model":"m1","choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n',
            'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
          ])
        : bytes([
            'data: {"response":"It is "}\n\ndata: {"resp',
            'onse":"sunny."}\n\n',
            'data: {"response":"","tool_calls":[{"name":"weather","arguments":{"city":"Lisbon"}}],"usage":{"prompt_tokens":20,"completion_tokens":9,"total_tokens":29}}\n\ndata: [DONE]\n\n',
          ]);
    }
    if (inputs['text'] !== undefined) return { shape: [1, 2], data: [[0.1, 0.2]] };
    if (inputs['questions'] !== undefined) {
      return {
        model: 'jev-001',
        answers: { ok: { noul: 1 } },
        usage: { input_tokens: 4, output_tokens: 1 },
      };
    }
    if (inputs['schema'] !== undefined)
      return { result: { total: 12 }, usage: { input_tokens: 5, output_tokens: 2 } };
    return {
      response: 'It is sunny.',
      tool_calls: [{ name: 'weather', arguments: { city: 'Lisbon' } }],
      usage: { prompt_tokens: 20, completion_tokens: 9, total_tokens: 29 },
      echoed: model,
    };
  }
}

const USAGE = { 'usage.input_tokens': 20, 'usage.output_tokens': 9, 'usage.total_tokens': 29 };
const SAID = [
  {
    role: 'assistant',
    parts: [
      { type: 'text', content: 'It is sunny.' },
      { type: 'tool_call', name: 'weather' },
    ],
  },
];

describe('Workers AI', () => {
  it('records what each kind of model is asked and answers', async () => {
    sdk.init(RECORD);
    const ai = Probara.instrumentWorkersAiClient(new Ai());
    expect(ai).toBeInstanceOf(Ai);
    expect(ai.gateway('main')).toBe('binding/main');
    expect(ai.aiGatewayLogId).toBe('log_1');
    await inRequest(async () => {
      expect(
        await ai.run(LLAMA, {
          messages: [
            { role: 'system', content: 'be kind' },
            { role: 'user', content: 'hello' },
          ],
          max_tokens: 40,
        }),
      ).toMatchObject({ response: 'It is sunny.' });
      await ai.run('@cf/baai/bge-test', { text: ['a'] });
      await ai.run('typesafe/jev-1', { state: 'down', questions: { ok: {} } });
      await ai.run('@cf/cloudflare/clairic-1', { schema: {}, text: undefined, prompt: 'bill' });
    });
    const [asked, embedded, decided, extracted] = await aiSpans(sdk.ingest);
    expect(asked?.name).toBe(`chat ${LLAMA}`);
    expect(attribute(asked, 'sentry.origin')).toBe('auto.ai.cloudflare.workers_ai');
    expect(genAi(asked)).toMatchObject({
      ...USAGE,
      'provider.name': 'cloudflare.workers_ai',
      'request.max_tokens': 40,
    });
    expect(parsed(asked, 'gen_ai.system_instructions')).toEqual([
      { type: 'text', content: 'be kind' },
    ]);
    expect(parsed(asked, 'gen_ai.input.messages')).toMatchObject([{ role: 'user' }]);
    expect(parsed(asked, 'gen_ai.output.messages')).toMatchObject(SAID);
    expect(embedded?.name).toBe('embeddings @cf/baai/bge-test');
    expect(decided?.name).toBe('decide typesafe/jev-1');
    expect(genAi(decided)).toMatchObject({ 'response.model': 'jev-001', 'usage.input_tokens': 4 });
    expect(parsed(decided, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'answers', answers: { ok: { noul: 1 } } }] },
    ]);
    expect(extracted?.name).toBe('extract @cf/cloudflare/clairic-1');
    expect(genAi(extracted)).toMatchObject({ 'usage.input_tokens': 5 });
  });

  it('follows a stream to its end, even inside the response of a worker', async () => {
    sdk.init(RECORD);
    const ai = Probara.instrumentWorkersAiClient(new Ai());
    await inRequest(async () => {
      const stream = (await ai.run(LLAMA, { prompt: 'hello', stream: true })) as ReadableStream;
      expect(await new Response(stream).text()).toContain('data: [DONE]');
      const chat = (await ai.run(LLAMA, { prompt: 'openai', stream: true })) as ReadableStream;
      const reader = chat.getReader({ mode: 'byob' });
      let isDone = false;
      while (!isDone) ({ done: isDone } = await reader.read(new Uint8Array(4096)));
      const left = (await ai.run(LLAMA, { prompt: 'hello', stream: true })) as ReadableStream;
      for await (const chunk of left) if (chunk !== undefined) break;
    });
    const [streamed, chat, left] = await aiSpans(sdk.ingest);
    expect(genAi(streamed)).toMatchObject({
      ...USAGE,
      'request.stream': true,
      'response.streaming': true,
    });
    expect(parsed(streamed, 'gen_ai.output.messages')).toMatchObject(SAID);
    expect(genAi(chat)).toMatchObject({
      'response.model': 'm1',
      'response.finish_reasons': '["stop"]',
      'usage.input_tokens': 2,
    });
    expect(parsed(chat, 'gen_ai.output.messages')).toMatchObject([{ parts: [{ content: 'Hi' }] }]);
    expect(attribute(left, 'sentry.status.message')).toBe('cancelled');
  });

  it('leaves a raw response to the app, marks failures and records no content unless asked', async () => {
    sdk.init();
    const ai = Probara.instrumentWorkersAiClient(Probara.instrumentWorkersAiClient(new Ai()));
    await inRequest(async () => {
      const raw = (await ai.run(
        LLAMA,
        { prompt: 'secret' },
        { returnRawResponse: true },
      )) as Response;
      expect(await raw.json()).toEqual({ response: 'raw' });
      await expect(ai.run(LLAMA, { prompt: 'break' })).rejects.toThrow(TypeError);
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans).toHaveLength(2);
    expect(spans[1]?.status).toBe('error');
    expect(genAi(spans[1])).toMatchObject({ 'error.type': 'TypeError' });
    expect(JSON.stringify(spans)).not.toContain('secret');
  });
});
