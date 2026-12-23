import '../../register.js';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { createProvider } from '@earendil-works/pi-ai/models';
import { init, instrument, useModel, useTool } from '@flue/runtime';
import { start } from '@flue/runtime/node';
import * as v from 'valibot';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RECORD, genAi, inRequest, models } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, eventsSent, segmentsSent, tree, type SentSpan } from '../../../test/spans.js';
import * as Probara from '../../index.js';
import type { FlueOptions } from './flue.js';

const sdk = sdkFixture();
const disposers: (() => Promise<unknown>)[] = [];
let tool = (): string => 'secret sky';

function Forecaster(): string {
  'use agent';
  useModel('openai/gpt-test');
  useTool({
    name: 'weather',
    description: 'Says the weather',
    input: v.object({ city: v.string() }),
    run: () => tool(),
  });
  return 'Be brief.';
}

afterEach(async () => {
  tool = () => 'secret sky';
  for (const dispose of disposers.splice(0).reverse()) await dispose();
});

async function run(options?: FlueOptions, agents = [Forecaster]) {
  const { origin, requests } = await models(sdk);
  const provider = createProvider({
    id: 'openai',
    auth: {
      apiKey: { name: 'key', resolve: () => Promise.resolve({ auth: { apiKey: 'test' } }) },
    },
    models: [
      {
        id: 'gpt-test',
        name: 'Test',
        api: 'openai-completions',
        provider: 'openai',
        baseUrl: `${origin}/v1`,
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 100_000,
        maxTokens: 1000,
      },
    ],
    api: openAICompletionsApi(),
  });
  const flue = await start({ agents, providers: [provider] });
  disposers.push(() => flue.stop());
  const own = Probara.createFlueInstrumentation(options);
  const dispose = instrument(own);
  disposers.push(async () => {
    await dispose();
  });
  return requests;
}

const ofAgents = (spans: readonly SentSpan[]) =>
  spans.filter((span) => String(attribute(span, 'sentry.op')).startsWith('gen_ai.'));

async function ask(id: string, message: string): Promise<string> {
  const agent = init(Forecaster, { id });
  const { text } = await agent.read(await agent.dispatch(message));
  return text;
}

const RUN = [
  'gen_ai.invoke_agent invoke_agent Forecaster',
  '  gen_ai.chat chat gpt-test',
  '  gen_ai.execute_tool execute_tool weather',
  '  gen_ai.chat chat gpt-test',
];

describe('Flue', () => {
  it('nests the model and the tools in the run of the agent, in the trace of who asked', async () => {
    sdk.init();
    await run();
    expect(await inRequest(() => ask('one', 'secret weather'))).toBe('It is sunny.');
    expect(await inRequest(() => ask('two', 'secret weather'))).toBe('It is sunny.');
    const all = await segmentsSent(sdk.ingest, 4);
    const spans = ofAgents(all);
    expect(tree(spans)).toEqual([...RUN, ...RUN]);
    const callers = all.filter(({ name }) => name === 'request');
    const runs = spans.filter(({ name }) => name.startsWith('invoke_agent'));
    expect(runs.map((one) => [one.trace_id, one.parent_span_id])).toEqual(
      callers.map((caller) => [caller.trace_id, caller.span_id]),
    );
    expect(attribute(runs[0], 'sentry.origin')).toBe('auto.ai.flue');
    expect(genAi(runs[0])).toMatchObject({ 'agent.name': 'Forecaster' });
    const conversations = runs.map((one) => attribute(one, 'gen_ai.conversation.id'));
    expect(new Set(conversations).size).toBe(2);
    for (const span of spans) {
      expect(conversations).toContain(attribute(span, 'gen_ai.conversation.id'));
    }
    const [call] = spans.filter(({ name }) => name.startsWith('execute_tool'));
    expect(genAi(call)).toMatchObject({ 'tool.name': 'weather', 'tool.call.id': 'call_1' });
    expect(JSON.stringify(spans)).not.toMatch(/secret/);
  });

  it('runs what was dispatched after its request ended, in its trace and with its scope', async () => {
    sdk.init();
    tool = () => {
      Probara.captureMessage('from the tool');
      return Probara.startSpan({ name: 'inner', op: 'function' }, () => 'clear');
    };
    await run();
    const agent = init(Forecaster, { id: 'later' });
    const receipt = await Probara.withIsolationScope(() =>
      inRequest(() => {
        Probara.setTag('tenant', 'acme');
        return agent.dispatch('weather?');
      }),
    );
    await agent.read(receipt);
    const all = await segmentsSent(sdk.ingest, 2);
    const request = all.find(({ name }) => name === 'request');
    expect(new Set(all.map((span) => span.trace_id))).toEqual(new Set([request?.trace_id]));
    const inner = all.find(({ name }) => name === 'inner');
    const call = all.find(({ name }) => name === 'execute_tool weather');
    expect(inner?.parent_span_id).toBe(call?.span_id);
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.tags).toMatchObject({ tenant: 'acme' });
  });

  it('starts a trace of its own for what nobody asked in one', async () => {
    sdk.init();
    await run();
    await ask('one', 'hello');
    await ask('two', 'hello');
    const spans = ofAgents(await segmentsSent(sdk.ingest, 2));
    expect(new Set(spans.map((span) => span.trace_id)).size).toBe(2);
  });

  it('records what is said when it is told to, call by call', async () => {
    sdk.init();
    const recordOutputs = vi.fn(({ operation }: { operation: string }) => operation === 'chat');
    await run({ recordInputs: true, recordOutputs });
    await inRequest(() => ask('one', 'weather?'));
    const spans = ofAgents(await segmentsSent(sdk.ingest, 2));
    const [chat] = spans.filter(({ name }) => name.startsWith('chat'));
    expect(String(genAi(chat)['input.messages'])).toContain('weather?');
    expect(genAi(chat)).toHaveProperty(['output.messages']);
    const [call] = spans.filter(({ name }) => name.startsWith('execute_tool'));
    expect(genAi(call)['tool.call.arguments']).toBe('{"city":"Lisbon"}');
    expect(genAi(call)).not.toHaveProperty(['tool.call.result']);
    expect(recordOutputs).toHaveBeenCalledWith({ operation: 'execute_tool' });
  });

  it('records the result of a tool, and reports the one that fails', async () => {
    sdk.init(RECORD);
    await run();
    await ask('one', 'weather?');
    tool = () => {
      throw new TypeError('no sky');
    };
    await ask('two', 'weather?');
    const spans = ofAgents(await segmentsSent(sdk.ingest, 2));
    const [worked, failed] = spans.filter(({ name }) => name.startsWith('execute_tool'));
    expect(String(genAi(worked)['tool.call.result'])).toContain('secret sky');
    expect(failed?.status).toBe('error');
    expect(attribute(failed, 'error.type')).toBe('TypeError');
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]).toMatchObject({
      type: 'TypeError',
      value: 'no sky',
      mechanism: { type: 'auto.ai.flue', handled: true },
    });
    expect(event?.contexts?.['trace']).toMatchObject({ span_id: failed?.span_id });
  });

  it('names the agent a task is given to', async () => {
    sdk.init();
    const seen = vi.fn();
    const own = Probara.createFlueInstrumentation();
    const operation = { type: 'agent', operationId: 'op-1' };
    own.observe({ type: 'task_start', taskId: 'task-1', agent: 'Reviewer' }, {});
    await own.interceptor(operation, { taskId: 'task-1', agentName: 'Root' }, async () => {
      own.observe({ type: 'turn', operationId: 'op-1', taskId: 'task-1', agentName: 'Root' }, {});
      await Promise.resolve();
      seen();
    });
    await own.interceptor({ type: 'shell' }, {}, () => Promise.resolve(seen()));
    expect(seen).toHaveBeenCalledTimes(2);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual(['gen_ai.invoke_agent invoke_agent Reviewer']);
  });

  it('goes on with the trace that another process stored, and ends what is open when disposed', async () => {
    sdk.init();
    const own = Probara.createFlueInstrumentation();
    const traceId = 'a'.repeat(32);
    const traceCarrier = { traceparent: `00-${traceId}-${'b'.repeat(16)}-01` };
    const context = { traceCarrier, submissionId: 'sub-1', agentName: 'Root' };
    const wrapper = { type: 'agent', operationId: 'sub-1' };
    const operation = { type: 'agent', operationId: 'op-1' };
    await inRequest(() =>
      own.interceptor(wrapper, context, () =>
        own.interceptor(operation, context, async () => {
          own.observe({ type: 'tool_start', toolCallId: 'call-1', toolName: 'slow' }, {});
          await own.dispose();
        }),
      ),
    );
    const spans = ofAgents(await segmentsSent(sdk.ingest, 2));
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent Root',
      '  gen_ai.execute_tool execute_tool slow',
    ]);
    const agent = spans.find(({ name }) => name.startsWith('invoke_agent'));
    expect(agent).toMatchObject({ trace_id: traceId, parent_span_id: 'b'.repeat(16) });
  });
});
