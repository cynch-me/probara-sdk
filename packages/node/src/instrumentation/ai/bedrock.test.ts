import '../../register.js';
import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  InvokeModelCommand,
  InvokeModelWithResponseStreamCommand,
  type ConverseCommandOutput,
} from '@aws-sdk/client-bedrock-runtime';
import { describe, expect, it, vi } from 'vitest';
import { RECORD, TOOL_CALL, aiSpans, genAi, inRequest, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { startBedrock } from '../../../test/servers/bedrock.js';
import { attribute, segmentsSent, tree } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const SONNET = 'anthropic.claude-sonnet';
const COUNTED = {
  'usage.input_tokens': 20,
  'usage.output_tokens': 9,
  'usage.total_tokens': 29,
};
const CACHED = {
  ...COUNTED,
  'usage.cache_read.input_tokens': 8,
  'usage.cache_creation.input_tokens': 2,
};

async function connect() {
  const server = await startBedrock();
  const client = new BedrockRuntimeClient({
    endpoint: server.origin,
    region: 'eu-west-1',
    credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'hunter2' },
    maxAttempts: 1,
  });
  sdk.after(() => {
    client.destroy();
    server.close();
  });
  return client;
}

const ask = (text: string) => ({
  modelId: SONNET,
  messages: [{ role: 'user' as const, content: [{ text }] }],
});

async function readAll(stream: AsyncIterable<unknown> | undefined): Promise<unknown[]> {
  const read: unknown[] = [];
  for await (const event of stream ?? []) read.push(event);
  return read;
}

const invoke = (modelId: string, body: object) => ({ modelId, body: JSON.stringify(body) });

describe('Amazon Bedrock', () => {
  it('records Converse with its settings, usage and the request of AWS, without contents', async () => {
    sdk.init();
    const client = await connect();
    await inRequest(async () => {
      const answer = await client.send(
        new ConverseCommand({
          ...ask('secret'),
          inferenceConfig: { maxTokens: 50, temperature: 0.5, topP: 0.9, stopSequences: ['END'] },
        }),
      );
      expect(answer.output?.message?.content).toEqual([{ text: 'It is sunny.' }]);
    });
    const [span, ...others] = await aiSpans(sdk.ingest);
    expect(others).toEqual([]);
    expect(span?.name).toBe(`chat ${SONNET}`);
    expect(genAi(span)).toEqual({
      ...CACHED,
      'operation.name': 'chat',
      'provider.name': 'aws.bedrock',
      'request.model': SONNET,
      'request.max_tokens': 50,
      'request.temperature': 0.5,
      'request.top_p': 0.9,
      'request.stop_sequences': '["END"]',
      'response.finish_reasons': '["end_turn"]',
    });
    expect(attribute(span, 'rpc.method')).toBe('Converse');
    expect(attribute(span, 'cloud.region')).toBe('eu-west-1');
    expect(attribute(span, 'aws.request_id')).toBe('request-1');
    expect(JSON.stringify(await segmentsSent(sdk.ingest))).not.toMatch(/secret|sunny|hunter2/);
  });

  it('records a streamed answer and its tool call once the app has read it', async () => {
    sdk.init(RECORD);
    const client = await connect();
    const toolSpec = { name: 'weather', inputSchema: { json: { type: 'object' } } };
    await inRequest(async () => {
      const { stream } = await client.send(
        new ConverseStreamCommand({
          ...ask('weather in Lisbon?'),
          system: [{ text: 'Be brief.' }],
          toolConfig: { tools: [{ toolSpec }] },
        }),
      );
      expect(await readAll(stream)).toHaveLength(7);
    });
    const [span] = await aiSpans(sdk.ingest);
    expect(genAi(span)).toMatchObject({
      ...CACHED,
      'response.streaming': true,
      'response.finish_reasons': '["tool_use"]',
    });
    expect(parsed(span, 'gen_ai.system_instructions')).toEqual([
      { type: 'text', content: 'Be brief.' },
    ]);
    expect(parsed(span, 'gen_ai.tool.definitions')).toEqual([toolSpec]);
    expect(parsed(span, 'gen_ai.output.messages')).toEqual([
      { role: 'assistant', parts: [{ ...TOOL_CALL, id: 'tool_1' }], finish_reason: 'tool_use' },
    ]);
  });

  it('reads the blocks of a conversation, without the bytes of its media', async () => {
    sdk.init(RECORD);
    const client = await connect();
    const toolUse = { toolUseId: 'tool_1', name: 'weather', input: { city: 'Lisbon' } };
    const image = { format: 'png' as const, source: { bytes: new Uint8Array(5) } };
    await inRequest(() =>
      client.send(
        new ConverseCommand({
          modelId: SONNET,
          messages: [
            { role: 'user', content: [{ image }, { cachePoint: { type: 'default' } }] },
            {
              role: 'assistant',
              content: [{ reasoningContent: { reasoningText: { text: 'hm' } } }, { toolUse }],
            },
            {
              role: 'user',
              content: [{ toolResult: { toolUseId: 'tool_1', content: [{ text: 'sunny' }] } }],
            },
          ],
        }),
      ),
    );
    const [span] = await aiSpans(sdk.ingest);
    expect(parsed(span, 'gen_ai.input.messages')).toEqual([
      {
        role: 'user',
        parts: [
          {
            type: 'image',
            format: 'png',
            source: { bytes: expect.stringMatching(/media/) as string },
          },
        ],
      },
      {
        role: 'assistant',
        parts: [
          { type: 'reasoning', content: 'hm' },
          { type: 'tool_call', id: 'tool_1', name: 'weather', arguments: { city: 'Lisbon' } },
        ],
      },
      {
        role: 'user',
        parts: [{ type: 'tool_call_response', id: 'tool_1', result: [{ text: 'sunny' }] }],
      },
    ]);
  });

  const prompt = 'hello, model';
  const messages = [{ role: 'user', content: prompt }];
  const text = { prompt, temperature: 0.5, top_p: 0.9 };
  it.each<[string, object, object]>([
    [SONNET, { messages, max_tokens: 40, temperature: 0.5, top_p: 0.9 }, CACHED],
    [
      'amazon.nova-lite',
      {
        messages: [{ role: 'user', content: [{ text: prompt }] }],
        inferenceConfig: { max_new_tokens: 40, temperature: 0.5, top_p: 0.9 },
      },
      CACHED,
    ],
    [
      'amazon.titan-text',
      {
        inputText: prompt,
        textGenerationConfig: { maxTokenCount: 40, temperature: 0.5, topP: 0.9 },
      },
      COUNTED,
    ],
    ['meta.llama3', { ...text, max_gen_len: 40 }, COUNTED],
    ['openai.gpt-oss', { messages, max_tokens: 40, temperature: 0.5, top_p: 0.9 }, COUNTED],
    [
      'cohere.command-r',
      { message: prompt, max_tokens: 40, temperature: 0.5, p: 0.9 },
      { 'usage.input_tokens': 2, 'usage.output_tokens': 2 },
    ],
    [
      'cohere.command-text',
      { prompt, max_tokens: 40, temperature: 0.5, p: 0.9 },
      { 'usage.input_tokens': 2, 'usage.output_tokens': 2 },
    ],
    [
      'mistral.mistral-7b',
      { ...text, max_tokens: 40 },
      { 'usage.input_tokens': 2, 'usage.output_tokens': 2 },
    ],
  ])('reads what InvokeModel says for %s', async (model, body, usage) => {
    sdk.init(RECORD);
    const client = await connect();
    await inRequest(async () => {
      const { body: answer } = await client.send(new InvokeModelCommand(invoke(model, body)));
      expect(answer.transformToString()).toContain('It is sunny.');
    });
    const [span] = await aiSpans(sdk.ingest);
    expect(span?.name).toBe(`generate_content ${model}`);
    expect(genAi(span)).toMatchObject({
      ...usage,
      'request.max_tokens': 40,
      'request.temperature': 0.5,
      'request.top_p': 0.9,
      'response.finish_reasons': expect.any(String) as string,
    });
    expect(parsed(span, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: prompt }] },
    ]);
    expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'text', content: 'It is sunny.' }] },
    ]);
  });

  it.each([
    [SONNET, CACHED],
    ['amazon.nova-lite', CACHED],
    ['meta.llama3', COUNTED],
  ])('reads the streams of InvokeModel for %s', async (model, usage) => {
    sdk.init(RECORD);
    const client = await connect();
    await inRequest(async () => {
      const { body } = await client.send(
        new InvokeModelWithResponseStreamCommand(invoke(model, { messages, prompt })),
      );
      expect((await readAll(body)).length).toBeGreaterThan(1);
    });
    const [span] = await aiSpans(sdk.ingest);
    expect(genAi(span)).toMatchObject({ ...usage, 'response.streaming': true });
    expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
      {
        parts: [{ type: 'text', content: 'It is sunny.' }],
        finish_reason: expect.any(String) as string,
      },
    ]);
  });

  it('records embeddings as what they are', async () => {
    sdk.init();
    const client = await connect();
    const command = new InvokeModelCommand(invoke('amazon.titan-embed-text', { inputText: 'x' }));
    await inRequest(() => client.send(command));
    const [span] = await aiSpans(sdk.ingest);
    expect(span?.name).toBe('embeddings amazon.titan-embed-text');
    expect(genAi(span)).toMatchObject({ 'usage.input_tokens': 6 });
  });

  it('marks failed and stopped calls, and gives the app its error and its callback', async () => {
    sdk.init();
    const client = await connect();
    await inRequest(async () => {
      await expect(client.send(new ConverseCommand(ask('break')))).rejects.toMatchObject({
        name: 'ValidationException',
      });
      const answer = await new Promise<ConverseCommandOutput | undefined>((resolve) => {
        client.send(new ConverseCommand(ask('hello')), (_error: unknown, output) => {
          resolve(output);
        });
      });
      expect(answer?.stopReason).toBe('end_turn');
      const { stream } = await client.send(new ConverseStreamCommand(ask('wait')));
      for await (const event of stream ?? []) if (event.contentBlockDelta) break;
    });
    const [failed, called, stopped] = await aiSpans(sdk.ingest);
    expect(failed?.status).toBe('error');
    expect(genAi(failed)).toMatchObject({ 'error.type': 'ValidationException' });
    expect(attribute(failed, 'http.response.status_code')).toBe(400);
    expect(genAi(called)).toMatchObject(COUNTED);
    expect(attribute(stopped, 'sentry.status.message')).toBe('cancelled');
  });

  it('decides what to record call by call', async () => {
    const recordInputs = vi.fn(() => true);
    sdk.init({ integrations: [Probara.awsIntegration({ recordInputs, recordOutputs: false })] });
    const client = await connect();
    await inRequest(() => client.send(new ConverseCommand(ask('hello'))));
    const [span] = await aiSpans(sdk.ingest);
    expect(recordInputs).toHaveBeenCalledWith({ operation: 'chat', model: SONNET });
    expect(genAi(span)).toHaveProperty(['input.messages']);
    expect(genAi(span)).not.toHaveProperty(['output.messages']);
  });

  it('counts the call of a library above it once', async () => {
    sdk.init();
    const client = await connect();
    await inRequest(() =>
      Probara.startSpan({ name: 'chat above', op: 'gen_ai.chat' }, () =>
        client.send(new ConverseCommand(ask('hello'))),
      ),
    );
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans).filter((line) => !line.includes('http'))).toEqual([
      'test request',
      '  gen_ai.chat chat above',
      '    rpc Bedrock Runtime.Converse',
    ]);
  });
});
