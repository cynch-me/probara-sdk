import '../../register.js';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { RECORD, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { startSession } from '../../../test/servers/sessions.js';
import { attribute, eventsSent, tree } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
type Run = (input: { city: string }) => string | Promise<string>;

const weather = (run: Run) => ({
  type: 'custom' as const,
  name: 'weather',
  description: 'The weather of a city',
  input_schema: { type: 'object' as const, properties: { city: { type: 'string' } } },
  parse: (input: unknown) => input as { city: string },
  run,
});

const ask = (run: Run) => ({
  model: 'claude-test',
  max_tokens: 50,
  messages: [{ role: 'user' as const, content: 'weather in Lisbon?' }],
  tools: [weather(run)],
});

async function connect() {
  const server = await models(sdk);
  return new Anthropic({ baseURL: server.origin, apiKey: 'test', maxRetries: 0 });
}

const LOOP = ['gen_ai.chat chat claude-test', 'gen_ai.execute_tool execute_tool weather'];

describe('the tool runner of Anthropic', () => {
  it.each([false, true])('records each reply and tool it runs, streaming: %s', async (stream) => {
    sdk.init(RECORD);
    const client = await connect();
    const answer = await inRequest(() =>
      client.beta.messages
        .toolRunner({ ...ask(({ city }) => `sunny in ${city}`), stream })
        .runUntilDone(),
    );
    expect(answer.content).toMatchObject([{ type: 'text', text: 'It is sunny.' }]);
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([...LOOP, LOOP[0]]);
    const [asked, tool, answered] = spans.sort((a, b) => a.start_timestamp - b.start_timestamp);
    expect(genAi(asked)).toMatchObject({
      'usage.input_tokens': 20,
      'response.finish_reasons': '["tool_use"]',
    });
    expect(genAi(answered)).toMatchObject({ 'response.finish_reasons': '["end_turn"]' });
    expect(attribute(tool, 'sentry.origin')).toBe('auto.ai.anthropic');
    expect(genAi(tool)).toMatchObject({
      'tool.name': 'weather',
      'tool.description': 'The weather of a city',
      'tool.call.id': 'toolu_1',
      'tool.call.result': 'sunny in Lisbon',
    });
    expect(parsed(tool, 'gen_ai.tool.call.arguments')).toEqual({ city: 'Lisbon' });
  });

  it('records the tools added while it runs, and keeps contents out unless asked', async () => {
    sdk.init();
    const client = await connect();
    await inRequest(async () => {
      const { tools, ...rest } = ask(() => 'sunny');
      const runner = client.beta.messages.toolRunner({ ...rest, tools: [] });
      runner.addTools(...tools);
      await runner.runUntilDone();
    });
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([...LOOP, LOOP[0]]);
    const tool = spans.find((span) => span.name === 'execute_tool weather');
    expect(genAi(tool)).not.toHaveProperty('tool.call.arguments');
    expect(genAi(tool)).not.toHaveProperty('tool.call.result');
  });

  it('takes the options of the integration for its tools', async () => {
    const recordInputs = vi.fn(({ operation }: { operation: string }) => operation !== 'chat');
    sdk.init({ integrations: [Probara.anthropicIntegration({ recordInputs })] });
    const client = await connect();
    await inRequest(() => client.beta.messages.toolRunner(ask(() => 'sunny')).runUntilDone());
    const spans = await aiSpans(sdk.ingest);
    const tool = spans.find((span) => span.name === 'execute_tool weather');
    expect(genAi(tool)).toHaveProperty('tool.call.arguments');
    expect(genAi(tool)).not.toHaveProperty('tool.call.result');
    expect(genAi(spans[0])).not.toHaveProperty('input.messages');
  });

  it('reports the errors the runner hides in what it tells the model', async () => {
    sdk.init();
    const client = await connect();
    const failure = new RangeError('no such city');
    const runner = client.beta.messages.toolRunner(ask(() => Promise.reject(failure)));
    await inRequest(() => runner.runUntilDone());
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]).toMatchObject({
      type: 'RangeError',
      mechanism: { type: 'auto.ai.anthropic', handled: true },
    });
    const tool = (await aiSpans(sdk.ingest)).find((span) => span.name === 'execute_tool weather');
    expect(tool?.status).toBe('error');
    expect(event?.contexts?.['trace']).toMatchObject({ span_id: tool?.span_id });
  });

  it('instruments the runners and threads of the client of a bundled app', async () => {
    sdk.init({ defaultIntegrations: false });
    const client = Probara.instrumentAnthropicClient(await connect());
    const streamed = { ...ask(() => 'sunny'), stream: true };
    await inRequest(() => client.beta.messages.toolRunner(streamed).runUntilDone());
    expect(tree(await aiSpans(sdk.ingest))).toEqual([...LOOP, LOOP[0]]);
  });
});

describe('the message threads of Anthropic', () => {
  it('records each turn, sent or streamed, and a refused one', async () => {
    sdk.init(RECORD);
    const client = await connect();
    await inRequest(async () => {
      const thread = client.beta.messages.thread({ model: 'claude-test', max_tokens: 50 });
      await thread.send({ role: 'user', content: 'hello' });
      const stream = thread.stream({ role: 'user', content: 'and now?' });
      expect(await stream.finalText()).toBe('It is sunny.');
      const refused = thread.send({ role: 'user', content: 'break' });
      await expect(refused).rejects.toThrow(Anthropic.BadRequestError);
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map(({ name, status }) => [name, status])).toEqual([
      ['chat claude-test', 'ok'],
      ['chat claude-test', 'ok'],
      ['chat claude-test', 'error'],
    ]);
    expect(genAi(spans[1])).toMatchObject({
      'response.streaming': true,
      'usage.output_tokens': 9,
      'response.finish_reasons': '["end_turn"]',
    });
  });
});

describe('the session runner of Anthropic', () => {
  async function runSession(run: Run) {
    const server = await startSession({ city: 'Lisbon' });
    sdk.after(() => {
      server.close();
    });
    const client = new Anthropic({ baseURL: server.origin, apiKey: 'test', maxRetries: 0 });
    const runner = client.beta.sessions.events.toolRunner('session_1', { tools: [weather(run)] });
    return { server, runner };
  }

  it('records one agent for the session, in a trace of its own, with its tools', async () => {
    sdk.init(RECORD);
    const { server, runner } = await runSession(({ city }) => `sunny in ${city}`);
    const names: string[] = [];
    for await (const call of runner) names.push(call.name);
    expect(names).toEqual(['weather']);
    expect(server.sent).toMatchObject([{ type: 'user.custom_tool_result' }]);
    const spans = await aiSpans(sdk.ingest);
    expect(tree(spans)).toEqual([
      'gen_ai.invoke_agent invoke_agent',
      '  gen_ai.execute_tool execute_tool weather',
    ]);
    for (const span of spans) {
      expect(attribute(span, 'gen_ai.conversation.id')).toBe('session_1');
    }
    expect(attribute(spans[0], 'gen_ai.provider.name') ?? 'anthropic').toBe('anthropic');
  });

  it('ends the agent of a session the app stops, after its tools', async () => {
    sdk.init();
    let isDone = false;
    const { runner } = await runSession(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      isDone = true;
      return 'sunny';
    });
    await inRequest(async () => {
      for await (const call of runner) {
        expect(call.isError).toBe(false);
        break;
      }
    });
    expect(isDone).toBe(true);
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map(({ name }) => name).sort()).toEqual(['execute_tool weather', 'invoke_agent']);
  });
});
