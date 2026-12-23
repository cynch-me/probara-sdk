import '../../register.js';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';
import { RECORD, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, segmentsSent, tree } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const ask = { model: 'gpt-test', messages: [{ role: 'user' as const, content: 'hello' }] };

async function connect() {
  const { origin } = await models(sdk);
  return new OpenAI({ baseURL: `${origin}/v1`, apiKey: 'test', maxRetries: 0 });
}

describe('agents and tools of the app itself', () => {
  it('nests the model calls and the tools of an agent in it', async () => {
    sdk.init();
    const client = await connect();
    const result = await inRequest(() =>
      Probara.traceAgent({ name: 'forecaster', model: 'gpt-test', input: 'secret' }, async () => {
        await client.chat.completions.create(ask);
        return Probara.traceTool(
          { name: 'weather', description: 'Says the weather', callId: 'call_1', input: { a: 1 } },
          () => 'sunny secret',
        );
      }),
    );
    expect(result).toBe('sunny secret');
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent forecaster',
      '  gen_ai.chat chat gpt-test',
      '  gen_ai.execute_tool execute_tool weather',
    ]);
    const [agent, , tool] = ['invoke_agent', 'chat', 'execute_tool'].map((name) =>
      spans.find((span) => span.name.startsWith(name)),
    );
    expect(genAi(agent)).toEqual({
      'operation.name': 'invoke_agent',
      'agent.name': 'forecaster',
      'request.model': 'gpt-test',
    });
    expect(genAi(tool)).toEqual({
      'operation.name': 'execute_tool',
      'tool.name': 'weather',
      'tool.type': 'function',
      'tool.description': 'Says the weather',
      'tool.call.id': 'call_1',
    });
    expect(attribute(agent, 'sentry.origin')).toBe('manual');
    expect(JSON.stringify(spans)).not.toContain('secret');
  });

  it('records what they were given and answered when it is told to', async () => {
    sdk.init(RECORD);
    inRequest(() =>
      Probara.traceAgent({ name: 'forecaster', input: 'Lisbon?' }, () => {
        Probara.traceTool({ name: 'weather', input: { city: 'Lisbon' } }, () => ({ sky: 'clear' }));
        Probara.traceTool({ name: 'quiet', input: 1, recordInputs: false }, () => 'said');
        return 'It is sunny.';
      }),
    );
    const spans = await aiSpans(sdk.ingest);
    const named = (name: string) => spans.find((span) => span.name.endsWith(name));
    expect(parsed(named('forecaster'), 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'Lisbon?' }] },
    ]);
    expect(parsed(named('forecaster'), 'gen_ai.output.messages')).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'It is sunny.' }] },
    ]);
    expect(genAi(named('weather'))).toMatchObject({
      'tool.call.arguments': '{"city":"Lisbon"}',
      'tool.call.result': '{"sky":"clear"}',
    });
    expect(genAi(named('quiet'))).not.toHaveProperty(['tool.call.arguments']);
    expect(genAi(named('quiet'))).toMatchObject({ 'tool.call.result': 'said' });
  });

  it('gives back the failure of a tool, and names its type', async () => {
    sdk.init();
    const failure = new TypeError('secret');
    await inRequest(async () => {
      await expect(
        Probara.traceTool({ name: 'weather' }, () => Promise.reject(failure)),
      ).rejects.toBe(failure);
    });
    const [tool] = await aiSpans(sdk.ingest);
    expect(tool?.status).toBe('error');
    expect(attribute(tool, 'error.type')).toBe('TypeError');
  });

  it('runs the app without the SDK too', () => {
    expect(Probara.traceAgent({ name: 'a' }, () => 1)).toBe(1);
    expect(Probara.traceTool({ name: 'a' }, () => 2)).toBe(2);
    Probara.setConversationId('conversation-1');
  });
});

describe('the conversation', () => {
  it('names the conversation on the AI spans of the request, and on no other', async () => {
    sdk.init();
    const client = await connect();
    const origin = await sdk.serve((request, response) => {
      const id = new URL(request.url ?? '', 'http://localhost').searchParams.get('id');
      if (id !== null) Probara.setConversationId(id);
      void client.chat.completions.create(ask).then(() => response.end());
    });
    await fetch(`${origin}/?id=conversation-1`);
    await fetch(origin);
    const spans = await segmentsSent(sdk.ingest, 2);
    const named = spans.filter((span) => attribute(span, 'gen_ai.conversation.id') !== undefined);
    expect(named.map((span) => attribute(span, 'sentry.op'))).toEqual(['gen_ai.chat']);
    expect(attribute(named[0], 'gen_ai.conversation.id')).toBe('conversation-1');
  });

  it('is the one of the agent inside it, and can be forgotten', async () => {
    sdk.init();
    await inRequest(async () => {
      Probara.setConversationId('outside');
      await Probara.traceAgent({ name: 'one', conversationId: 'inside' }, async () => {
        await Promise.resolve();
        Probara.traceTool({ name: 'two' }, () => 1);
      });
      Probara.traceTool({ name: 'three' }, () => 1);
      Probara.startSpan({ name: 'four', op: 'gen_ai.chat' }, () => 1);
      Probara.setConversationId(null);
      Probara.traceTool({ name: 'five' }, () => 1);
    });
    const spans = await aiSpans(sdk.ingest);
    const ids = Object.fromEntries(
      spans.map((span) => [span.name, attribute(span, 'gen_ai.conversation.id')]),
    );
    expect(ids).toEqual({
      'invoke_agent one': 'inside',
      'execute_tool two': 'inside',
      'execute_tool three': 'outside',
      four: 'outside',
      'execute_tool five': undefined,
    });
  });
});
