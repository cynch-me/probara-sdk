import '../../register.js';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import {
  Harness,
  MemoryStorage,
  ProviderDoc,
  createRegistry,
  defineExtension,
  defineTool,
  type HarnessOptions,
} from '@earendil-works/pi-durable';
import { describe, expect, it } from 'vitest';
import { RECORD, genAi, inRequest, models } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, eventsSent, segmentsSent, tree, type SentSpan } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const context = BACKGROUND_CONTEXT;
const agent = { model: { provider: 'openai', modelId: 'gpt-test' } };
type Telemetry = NonNullable<HarnessOptions['telemetry']>;

const weather = (run: () => string) =>
  defineExtension({
    name: 'sky',
    tools: [
      defineTool({
        name: 'weather',
        description: 'Says the weather',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        } as never,
        execute: async () => {
          await Promise.resolve();
          return { output: [{ type: 'text', text: run() }] };
        },
      }),
    ],
  });

async function connect(run = () => 'secret sky', more: Partial<HarnessOptions> = {}) {
  const { origin, requests } = await models(sdk);
  const client = createModels();
  client.setProvider(
    createProvider({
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
    }),
  );
  const registry = createRegistry();
  registry.install(weather(run));
  const options: HarnessOptions = { models: client, registry, ...more };
  return { options, requests };
}

const ofAgents = (spans: readonly SentSpan[]) =>
  spans.filter((span) => String(attribute(span, 'sentry.op')).startsWith('gen_ai.'));

describe('pi-durable', () => {
  it('nests the calls of a run in it, in the trace of who asked', async () => {
    sdk.init();
    const { options, requests } = await connect();
    const harness = await Harness.open(new MemoryStorage(), options, context);
    const root = await harness.root(context, { agent });
    const asked = await inRequest(async () => {
      const submission = await root.submit(
        { type: 'input', content: 'How is the weather in Lisbon?' },
        context,
      );
      return submission.wait(context);
    });
    expect(asked.status).toBe('done');
    const again = await inRequest(async () => {
      const submission = await root.submit({ type: 'input', content: 'thanks' }, context);
      return submission.wait(context);
    });
    expect(again.status).toBe('done');
    const session = await harness.snapshot(ProviderDoc, root.id, context);
    await harness.close(context);
    expect(requests).toHaveLength(3);
    const all = await segmentsSent(sdk.ingest, 4);
    const spans = ofAgents(all);
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      '  gen_ai.chat chat gpt-test',
      '  gen_ai.execute_tool execute_tool weather',
      '  gen_ai.chat chat gpt-test',
      'gen_ai.invoke_agent invoke_agent',
      '  gen_ai.chat chat gpt-test',
    ]);
    const callers = all.filter(({ name }) => name === 'request');
    const runs = spans.filter(({ name }) => name === 'invoke_agent');
    expect(runs.map((run) => [run.trace_id, run.parent_span_id])).toEqual(
      callers.map((caller) => [caller.trace_id, caller.span_id]),
    );
    expect(runs.every((run) => run.is_segment && run.status === 'ok')).toBe(true);
    expect(attribute(runs[0], 'sentry.origin')).toBe('auto.ai.pi_durable');
    expect(session?.sessionId).toEqual(expect.any(String));
    for (const span of spans) {
      expect(attribute(span, 'gen_ai.conversation.id')).toBe(session?.sessionId);
    }
    expect(genAi(spans.find(({ name }) => name.startsWith('execute_tool')))).toMatchObject({
      'tool.name': 'weather',
      'tool.description': 'Says the weather',
      'tool.call.id': 'call_1',
    });
    expect(JSON.stringify(spans)).not.toMatch(/secret|Lisbon/);
  });

  it('records the arguments and the result of a tool when it is told to', async () => {
    sdk.init(RECORD);
    const { options } = await connect(() => 'clear');
    const harness = await Harness.open(new MemoryStorage(), options, context);
    const root = await harness.root(context, { agent });
    const submission = await root.submit({ type: 'input', content: 'weather?' }, context);
    await submission.wait(context);
    await harness.close(context);
    const spans = ofAgents(await segmentsSent(sdk.ingest));
    const tool = genAi(spans.find(({ name }) => name.startsWith('execute_tool')));
    expect(tool['tool.call.arguments']).toBe('{"city":"Lisbon"}');
    expect(String(tool['tool.call.result'])).toContain('clear');
  });

  it('marks the run and the tool that failed, and reports the failure of the tool', async () => {
    sdk.init();
    const reports: string[] = [];
    const { options } = await connect(
      () => {
        throw new TypeError('no sky');
      },
      {
        settings: { retry: { maxRetries: 0 } } as never,
        onReport: ({ kind }) => reports.push(kind),
      },
    );
    const harness = await Harness.open(new MemoryStorage(), options, context);
    const root = await harness.root(context, { agent });
    const ask = async (content: string) =>
      (await root.submit({ type: 'input', content }, context)).wait(context);
    expect((await ask('weather?')).status).toBe('done');
    expect((await ask('break')).status).toBe('unanswered');
    await harness.close(context);
    const spans = ofAgents(await segmentsSent(sdk.ingest, 2));
    const tool = spans.find(({ name }) => name.startsWith('execute_tool'));
    expect(attribute(tool, 'error.type')).toBe('TypeError');
    const runs = spans.filter(({ name }) => name === 'invoke_agent');
    expect(runs.map(({ status }) => status)).toEqual(['ok', 'error']);
    const events = await eventsSent(sdk.ingest);
    expect(events[0]?.exception?.values[0]).toMatchObject({ type: 'TypeError', value: 'no sky' });
  });

  it('ends the run that was going when the harness closes', async () => {
    sdk.init();
    const { options, requests } = await connect();
    const harness = await Harness.open(new MemoryStorage(), options, context);
    const root = await harness.root(context, { agent });
    await root.submit({ type: 'input', content: 'wait' }, context);
    await expect.poll(() => requests.length).toBe(1);
    await harness.close(context);
    const spans = ofAgents(await segmentsSent(sdk.ingest));
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      '  gen_ai.chat chat gpt-test',
    ]);
    expect(spans.map((span) => attribute(span, 'sentry.status.message'))).toEqual([
      'cancelled',
      'cancelled',
    ]);
  });

  it('sends the failures the library only reports, and still tells the app', async () => {
    sdk.init();
    const told: unknown[] = [];
    const fake = {
      open(_storage: unknown, options: Partial<HarnessOptions>) {
        const report = { kind: 'host_error', callback: 'wake', error: new RangeError('no wake') };
        options.onReport?.(report as never);
        return Promise.resolve({});
      },
    };
    await Probara.instrumentPiDurable(fake).open({}, { onReport: ({ kind }) => told.push(kind) });
    expect(told).toEqual(['host_error']);
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]).toMatchObject({
      type: 'RangeError',
      mechanism: { type: 'auto.ai.pi_durable', handled: true },
    });
  });

  it('keeps the telemetry of the app, by hand too, and never counts twice', async () => {
    sdk.init();
    const names: string[] = [];
    const extracted: unknown[] = [];
    const span = {
      propagation: {
        inject: () => ({ app: 'carrier' }),
        extract: (carrier: Record<string, string> | undefined) => {
          extracted.push(carrier);
          return span;
        },
      },
      startSpan: async (
        { name }: { name: string },
        callback: (own: never) => unknown,
      ): Promise<never> => {
        names.push(name);
        return (await callback(span as never)) as never;
      },
      addLink: () => undefined,
      addEvent: () => undefined,
      setAttributes: () => undefined,
      setStatus: () => undefined,
    };
    const { options } = await connect(undefined, { telemetry: span as unknown as Telemetry });
    const Instrumented = Probara.instrumentPiDurable(Harness);
    const harness = await Instrumented.open(new MemoryStorage(), options, context);
    const root = await harness.root(context, { agent });
    const submission = await root.submit({ type: 'input', content: 'hello' }, context);
    await submission.wait(context);
    await harness.close(context);
    expect(tree(ofAgents(await segmentsSent(sdk.ingest)))).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      '  gen_ai.chat chat gpt-test',
      '  gen_ai.execute_tool execute_tool weather',
      '  gen_ai.chat chat gpt-test',
    ]);
    expect(names).toContain('pi.durable.submit');
    expect(names).toContain('pi.durable.phase');
    expect(extracted).toContainEqual({ app: 'carrier' });
  });
});
