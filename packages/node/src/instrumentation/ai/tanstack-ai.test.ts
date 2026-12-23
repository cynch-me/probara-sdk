import '../../register.js';
import { chat, decide, embed, generateSpeech, summarize, toolDefinition } from '@tanstack/ai';
import { BaseTTSAdapter } from '@tanstack/ai/adapters';
import {
  createOpenaiChat,
  createOpenaiDecider,
  createOpenaiEmbedding,
  createOpenaiSummarize,
} from '@tanstack/ai-openai';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RECORD, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, eventsSent, tree, type SentSpan } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const MODEL = 'gpt-5.5';

async function connect() {
  const { origin, requests } = await models(sdk);
  const config = { baseURL: `${origin}/v1`, maxRetries: 0 };
  /** The adapter with the client of the provider, which the SDK instruments too, below it. */
  const over = <T extends object>(adapter: T): T =>
    Object.assign(adapter, { client: new OpenAI({ ...config, apiKey: 'test' }) });
  return { config, requests, over, adapter: over(createOpenaiChat(MODEL, 'test', config)) };
}

const weather = (run: (city: string) => string) =>
  toolDefinition({
    name: 'weather',
    description: 'Says the weather',
    inputSchema: z.object({ city: z.string() }),
  }).server(({ city }) => run(city));

const user = (content: string) => [{ role: 'user' as const, content }];
const named = (spans: readonly SentSpan[], name: string) =>
  spans.find((span) => span.name.startsWith(name));

async function textOf(stream: AsyncIterable<{ type: string; delta?: unknown }>) {
  let text = '';
  for await (const chunk of stream) {
    if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += String(chunk.delta);
  }
  return text;
}

type Adapter = Awaited<ReturnType<typeof connect>>['adapter'];

describe('TanStack AI', () => {
  it('nests the calls of the model and the tools in the run that made them', async () => {
    sdk.init();
    const { adapter, requests } = await connect();
    const said = await inRequest(() =>
      textOf(
        chat({
          adapter,
          threadId: 'thread-1',
          messages: user('How is the weather in Lisbon?'),
          tools: [
            weather((city) =>
              Probara.startSpan({ name: 'lookup', op: 'test' }, () => `secret of ${city}`),
            ),
          ],
        }),
      ),
    );
    expect(said).toBe('It is sunny.');
    expect(requests).toHaveLength(2);
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      `  gen_ai.chat chat ${MODEL}`,
      '  gen_ai.execute_tool execute_tool weather',
      `  gen_ai.chat chat ${MODEL}`,
    ]);
    expect(genAi(named(spans, 'chat'))).toMatchObject({
      'provider.name': 'openai',
      'request.model': MODEL,
      'response.model': `${MODEL}-2026-01-01`,
      'response.streaming': true,
      'response.finish_reasons': '["tool_calls"]',
      'conversation.id': 'thread-1',
      'usage.input_tokens': 20,
      'usage.output_tokens': 9,
      'usage.total_tokens': 29,
      'usage.cache_read.input_tokens': 8,
      'usage.reasoning.output_tokens': 4,
    });
    expect(genAi(named(spans, 'execute_tool'))).toMatchObject({
      'tool.name': 'weather',
      'tool.description': 'Says the weather',
      'tool.call.id': 'call_1',
      'conversation.id': 'thread-1',
    });
    expect(spans.map((span) => attribute(span, 'sentry.origin'))).toEqual(
      spans.map(() => 'auto.ai.tanstack_ai'),
    );
    expect(JSON.stringify(spans)).not.toMatch(/secret|Lisbon/);
  });

  it('records what was asked and answered when it is told to', async () => {
    sdk.init(RECORD);
    const { adapter } = await connect();
    const said = await inRequest(() =>
      chat({
        adapter,
        threadId: 'thread-1',
        messages: user('How is the weather in Lisbon?'),
        systemPrompts: ['Be brief.'],
        tools: [weather(() => 'clear')],
        stream: false,
      }),
    );
    expect(said.text).toBe('It is sunny.');
    const spans = await aiSpans(sdk.ingest);
    const [first] = spans.filter((span) => span.name.startsWith('chat'));
    expect(parsed(first, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'How is the weather in Lisbon?' }] },
    ]);
    expect(String(attribute(first, 'gen_ai.system_instructions'))).toContain('Be brief.');
    expect(parsed(first, 'gen_ai.tool.definitions')).toMatchObject([{ name: 'weather' }]);
    expect(parsed(first, 'gen_ai.output.messages')).toMatchObject([
      { role: 'assistant', parts: [{ type: 'tool_call', id: 'call_1', name: 'weather' }] },
    ]);
    expect(genAi(named(spans, 'execute_tool'))).toMatchObject({
      'tool.call.arguments': '{"city":"Lisbon"}',
      'tool.call.result': 'clear',
    });
    expect(parsed(named(spans, 'invoke_agent'), 'gen_ai.output.messages')).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'It is sunny.' }] },
    ]);
  });

  it('traces the call that asks for a structured answer', async () => {
    sdk.init(RECORD);
    class Structured {
      readonly kind = 'text';
      readonly name = 'fake';
      readonly model = 'structured-1';
      readonly #said = '{"sky":"clear"}';
      async *chatStream() {
        await Promise.resolve();
        yield { type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' };
        yield { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: this.#said };
        yield { type: 'TEXT_MESSAGE_END', messageId: 'm' };
        yield { type: 'RUN_FINISHED', runId: 'r', threadId: 't', finishReason: 'stop' };
      }
      structuredOutput() {
        return Promise.resolve({
          data: { sky: 'clear' },
          rawText: this.#said,
          usage: { promptTokens: 7, completionTokens: 2, totalTokens: 9 },
        });
      }
    }
    const answer = await inRequest(() =>
      chat({
        adapter: Object.freeze(new Structured()) as unknown as Adapter,
        threadId: 't',
        messages: user('sky?'),
        outputSchema: z.object({ sky: z.string() }),
      }),
    );
    expect(answer).toMatchObject({ sky: 'clear' });
    const again = await inRequest(() =>
      chat({
        adapter: new Structured() as unknown as Adapter,
        threadId: 't',
        messages: user('sky?'),
        outputSchema: z.object({ sky: z.string() }),
      }),
    );
    expect(again).toMatchObject({ sky: 'clear' });
    const spans = await aiSpans(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      'gen_ai.invoke_agent invoke_agent',
      '  gen_ai.chat chat structured-1',
    ]);
    expect(genAi(named(spans, 'chat'))).toMatchObject({
      'usage.input_tokens': 7,
      'usage.output_tokens': 2,
    });
    expect(parsed(named(spans, 'chat'), 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'text', content: '{"sky":"clear"}' }] },
    ]);
  });

  it('gives the model the failure of a tool, and reports it', async () => {
    sdk.init();
    const { adapter } = await connect();
    const tools = [
      weather(() => {
        throw new TypeError('no sky');
      }),
    ];
    const said = await inRequest(() =>
      chat({ adapter, threadId: 't', messages: user('weather?'), tools, stream: false }),
    );
    expect(said.text).toBe('It is sunny.');
    const tool = named(await aiSpans(sdk.ingest), 'execute_tool');
    expect(tool?.status).toBe('error');
    expect(attribute(tool, 'error.type')).toBe('TypeError');
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]).toMatchObject({ type: 'TypeError', value: 'no sky' });
  });

  it('names the failure of the provider, and leaves it to the app', async () => {
    sdk.init();
    const { adapter } = await connect();
    await inRequest(async () => {
      await expect(
        chat({ adapter, threadId: 't', messages: user('break'), stream: false }),
      ).rejects.toThrow();
      const types: string[] = [];
      for await (const { type } of chat({ adapter, threadId: 't', messages: user('break') })) {
        types.push(type);
      }
      expect(types).toContain('RUN_ERROR');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map(({ name, status }) => `${name} ${status}`).toSorted()).toEqual([
      `chat ${MODEL} error`,
      `chat ${MODEL} error`,
      'invoke_agent error',
      'invoke_agent error',
    ]);
    expect(JSON.stringify(spans)).not.toContain('secret prompt');
  });

  it('ends the run of an app that stops reading', async () => {
    sdk.init();
    const { adapter } = await connect();
    await inRequest(async () => {
      for await (const event of chat({ adapter, threadId: 't', messages: user('hello') })) {
        const type: string = event.type;
        if (type === 'TEXT_MESSAGE_CONTENT') break;
      }
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      `  gen_ai.chat chat ${MODEL}`,
    ]);
    expect(spans.map((span) => attribute(span, 'sentry.status.message'))).toEqual([
      'cancelled',
      'cancelled',
    ]);
  });

  it('traces the other activities once each', async () => {
    sdk.init(RECORD);
    const { config, over } = await connect();
    class Voice extends BaseTTSAdapter<'voice-1'> {
      readonly name = 'fake';
      generateSpeech() {
        return Promise.resolve({ id: 's1', model: 'voice-1', audio: 'AAAA', format: 'mp3' });
      }
    }
    await inRequest(async () => {
      const { embeddings } = await embed({
        adapter: over(createOpenaiEmbedding('text-embedding-3-small', 'test', config)),
        input: ['one', 'two'],
      });
      expect(embeddings).toHaveLength(2);
      const { summary } = await summarize({
        adapter: createOpenaiSummarize(MODEL, 'test', config),
        threadId: 'thread-2',
        text: 'A long text',
      });
      expect(summary).toBe('It is sunny.');
      const { urgent } = await decide({
        adapter: createOpenaiDecider('gpt-6-luna', 'test', config),
        state: 'It is down',
        questions: { urgent: { type: 'noul', instructions: 'Is it urgent?' } as const },
      });
      expect(urgent).toBeDefined();
      const types: string[] = [];
      const speech = generateSpeech({
        adapter: new Voice('voice-1'),
        threadId: 'thread-3',
        text: 'Good morning',
        stream: true,
      });
      for await (const { type } of speech) types.push(type);
      expect(types).toEqual(['RUN_STARTED', 'CUSTOM', 'RUN_FINISHED']);
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.embeddings embeddings text-embedding-3-small',
      `gen_ai.generate_content generate_content ${MODEL}`,
      'gen_ai.decide decide gpt-6-luna',
      'gen_ai.generate_content generate_content voice-1',
    ]);
    const [embedding, summary, decision, speech] = spans;
    expect(genAi(embedding)).toMatchObject({ 'usage.input_tokens': 6 });
    expect(parsed(summary, 'gen_ai.input.messages')).toMatchObject([
      { parts: [{ type: 'text', content: 'A long text' }] },
    ]);
    expect(parsed(summary, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'text', content: 'It is sunny.' }] },
    ]);
    expect(genAi(decision)).toMatchObject({ 'usage.input_tokens': 12, 'usage.output_tokens': 3 });
    expect(genAi(speech)).toMatchObject({ 'provider.name': 'fake', 'conversation.id': 'thread-3' });
    expect(JSON.stringify(speech)).not.toContain('AAAA');
  });

  it('instruments the functions of a bundled app by hand, and never twice', async () => {
    sdk.init({ integrations: (defaults) => defaults.filter(({ name }) => name !== 'TanStackAI') });
    const { adapter, config, over } = await connect();
    const ai = Probara.instrumentTanStackAi({ chat, embed }, { recordInputs: true });
    const words = {
      adapter: over(createOpenaiEmbedding('text-embedding-3-small', 'test', config)),
      input: 'one',
    };
    await inRequest(async () => {
      await embed(words);
      await ai.embed(words);
      await ai.chat({ adapter, threadId: 't', messages: user('hello'), stream: false });
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.embeddings embeddings text-embedding-3-small',
      'gen_ai.embeddings embeddings text-embedding-3-small',
      'gen_ai.invoke_agent invoke_agent',
      `  gen_ai.chat chat ${MODEL}`,
    ]);
    const origins = spans.map((span) => attribute(span, 'sentry.origin'));
    expect(new Set(origins)).toEqual(new Set(['auto.ai.openai', 'auto.ai.tanstack_ai']));
    expect(attribute(named(spans, 'invoke_agent'), 'gen_ai.input.messages')).toBeDefined();
  });

  it('counts a run once when the app instruments it by hand too', async () => {
    sdk.init();
    const { adapter } = await connect();
    const ai = Probara.instrumentTanStackAi({ chat });
    await inRequest(() =>
      ai.chat({ adapter, threadId: 't', messages: user('hello'), stream: false }),
    );
    expect(tree(await aiSpans(sdk.ingest))).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      `  gen_ai.chat chat ${MODEL}`,
    ]);
  });
});
