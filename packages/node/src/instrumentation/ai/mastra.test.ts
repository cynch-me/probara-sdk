import '../../register.js';
import { createRequire } from 'node:module';
import { createOpenAI } from '@ai-sdk/openai';
import { Agent } from '@mastra/core/agent';
import { Classifier } from '@mastra/core/classifier';
import { Mastra } from '@mastra/core/mastra';
import { InMemoryStore } from '@mastra/core/storage';
import { createTool } from '@mastra/core/tools';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { Observability } from '@mastra/observability';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RECORD, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, eventsSent, segmentsSent, tree, type SentSpan } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const load = createRequire(import.meta.url);

interface Approval {
  toolCallId: string;
}

interface Library {
  Agent: typeof Agent;
  Mastra: typeof Mastra;
  createTool: typeof createTool;
}

const library: Library = { Agent, Mastra, createTool };
const commonJs = (): Library => ({
  ...(load('@mastra/core/agent') as Pick<Library, 'Agent'>),
  ...(load('@mastra/core/mastra') as Pick<Library, 'Mastra'>),
  ...(load('@mastra/core/tools') as Pick<Library, 'createTool'>),
});

async function connect(
  { run = () => 'secret sky', more = {} }: { run?: () => string; more?: object } = {},
  from: Library = library,
) {
  const { origin, requests } = await models(sdk);
  const model = createOpenAI({ apiKey: 'test', baseURL: `${origin}/v1` }).chat('gpt-test');
  const weather = from.createTool({
    id: 'weather',
    description: 'Says the weather',
    inputSchema: z.object({ city: z.string() }),
    execute: () => Promise.resolve(run()),
  });
  const guide = new from.Agent({
    id: 'guide',
    name: 'Guide',
    instructions: 'Be brief',
    model,
    maxRetries: 0,
    tools: { weather },
  } as never);
  const mastra = new from.Mastra({ agents: { guide }, logger: false, ...more });
  return { mastra, guide: mastra.getAgent('guide'), requests };
}

const ofAi = (spans: readonly SentSpan[]) =>
  spans.filter((span) => String(attribute(span, 'sentry.op')).startsWith('gen_ai.'));

const ANSWERED = [
  'gen_ai.invoke_agent invoke_agent Guide',
  '  gen_ai.chat chat gpt-test',
  '    gen_ai.execute_tool execute_tool weather',
];

describe('Mastra', () => {
  it.each([
    ['ES module', () => library],
    ['CommonJS', commonJs],
  ])('traces an agent of the %s build, with no content', async (_build, from) => {
    sdk.init();
    const { guide, requests } = await connect({}, from());
    const answer = await inRequest(() =>
      guide.generate('How is the weather in Lisbon?', {
        memory: { thread: 'thread-1', resource: 'user-1' },
      }),
    );
    expect(answer.text).toBe('It is sunny.');
    expect(requests).toHaveLength(2);
    const spans = ofAi(await segmentsSent(sdk.ingest));
    expect(tree(spans)).toEqual(ANSWERED);
    const [agent, chat, tool] = spans.sort((a, b) => a.start_timestamp - b.start_timestamp);
    expect(genAi(agent)).toMatchObject({
      'agent.name': 'Guide',
      'conversation.id': 'thread-1',
      'usage.input_tokens': 40,
      'usage.output_tokens': 18,
    });
    expect(attribute(agent, 'sentry.origin')).toBe('auto.ai.mastra');
    expect(genAi(chat)).toMatchObject({
      'provider.name': 'openai',
      'request.model': 'gpt-test',
      'conversation.id': 'thread-1',
      'usage.input_tokens': 40,
      'usage.output_tokens': 18,
      'response.finish_reasons': '["stop"]',
    });
    expect(genAi(tool)).toMatchObject({
      'tool.name': 'weather',
      'tool.description': 'Says the weather',
      'tool.call.id': 'call_1',
    });
    expect(JSON.stringify(spans)).not.toMatch(/secret|Lisbon|Be brief|sunny/);
  });

  it('nests the requests of the model and of a tool in the span they belong to', async () => {
    sdk.init();
    const { guide } = await connect({
      run: () => Probara.startSpan({ name: 'lookup', op: 'db' }, () => 'clear'),
    });
    await inRequest(() => guide.generate('weather?'));
    const spans = await segmentsSent(sdk.ingest);
    const parentOf = (span: SentSpan | undefined) =>
      spans.find(({ span_id: id }) => id === span?.parent_span_id)?.name;
    expect(parentOf(spans.find(({ name }) => name === 'lookup'))).toBe('execute_tool weather');
    const requests = spans.filter((span) => attribute(span, 'sentry.op') === 'http.client');
    expect(requests.map(parentOf)).toEqual(['chat gpt-test', 'chat gpt-test']);
  });

  it('records the content of a stream when it is told to', async () => {
    sdk.init(RECORD);
    const { guide } = await connect({ run: () => 'clear' });
    const text = await inRequest(async () => {
      const stream = await guide.stream('How is the weather?');
      let said = '';
      for await (const chunk of stream.textStream) said += chunk;
      return said;
    });
    expect(text).toBe('It is sunny.');
    const spans = ofAi(await segmentsSent(sdk.ingest));
    expect(tree(spans)).toEqual(ANSWERED);
    const sorted = spans.sort((a, b) => a.start_timestamp - b.start_timestamp);
    const [agent, chat, tool] = sorted;
    expect(attribute(chat, 'gen_ai.response.streaming')).toBe(true);
    expect(attribute(chat, 'gen_ai.response.time_to_first_chunk')).toEqual(expect.any(Number));
    expect(attribute(agent, 'gen_ai.system_instructions')).toContain('Be brief');
    expect(attribute(agent, 'gen_ai.input.messages')).toContain('How is the weather?');
    expect(attribute(chat, 'gen_ai.input.messages')).toContain('How is the weather?');
    expect(attribute(tool, 'gen_ai.tool.call.arguments')).toBe('{"city":"Lisbon"}');
    expect(attribute(tool, 'gen_ai.tool.call.result')).toContain('clear');
    for (const span of [agent, chat]) {
      expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
        {
          role: 'assistant',
          parts: expect.arrayContaining([{ type: 'text', content: 'It is sunny.' }]) as unknown,
        },
      ]);
    }
  });

  it('marks what failed, and reports once the failure of a tool that Mastra keeps', async () => {
    sdk.init();
    const { guide } = await connect({
      run: () => {
        throw new TypeError('no sky');
      },
    });
    await inRequest(() => guide.generate('weather?'));
    await expect(inRequest(() => guide.generate('break'))).rejects.toThrow();
    const spans = ofAi(await segmentsSent(sdk.ingest, 2));
    expect(
      spans
        .filter(({ status }) => status === 'error')
        .map(({ name }) => name)
        .sort(),
    ).toEqual(['chat gpt-test', 'execute_tool weather', 'invoke_agent Guide']);
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0])).toContain('no sky');
    expect(events[0]?.exception?.values.at(-1)?.mechanism?.type).toBe('auto.ai.mastra');
  });

  it('adds itself to the observability of the app, by hand too, and never counts twice', async () => {
    sdk.init(RECORD);
    const types: string[] = [];
    const own = {
      name: 'own',
      exportTracingEvent: ({ type }: { type: string }) => {
        types.push(type);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      shutdown: () => Promise.resolve(),
    };
    const observability = new Observability({
      configs: { default: { serviceName: 'app', exporters: [own] } },
    });
    const { mastra, guide } = await connect({ more: { observability } });
    expect(Probara.instrumentMastra(mastra)).toBe(mastra);
    await inRequest(() => guide.generate('weather?'));
    expect(tree(ofAi(await segmentsSent(sdk.ingest)))).toEqual(ANSWERED);
    expect(types).toContain('span_ended');
  });

  it('keeps the agent of a step in its workflow', async () => {
    sdk.init();
    const { guide } = await connect({ run: () => 'clear' });
    const schema = z.object({ said: z.string() });
    const ask = createStep({
      id: 'ask',
      inputSchema: schema,
      outputSchema: schema,
      execute: async () => ({ said: (await guide.generate('weather?')).text }),
    });
    const daily = createWorkflow({ id: 'daily', inputSchema: schema, outputSchema: schema })
      .then(ask)
      .commit();
    const mastra = new Mastra({ workflows: { daily }, logger: false });
    const run = await mastra.getWorkflow('daily').createRun();
    const { status } = await inRequest(() => run.start({ inputData: { said: '' } }));
    expect(status).toBe('success');
    expect(tree(ofAi(await segmentsSent(sdk.ingest)))).toEqual([
      'gen_ai.invoke_agent invoke_agent daily',
      ...ANSWERED.map((line) => `  ${line}`),
    ]);
  });

  it('records a workflow suspended in one process and resumed in another', async () => {
    sdk.init();
    const { guide } = await connect({ run: () => 'clear' });
    const schema = z.object({ said: z.string() });
    const storage = new InMemoryStore();
    const start = () => {
      const approve = createStep({
        id: 'approve',
        inputSchema: schema,
        outputSchema: schema,
        resumeSchema: schema,
        execute: async ({ resumeData, suspend }) => {
          if (resumeData === undefined) return suspend({});
          return { said: (await guide.generate('weather?')).text };
        },
      });
      const daily = createWorkflow({ id: 'daily', inputSchema: schema, outputSchema: schema })
        .then(approve)
        .commit();
      return new Mastra({ workflows: { daily }, storage, logger: false }).getWorkflow('daily');
    };
    const run = await start().createRun();
    const waiting = await inRequest(() => run.start({ inputData: { said: '' } }));
    expect(waiting.status).toBe('suspended');
    const resumed = await start().createRun({ runId: run.runId });
    const { status } = await inRequest(() =>
      resumed.resume({ step: 'approve', resumeData: { said: 'yes' } }),
    );
    expect(status).toBe('success');
    const all = await segmentsSent(sdk.ingest, 2);
    expect(tree(ofAi(all))).toEqual([
      'gen_ai.invoke_agent invoke_agent daily',
      'gen_ai.invoke_agent invoke_agent daily',
      ...ANSWERED.map((line) => `  ${line}`),
    ]);
    const callers = all.filter(({ name }) => name === 'request');
    const runs = all.filter(({ name }) => name === 'invoke_agent daily');
    expect(runs.map((one) => one.parent_span_id)).toEqual(callers.map((one) => one.span_id));
  });

  it('records an agent that waited for the approval of a tool', async () => {
    sdk.init();
    const { guide } = await connect({ more: { storage: new InMemoryStore() } });
    const asked = await inRequest(() => guide.generate('weather?', { requireToolApproval: true }));
    expect(asked.finishReason).toBe('suspended');
    const { runId, suspendPayload } = asked as { runId: string; suspendPayload: Approval };
    const { toolCallId } = suspendPayload;
    const answer = await inRequest(() => guide.approveToolCallGenerate({ runId, toolCallId }));
    expect(answer.text).toBe('It is sunny.');
    const spans = ofAi(await segmentsSent(sdk.ingest, 2));
    expect(tree(spans)).toEqual([...ANSWERED.slice(0, 2), ...ANSWERED]);
    expect(spans.every(({ status }) => status === 'ok')).toBe(true);
  });

  it('leaves Mastra without observability when it is told to', async () => {
    sdk.init({ integrations: [Probara.mastraIntegration({ bootstrapObservability: false })] });
    const { mastra, guide } = await connect();
    await inRequest(() => guide.generate('hello'));
    expect(mastra.observability.getDefaultInstance()).toBeUndefined();
    expect(ofAi(await segmentsSent(sdk.ingest))).toEqual([]);
  });

  it('traces the decisions of a classifier', async () => {
    sdk.init(RECORD);
    const classifier = new Classifier({
      id: 'triage',
      model: {
        specificationVersion: 'v4',
        provider: 'acme',
        modelId: 'judge-1',
        supportedQuestionTypes: ['boolean'],
        doDecide: () =>
          Promise.resolve({
            answers: { urgent: { type: 'boolean', probability: 0.9 } },
            usage: { inputTokens: 5, outputTokens: 1 },
            warnings: [],
          }),
      },
      questions: { urgent: { type: 'boolean', instructions: 'Is it urgent?' } },
    });
    new Mastra({ classifiers: { triage: classifier } as never, logger: false });
    await inRequest(() => classifier.decide({ state: 'the site is down' }));
    const [span] = ofAi(await segmentsSent(sdk.ingest));
    expect(span?.name).toBe('decide judge-1');
    expect(genAi(span)).toMatchObject({
      'provider.name': 'acme',
      'usage.input_tokens': 5,
      'usage.output_tokens': 1,
    });
    expect(attribute(span, 'gen_ai.input.messages')).toContain('the site is down');
    expect(attribute(span, 'gen_ai.output.messages')).toContain('0.9');
  });
});
