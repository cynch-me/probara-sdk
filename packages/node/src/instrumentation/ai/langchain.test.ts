import '../../register.js';
import { HumanMessage, SystemMessage, type AIMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { MessagesAnnotation, StateGraph } from '@langchain/langgraph';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { TypeSafeClassifier } from '@langchain/typesafe';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RECORD, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, tree, type SentSpan } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();

async function connect() {
  // LangChain asks for the next part before a loop leaves, and only leaves once it arrives.
  const { origin } = await models(sdk, { resumesAfter: 50 });
  const options = { apiKey: 'test', maxRetries: 0, configuration: { baseURL: `${origin}/v1` } };
  return {
    model: new ChatOpenAI({
      ...options,
      model: 'gpt-test',
      temperature: 0.5,
      useResponsesApi: false,
    }),
    embeddings: new OpenAIEmbeddings({ ...options, model: 'embed-test' }),
  };
}

const weather = tool(({ city }) => Promise.resolve(`sunny in ${city}`), {
  name: 'weather',
  description: 'Says the weather',
  schema: z.object({ city: z.string() }),
});
const named = (spans: readonly SentSpan[], name: string) =>
  spans.filter((span) => span.name.startsWith(name));

const USAGE = {
  'usage.input_tokens': 20,
  'usage.output_tokens': 9,
  'usage.total_tokens': 29,
  'usage.cache_read.input_tokens': 8,
  'usage.reasoning.output_tokens': 4,
};

describe('LangChain', () => {
  it('records each model call once, streamed or not', async () => {
    sdk.init(RECORD);
    const { model } = await connect();
    await inRequest(async () => {
      const answer = await model.invoke([new SystemMessage('be kind'), new HumanMessage('hello')]);
      expect(answer.text).toBe('It is sunny.');
      let text = '';
      for await (const chunk of await model.stream('hello')) text += chunk.text;
      expect(text).toBe('It is sunny.');
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual(['gen_ai.chat chat gpt-test', 'gen_ai.chat chat gpt-test']);
    const [asked, streamed] = spans;
    for (const span of [asked, streamed]) {
      expect(attribute(span, 'sentry.origin')).toBe('auto.ai.langchain');
      expect(genAi(span)).toMatchObject({
        ...USAGE,
        'provider.name': 'openai',
        'request.model': 'gpt-test',
        'request.temperature': 0.5,
        'response.model': 'gpt-test-2026-01-01',
        'response.finish_reasons': '["stop"]',
      });
      expect(parsed(span, 'gen_ai.output.messages')).toEqual([
        {
          role: 'assistant',
          parts: [{ type: 'text', content: 'It is sunny.' }],
          finish_reason: 'stop',
        },
      ]);
    }
    expect(genAi(streamed)).toMatchObject({ 'response.streaming': true });
    expect(parsed(asked, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'hello' }] },
    ]);
    expect(parsed(asked, 'gen_ai.system_instructions')).toEqual([
      { type: 'text', content: 'be kind' },
    ]);
  });

  it('records tools, failures and streams left early, and no content', async () => {
    sdk.init();
    const { model } = await connect();
    await inRequest(async () => {
      expect(await weather.invoke({ city: 'Lisbon' })).toBe('sunny in Lisbon');
      await expect(model.invoke('break')).rejects.toThrow();
      for await (const chunk of await model.stream('wait')) if (chunk.text !== '') break;
    });
    const spans = await aiSpans(sdk.ingest);
    expect(genAi(named(spans, 'execute_tool weather')[0])).toEqual({
      'operation.name': 'execute_tool',
      'tool.name': 'weather',
      'tool.type': 'function',
    });
    const [failed, left] = named(spans, 'chat');
    expect(failed?.status).toBe('error');
    expect(attribute(failed, 'error.type')).toBe('BadRequestError');
    expect(attribute(left, 'sentry.status.message')).toBe('cancelled');
    expect(JSON.stringify(spans)).not.toMatch(/Lisbon|break|refused/);
  });

  it('records the decisions of a classifier', async () => {
    sdk.init(RECORD);
    const { origin } = await models(sdk);
    const classifier = new TypeSafeClassifier({ apiKey: 'test', baseUrl: origin, maxRetries: 0 });
    await inRequest(async () => {
      const { answers } = await classifier.invoke({
        state: 'it is down',
        questions: { urgent: { type: 'noul', instructions: 'Is it urgent?' } },
      });
      expect(answers.urgent.noul).toBe(0.9);
    });
    const [span, ...others] = await aiSpans(sdk.ingest);
    expect(others).toEqual([]);
    expect(span?.name).toBe('decide jev-latest');
    expect(attribute(span, 'sentry.origin')).toBe('auto.ai.langchain');
    expect(genAi(span)).toMatchObject({
      'provider.name': 'typesafe',
      'response.model': 'jev-latest-001',
      'usage.input_tokens': 12,
      'usage.output_tokens': 3,
    });
    expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'answers', answers: { urgent: { noul: 0.9 } } }] },
    ]);
  });

  it('records through the handler of a bundled app', async () => {
    sdk.init({ defaultIntegrations: false });
    const { model } = await connect();
    const callbacks = [Probara.createLangChainCallbackHandler({ recordInputs: true })];
    await inRequest(async () => {
      await model.invoke('hello', { callbacks });
      await weather.invoke({ city: 'Lisbon' }, { callbacks });
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.chat chat gpt-test',
      'gen_ai.execute_tool execute_tool weather',
    ]);
    expect(attribute(spans[0], 'gen_ai.input.messages')).toContain('hello');
    expect(attribute(spans[1], 'gen_ai.tool.call.arguments')).toContain('Lisbon');
  });

  it('records a call once when the handler is given to an app that is instrumented', async () => {
    sdk.init();
    const { model } = await connect();
    const callbacks = [Probara.createLangChainCallbackHandler()];
    await inRequest(() => model.invoke('hello', { callbacks }));
    expect(await aiSpans(sdk.ingest)).toHaveLength(1);
  });

  it('records embeddings once, instrumented by hand or by their provider', async () => {
    sdk.init(RECORD);
    const { embeddings } = await connect();
    await inRequest(async () => {
      await embeddings.embedQuery('a');
      expect(Probara.instrumentLangChainEmbeddings(embeddings)).toBe(embeddings);
      Probara.instrumentLangChainEmbeddings(embeddings);
      expect(await embeddings.embedDocuments(['a', 'b'])).toHaveLength(2);
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map((span) => [span.name, attribute(span, 'sentry.origin')])).toEqual([
      ['embeddings embed-test', 'auto.ai.openai'],
      ['embeddings embed-test', 'auto.ai.langchain'],
    ]);
  });
});

describe('LangGraph', () => {
  const TREE = [
    'gen_ai.invoke_agent invoke_agent forecaster',
    '  gen_ai.chat chat gpt-test',
    '  gen_ai.execute_tool execute_tool weather',
    '  gen_ai.chat chat gpt-test',
  ];
  const input = { messages: [{ role: 'user', content: 'weather?' }] };

  it('records an agent with its model calls and tools, streamed or not', async () => {
    sdk.init(RECORD);
    const { model } = await connect();
    const equipped = model.bindTools([weather]);
    const agent = new StateGraph(MessagesAnnotation)
      .addNode('agent', async ({ messages }) => ({ messages: [await equipped.invoke(messages)] }))
      .addNode('tools', new ToolNode([weather]))
      .addEdge('__start__', 'agent')
      .addConditionalEdges('agent', ({ messages }) => {
        const last = messages.at(-1) as AIMessage | undefined;
        return last?.tool_calls?.length ? 'tools' : '__end__';
      })
      .addEdge('tools', 'agent')
      .compile({ name: 'forecaster' });
    await inRequest(async () => {
      const { messages } = await agent.invoke(input);
      expect(messages.at(-1)?.text).toBe('It is sunny.');
      const updates: unknown[] = [];
      for await (const update of await agent.stream(input)) updates.push(update);
      expect(updates).toHaveLength(3);
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([...TREE, ...TREE]);
    const [asked] = named(spans, 'invoke_agent');
    expect(attribute(asked, 'sentry.origin')).toBe('auto.ai.langgraph');
    expect(genAi(asked)).toMatchObject({ 'agent.name': 'forecaster' });
    expect(parsed(asked, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'weather?' }] },
    ]);
    expect(parsed(asked, 'gen_ai.output.messages')).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'It is sunny.' }] },
    ]);
    expect(genAi(named(spans, 'execute_tool')[0])).toMatchObject({
      'tool.call.id': 'call_1',
      'tool.call.arguments': '{"city":"Lisbon"}',
      'tool.call.result': 'sunny in Lisbon',
    });
  });

  it('marks a graph that fails or is left early, and instruments one by hand', async () => {
    sdk.init({ defaultIntegrations: false });
    const compile = (run: () => object) =>
      new StateGraph(MessagesAnnotation)
        .addNode('step', run)
        .addEdge('__start__', 'step')
        .compile({ name: 'custom' });
    const failing = compile(() => {
      throw new TypeError('secret');
    });
    const working = compile(() => ({ messages: [] }));
    await inRequest(async () => {
      for (const graph of [failing, working]) {
        expect(Probara.instrumentLangGraph(graph)).toBe(graph);
        Probara.instrumentLangGraph(graph);
      }
      await expect(failing.invoke(input)).rejects.toThrow('secret');
      const updates = await working.stream(input);
      expect((await updates.next()).done).toBe(false);
      await updates.return();
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent custom',
      'gen_ai.invoke_agent invoke_agent custom',
    ]);
    expect(attribute(spans[0], 'error.type')).toBe('TypeError');
    expect(attribute(spans[1], 'sentry.status.message')).toBe('cancelled');
    expect(JSON.stringify(spans)).not.toContain('secret');
  });
});
