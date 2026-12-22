import '../../register.js';
import { createOpenAI } from '@ai-sdk/openai';
import * as ai from 'ai';
import * as ai5 from 'ai5';
import * as ai6 from 'ai6';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RECORD, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, tree, type SentSpan } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();

async function connect() {
  const { origin } = await models(sdk);
  return createOpenAI({ baseURL: `${origin}/v1`, apiKey: 'test' });
}

const named = (spans: readonly SentSpan[], name: string) =>
  spans.filter((span) => span.name.startsWith(name));

const USAGE = {
  'usage.input_tokens': 20,
  'usage.output_tokens': 9,
  'usage.total_tokens': 29,
  'usage.cache_read.input_tokens': 8,
  'usage.reasoning.output_tokens': 4,
};
const TREE = [
  'gen_ai.invoke_agent invoke_agent forecaster',
  '  gen_ai.chat chat gpt-test',
  '  gen_ai.execute_tool execute_tool weather',
  '  gen_ai.chat chat gpt-test',
];

describe('Vercel AI SDK', () => {
  const weather = ai.tool({
    description: 'Says the weather',
    inputSchema: z.object({ city: z.string() }),
    execute: () => Promise.resolve('sunny'),
  });

  it('records an agent with its model calls and tools, streamed or not', async () => {
    sdk.init(RECORD);
    const provider = await connect();
    const options = {
      model: provider.chat('gpt-test'),
      instructions: 'be kind',
      prompt: 'weather?',
      temperature: 0.5,
      tools: { weather },
      stopWhen: ai.isStepCount(3),
      telemetry: { functionId: 'forecaster' },
    };
    await inRequest(async () => {
      expect((await ai.generateText(options)).text).toBe('It is sunny.');
      let text = '';
      for await (const part of ai.streamText(options).textStream) text += part;
      expect(text).toBe('It is sunny.');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([...TREE, ...TREE]);
    const [agent] = named(spans, 'invoke_agent');
    expect(attribute(agent, 'sentry.origin')).toBe('auto.vercelai');
    expect(genAi(agent)).toMatchObject({
      'agent.name': 'forecaster',
      function_id: 'forecaster',
      'request.model': 'gpt-test',
    });
    expect(genAi(agent)).not.toHaveProperty(['usage.input_tokens']);
    const chats = named(spans, 'chat');
    for (const index of [0, 2]) {
      const chat = chats[index];
      expect(genAi(chat)).toMatchObject({
        ...USAGE,
        'provider.name': 'openai',
        'request.temperature': 0.5,
        'response.finish_reasons': '["tool-calls"]',
        'response.id': 'chatcmpl-1',
        'response.model': 'gpt-test-2026-01-01',
      });
      expect(parsed(chat, 'gen_ai.system_instructions')).toEqual([
        { type: 'text', content: 'be kind' },
      ]);
      expect(parsed(chat, 'gen_ai.input.messages')).toEqual([
        { role: 'user', parts: [{ type: 'text', content: 'weather?' }] },
      ]);
      expect(parsed(chat, 'gen_ai.output.messages')).toMatchObject([
        { parts: [{ type: 'tool_call', id: 'call_1', name: 'weather' }] },
      ]);
    }
    expect(genAi(chats[2])).toMatchObject({ 'response.streaming': true });
    expect(genAi(named(spans, 'execute_tool')[0])).toMatchObject({
      'tool.name': 'weather',
      'tool.call.id': 'call_1',
      'tool.call.arguments': '{"city":"Lisbon"}',
      'tool.call.result': 'sunny',
    });
  });

  it('records embeddings once and marks failed and cancelled calls', async () => {
    sdk.init();
    const provider = await connect();
    const model = provider.chat('gpt-test');
    await inRequest(async () => {
      await ai.embed({ model: provider.embedding('embed-test'), value: 'secret' });
      await expect(ai.generateText({ model, prompt: 'break', maxRetries: 0 })).rejects.toThrow();
      const controller = new AbortController();
      const stream = ai.streamText({ model, prompt: 'wait', abortSignal: controller.signal });
      for await (const part of stream.textStream) if (part !== '') controller.abort();
    });
    const spans = await aiSpans(sdk.ingest);
    expect(genAi(named(spans, 'embeddings embed-test')[0])).toMatchObject({
      'usage.input_tokens': 6,
    });
    const [failed, cancelled] = named(spans, 'chat');
    expect(failed?.status).toBe('error');
    expect(attribute(failed, 'error.type')).toBe('AI_APICallError');
    expect(attribute(cancelled, 'sentry.status.message')).toBe('cancelled');
    expect(JSON.stringify(spans)).not.toMatch(/secret|break|wait/);
  });

  it('records nothing of a call whose telemetry is off', async () => {
    sdk.init(RECORD);
    const provider = await connect();
    const model = provider.chat('gpt-test');
    await inRequest(async () => {
      await ai.generateText({ model, prompt: 'hello', telemetry: { isEnabled: false } });
      await ai.generateText({ model, prompt: 'hello' });
    });
    expect(named(await aiSpans(sdk.ingest), 'chat')).toHaveLength(1);
  });
});

interface OldModel {
  specificationVersion: string;
  provider: string;
  modelId: string;
  supportedUrls: object;
  doGenerate(options: { prompt: unknown }): Promise<unknown>;
  doStream(options: { prompt: unknown }): Promise<unknown>;
}

function oldModel(version: 'v2' | 'v3'): OldModel {
  const isNew = version === 'v3';
  const usage = isNew
    ? {
        inputTokens: { total: 20, noCache: 12, cacheRead: 8, cacheWrite: 0 },
        outputTokens: { total: 9, text: 5, reasoning: 4 },
      }
    : {
        inputTokens: 20,
        outputTokens: 9,
        totalTokens: 29,
        cachedInputTokens: 8,
        reasoningTokens: 4,
      };
  const reason = (unified: string) => (isNew ? { unified, raw: unified } : unified);
  const call = {
    type: 'tool-call',
    toolCallId: 'call_1',
    toolName: 'weather',
    input: '{"city":"Lisbon"}',
  };
  const isAnswered = (prompt: unknown) => JSON.stringify(prompt).includes('tool-result');
  return {
    specificationVersion: version,
    provider: 'openai.chat',
    modelId: 'gpt-test',
    supportedUrls: {},
    doGenerate: ({ prompt }) => {
      if (JSON.stringify(prompt).includes('break')) return Promise.reject(new TypeError('secret'));
      return Promise.resolve({
        content: [isAnswered(prompt) ? { type: 'text', text: 'It is sunny.' } : call],
        finishReason: reason(isAnswered(prompt) ? 'stop' : 'tool-calls'),
        usage,
        warnings: [],
      });
    },
    doStream: ({ prompt }) =>
      Promise.resolve({
        stream: ReadableStream.from([
          { type: 'stream-start', warnings: [] },
          ...(isAnswered(prompt)
            ? [
                { type: 'text-start', id: '1' },
                { type: 'text-delta', id: '1', delta: 'It is sunny.' },
                { type: 'text-end', id: '1' },
              ]
            : [call]),
          {
            type: 'finish',
            finishReason: reason(isAnswered(prompt) ? 'stop' : 'tool-calls'),
            usage,
          },
        ]),
      }),
  };
}

describe.each([
  ['5', ai5 as unknown as typeof ai6, 'v2'],
  ['6', ai6, 'v3'],
] as const)('Vercel AI SDK %s', (version, old, specification) => {
  const model = oldModel(specification) as unknown as ai6.LanguageModel;
  const weather = old.tool({
    inputSchema: z.object({ city: z.string() }),
    execute: () => Promise.resolve('sunny'),
  });
  const options = {
    model,
    system: 'be kind',
    prompt: 'weather?',
    temperature: 0.5,
    tools: { weather },
    stopWhen: old.stepCountIs(3),
    experimental_telemetry: { functionId: 'forecaster' },
  };

  it('records an agent with its model calls and tools, streamed or not', async () => {
    sdk.init(RECORD);
    await inRequest(async () => {
      expect((await old.generateText(options)).text).toBe('It is sunny.');
      let text = '';
      for await (const part of old.streamText(options).textStream) text += part;
      expect(text).toBe('It is sunny.');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([...TREE, ...TREE]);
    const chats = named(spans, 'chat');
    for (const index of [0, 2]) {
      const isPartial = version === '5' && index === 0;
      expect(genAi(chats[index])).toMatchObject({
        ...(isPartial ? { 'usage.input_tokens': 20, 'usage.output_tokens': 9 } : USAGE),
        'provider.name': 'openai',
        'request.temperature': 0.5,
        'response.finish_reasons': '["tool-calls"]',
      });
      expect(parsed(chats[index], 'gen_ai.system_instructions')).toEqual([
        { type: 'text', content: 'be kind' },
      ]);
      expect(parsed(chats[index], 'gen_ai.output.messages')).toMatchObject([
        { parts: [{ type: 'tool_call', id: 'call_1', name: 'weather' }] },
      ]);
    }
    expect(genAi(named(spans, 'execute_tool')[0])).toMatchObject({
      'tool.name': 'weather',
      'tool.call.id': 'call_1',
      'tool.call.arguments': '{"city":"Lisbon"}',
    });
  });

  it('records no content unless told, and respects telemetry that is off', async () => {
    sdk.init();
    await inRequest(async () => {
      await old.generateText(options);
      await old.generateText({ ...options, experimental_telemetry: { isEnabled: false } });
      await expect(old.generateText({ model, prompt: 'break', maxRetries: 0 })).rejects.toThrow(
        TypeError,
      );
    });
    const spans = await aiSpans(sdk.ingest);
    expect(named(spans, 'chat')).toHaveLength(3);
    expect(attribute(named(spans, 'chat')[2], 'error.type')).toBe('TypeError');
    expect(JSON.stringify(spans)).not.toMatch(/sunny|Lisbon|be kind|secret/);
  });

  it('gives a bundled app the settings that record a call', async () => {
    sdk.init({ defaultIntegrations: false });
    await inRequest(() =>
      old.generateText({
        ...options,
        experimental_telemetry: Probara.vercelAiTelemetry({ functionId: 'forecaster' }),
      }),
    );
    expect(tree(await aiSpans(sdk.ingest))).toEqual(TREE);
  });
});
