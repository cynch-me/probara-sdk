import '../../register.js';
import * as client2 from '@modelcontextprotocol/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  CreateTaskRequestHandlerExtra,
  TaskRequestHandlerExtra,
} from '@modelcontextprotocol/sdk/experimental/tasks/interfaces.js';
import { InMemoryTaskStore } from '@modelcontextprotocol/sdk/experimental/tasks/stores/in-memory.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as server2 from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { inRequest } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import {
  attribute,
  eventsSent,
  segmentsSent,
  spansOf,
  type SentSpan,
} from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const RECORD = { dataCollection: { mcp: { inputs: true, outputs: true } } };
const INFO = { name: 'forecasts', title: 'Forecasts', version: '1.2.0' };

type Seen = Record<string, unknown>;

function build(
  Server: typeof McpServer,
  wrap: (server: McpServer) => McpServer = (server) => server,
) {
  const server = wrap(new Server(INFO));
  const metas: (Seen | undefined)[] = [];
  server.registerTool(
    'weather',
    { description: 'Says the weather', inputSchema: { city: z.string() } },
    async ({ city }, extra) => {
      metas.push(extra._meta);
      if (city === 'break') throw new TypeError('no such city');
      if (city === 'wait') await new Promise((resolve) => setTimeout(resolve, 400));
      await Probara.startSpan({ name: 'lookup', op: 'test' }, () => Promise.resolve());
      return { content: [{ type: 'text', text: `sunny in ${city}` }] };
    },
  );
  server.registerPrompt('ask', { argsSchema: { topic: z.string() } }, ({ topic }) => ({
    description: 'Asks',
    messages: [{ role: 'user', content: { type: 'text', text: `about ${topic}` } }],
  }));
  server.registerResource('notes', 'notes://secret/1', {}, () => {
    throw new RangeError('no notes');
  });
  return { server, metas };
}

async function pair(server: McpServer) {
  const [near, far] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'tester', version: '3.0.0' });
  await Promise.all([server.connect(far), client.connect(near)]);
  sdk.after(() => client.close());
  return client;
}

const served = (spans: readonly SentSpan[], name: string) =>
  spans.find((span) => span.name === name && attribute(span, 'sentry.op') === 'mcp.server');

function mcp(span: SentSpan | undefined): Seen {
  return Object.fromEntries(
    Object.entries(span?.attributes ?? {})
      .filter(([key]) => /^(?:mcp|network|client|error)\./.test(key))
      .map(([key, value]) => [key, value?.value]),
  );
}

const call = (city: string) => ({ name: 'weather', arguments: { city } });

describe('MCP servers', () => {
  it('records each request in the trace of the client, and no content', async () => {
    sdk.init();
    const { server, metas } = build(McpServer);
    const client = await pair(server);
    await inRequest(async () => {
      expect(await client.callTool(call('Lisbon'))).toMatchObject({
        content: [{ type: 'text', text: 'sunny in Lisbon' }],
      });
      await client.getPrompt({ name: 'ask', arguments: { topic: 'secret' } });
    });
    const spans = await segmentsSent(sdk.ingest, 5);
    const span = served(spans, 'tools/call weather');
    const request = spans.find(({ name }) => name === 'request');
    expect(span?.is_segment).toBe(true);
    expect(span?.trace_id).toBe(request?.trace_id);
    expect(span?.parent_span_id).toBe(request?.span_id);
    expect(span).not.toHaveProperty('links');
    expect(span?.status).toBe('ok');
    expect(attribute(span, 'sentry.origin')).toBe('auto.function.mcp_server');
    expect(mcp(span)).toEqual({
      'mcp.method.name': 'tools/call',
      'mcp.request.id': '1',
      'mcp.tool.name': 'weather',
      'mcp.transport': 'in-memory',
      'mcp.protocol.version': expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as unknown,
      'mcp.client.name': 'tester',
      'mcp.client.version': '3.0.0',
      'mcp.server.name': 'forecasts',
      'mcp.server.title': 'Forecasts',
      'mcp.server.version': '1.2.0',
      'mcp.tool.result.content_count': 1,
      'mcp.tool.result.is_error': false,
      'network.transport': 'pipe',
    });
    expect(spans.find(({ name }) => name === 'lookup')?.parent_span_id).toBe(span?.span_id);
    expect(served(spans, 'prompts/get ask')).toBeDefined();
    expect(JSON.stringify(spans)).not.toMatch(/Lisbon|secret/);
    expect(metas[0]).toHaveProperty('sentry-trace');
    expect(metas[0]).toHaveProperty('baggage');
  });

  it('records arguments and results when it is told to', async () => {
    sdk.init(RECORD);
    const client = await pair(build(McpServer).server);
    await inRequest(async () => {
      await client.callTool(call('Lisbon'));
      await client.getPrompt({ name: 'ask', arguments: { topic: 'rain' } });
    });
    const spans = await segmentsSent(sdk.ingest, 5);
    expect(mcp(served(spans, 'tools/call weather'))).toMatchObject({
      'mcp.request.argument.city': '"Lisbon"',
      'mcp.tool.result.content': '[{"type":"text","text":"sunny in Lisbon"}]',
    });
    expect(mcp(served(spans, 'prompts/get ask'))).toMatchObject({
      'mcp.prompt.name': 'ask',
      'mcp.request.argument.topic': '"rain"',
      'mcp.prompt.result.description': 'Asks',
      'mcp.prompt.result.message_count': 1,
      'mcp.prompt.result.message_content': expect.stringContaining('about rain') as unknown,
    });
  });

  it('captures the errors its handlers throw, which the library hides', async () => {
    sdk.init();
    const client = await pair(build(McpServer).server);
    await inRequest(async () => {
      expect(await client.callTool(call('break'))).toMatchObject({ isError: true });
      await expect(client.readResource({ uri: 'notes://secret/1' })).rejects.toThrow('no notes');
      await expect(
        client.callTool({ name: 'weather', arguments: { city: 1 } }),
      ).resolves.toMatchObject({ isError: true });
    });
    const events = await eventsSent(sdk.ingest, 2);
    expect(
      events.map((event) => [
        event.exception?.values.at(-1)?.type,
        event.exception?.values.at(-1)?.mechanism?.type,
        event.contexts?.['mcp'],
      ]),
    ).toEqual([
      ['TypeError', 'auto.function.mcp_server', { error_type: 'tool_execution', name: 'weather' }],
      [
        'RangeError',
        'auto.function.mcp_server',
        { error_type: 'resource_execution', name: 'notes' },
      ],
    ]);
    const spans = await segmentsSent(sdk.ingest, 6);
    const failed = served(spans, 'tools/call weather');
    expect(failed?.status).toBe('error');
    expect(mcp(failed)).toMatchObject({
      'mcp.tool.result.is_error': true,
      'error.type': 'tool_error',
    });
    expect(events[0]?.contexts?.['trace']).toMatchObject({ span_id: failed?.span_id });
    const read = served(spans, 'resources/read');
    expect(read?.status).toBe('error');
    expect(mcp(read)).toMatchObject({ 'mcp.resource.protocol': 'notes', 'error.type': '-32603' });
    expect(mcp(read)).not.toHaveProperty(['mcp.resource.uri']);
  });

  it('records notifications of both sides, and marks a cancelled request', async () => {
    sdk.init(RECORD);
    const { server } = build(McpServer);
    server.server.registerCapabilities({ logging: {} });
    const client = await pair(server);
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort('changed my mind');
    }, 50);
    await inRequest(() =>
      expect(
        client.callTool(call('wait'), undefined, { signal: controller.signal }),
      ).rejects.toThrow(),
    );
    await server.server.sendLoggingMessage({ level: 'info', logger: 'app', data: 'started' });
    const spans = await segmentsSent(sdk.ingest, 6);
    expect(attribute(served(spans, 'tools/call weather'), 'sentry.status.message')).toBe(
      'cancelled',
    );
    const received = spans.find(({ name }) => name === 'notifications/cancelled');
    expect(attribute(received, 'sentry.op')).toBe('mcp.notification.client_to_server');
    expect(attribute(received, 'sentry.origin')).toBe('auto.function.mcp_server.notification');
    expect(mcp(received)).toMatchObject({
      'mcp.cancelled.request_id': '1',
      'mcp.cancelled.reason': 'changed my mind',
    });
    const sent = spans.find(({ name }) => name === 'notifications/message');
    expect(attribute(sent, 'sentry.op')).toBe('mcp.notification.server_to_client');
    expect(mcp(sent)).toMatchObject({
      'mcp.logging.level': 'info',
      'mcp.logging.logger': 'app',
      'mcp.logging.data_type': 'string',
      'mcp.logging.message': 'started',
    });
  });

  it('ends the requests still open when the connection closes', async () => {
    sdk.init();
    const client = await pair(build(McpServer).server);
    await inRequest(async () => {
      const waiting = client.callTool(call('wait'));
      setTimeout(() => void client.close(), 50);
      await expect(waiting).rejects.toThrow();
    });
    const spans = await segmentsSent(sdk.ingest, 4);
    expect(attribute(served(spans, 'tools/call weather'), 'sentry.status.message')).toBe(
      'cancelled',
    );
  });

  it('never replaces the trace a client gives by itself', async () => {
    sdk.init({ propagateTraceparent: true });
    const { server, metas } = build(McpServer);
    const client = await pair(server);
    const trace = `${'a'.repeat(32)}-${'b'.repeat(16)}-1`;
    const params = { ...call('Lisbon'), _meta: { 'sentry-trace': trace, own: 1 } };
    await inRequest(async () => {
      await client.callTool(params);
      await client.callTool(call('Porto'));
    });
    expect(params._meta).toEqual({ 'sentry-trace': trace, own: 1 });
    expect(metas[0]).toEqual({ 'sentry-trace': trace, own: 1 });
    expect(metas[1]).toHaveProperty('traceparent');
    const spans = await segmentsSent(sdk.ingest, 5);
    expect(served(spans, 'tools/call weather')?.trace_id).toBe('a'.repeat(32));
  });

  it('links a request over HTTP to the span of its HTTP request', async () => {
    sdk.init({ dataCollection: { userInfo: true } });
    const origin = await sdk.serve((request, response) => {
      const transport = new StreamableHTTPServerTransport();
      const { server } = build(McpServer);
      void server
        .connect(transport as Parameters<typeof server.connect>[0])
        .then(() => transport.handleRequest(request, response));
    });
    const client = new Client({ name: 'tester', version: '3.0.0' });
    const http = new StreamableHTTPClientTransport(new URL(origin), {
      requestInit: { headers: { 'x-forwarded-for': '203.0.113.7' } },
    });
    await client.connect(http);
    sdk.after(() => client.close());
    await inRequest(() => client.callTool(call('Lisbon')));
    const spans = await segmentsSent(sdk.ingest, 5);
    const span = served(spans, 'tools/call weather') as SentSpan & {
      links?: { span_id: string }[];
    };
    const request = spans.find(({ span_id: id }) => id === span.links?.[0]?.span_id);
    expect(attribute(request, 'sentry.op')).toBe('http.server');
    expect(mcp(span)).toMatchObject({
      'mcp.transport': 'http',
      'network.transport': 'tcp',
      'network.protocol.version': '1.1',
      'client.address': '203.0.113.7',
    });
  });

  it('wraps a server by hand, once, with its own options', async () => {
    sdk.init({ defaultIntegrations: false });
    const { server } = build(McpServer, (made) => {
      expect(Probara.wrapMcpServer(made, { recordInputs: true })).toBe(made);
      return Probara.wrapMcpServer(made, { recordInputs: true });
    });
    const client = await pair(server);
    await client.callTool(call('Lisbon'));
    await client.callTool(call('break'));
    expect(await eventsSent(sdk.ingest)).toHaveLength(1);
    const spans = await segmentsSent(sdk.ingest, 4);
    const calls = spans.filter(({ name }) => name === 'tools/call weather');
    expect(calls).toHaveLength(2);
    expect(mcp(calls[0])).toMatchObject({ 'mcp.request.argument.city': '"Lisbon"' });
    expect(mcp(calls[0])).not.toHaveProperty(['mcp.tool.result.content']);
  });

  it.each(['by the loader', 'by hand'])(
    'captures the errors of the tools that run as tasks, followed %s',
    async (way) => {
      const isByHand = way === 'by hand';
      sdk.init(isByHand ? { defaultIntegrations: false } : {});
      const taskStore = new InMemoryTaskStore();
      const made = new McpServer(INFO, {
        capabilities: { tasks: { requests: { tools: { call: {} } } } },
        taskStore,
      });
      const server = isByHand ? Probara.wrapMcpServer(made) : made;
      class Forecast {
        readonly #kind = 'forecast';
        async createTask({ city }: { city: string }, extra: CreateTaskRequestHandlerExtra) {
          if (city === 'break') throw new TypeError(`no such ${this.#kind}`);
          const task = await extra.taskStore.createTask({ ttl: 60_000, pollInterval: 5 });
          await extra.taskStore.storeTaskResult(task.taskId, 'failed', {
            isError: true,
            content: [{ type: 'text', text: 'late' }],
          });
          return { task: (await taskStore.getTask(task.taskId)) ?? task };
        }
        async getTask(_args: unknown, extra: TaskRequestHandlerExtra) {
          return await extra.taskStore.getTask(extra.taskId);
        }
        async getTaskResult(_args: unknown, extra: TaskRequestHandlerExtra) {
          return (await extra.taskStore.getTaskResult(extra.taskId)) as CallToolResult;
        }
      }
      server.experimental.tasks.registerToolTask(
        'forecast',
        { inputSchema: { city: z.string() }, execution: { taskSupport: 'optional' } },
        new Forecast(),
      );
      const client = await pair(server);
      expect(await client.callTool({ name: 'forecast', arguments: { city: 'break' } })).toEqual(
        expect.objectContaining({ isError: true }),
      );
      const taskId = await inRequest(async () => {
        const { tasks } = client.experimental;
        const asked = { name: 'forecast', arguments: { city: 'Lisbon' } };
        let id = '';
        for await (const message of tasks.callToolStream(asked, undefined, {
          task: { ttl: 60_000 },
        })) {
          if (message.type === 'taskCreated') id = message.task.taskId;
        }
        await tasks.getTaskResult(id, CallToolResultSchema);
        return id;
      });
      expect(taskId).not.toBe('');
      const [event, ...others] = await eventsSent(sdk.ingest);
      expect(others).toEqual([]);
      expect(event?.exception?.values.at(-1)).toMatchObject({
        type: 'TypeError',
        value: 'no such forecast',
      });
      expect(event?.contexts?.['mcp']).toEqual({ error_type: 'tool_execution', name: 'forecast' });
      await Probara.flush();
      const spans = spansOf(sdk.ingest);
      const result = served(spans, 'tasks/result');
      expect(result?.status).toBe('error');
      expect(mcp(result)).toMatchObject({
        'mcp.tool.result.is_error': true,
        'error.type': 'tool_error',
      });
      const calls = spans.filter(({ name }) => name === 'tools/call forecast');
      expect(calls.map(({ status }) => status)).toEqual(['error', 'error']);
      expect(mcp(served(spans, 'tasks/get'))).toMatchObject({ 'error.type': 'task_failed' });
    },
  );

  it('works without the SDK, which leaves messages alone', async () => {
    const { server, metas } = build(McpServer, (made) => Probara.wrapMcpServer(made));
    const client = await pair(server);
    await client.callTool(call('Lisbon'));
    expect(metas).toEqual([undefined]);
  });
});

describe('MCP servers of the second version of the SDK', () => {
  it('records requests and errors in the trace of the client', async () => {
    sdk.init(RECORD);
    const { server } = build(server2.McpServer as unknown as typeof McpServer);
    const [near, far] = server2.InMemoryTransport.createLinkedPair();
    const client = new client2.Client({ name: 'tester', version: '3.0.0' });
    await Promise.all([
      (server as unknown as server2.McpServer).connect(far),
      client.connect(near as Parameters<typeof client.connect>[0]),
    ]);
    sdk.after(() => client.close());
    await inRequest(async () => {
      await client.callTool(call('Lisbon'));
      await client.callTool(call('break'));
    });
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values.at(-1)?.type).toBe('TypeError');
    const spans = await segmentsSent(sdk.ingest, 5);
    const [first, second] = spans.filter(({ name }) => name === 'tools/call weather');
    const request = spans.find(({ name }) => name === 'request');
    expect(first?.trace_id).toBe(request?.trace_id);
    expect(mcp(first)).toMatchObject({
      'mcp.request.argument.city': '"Lisbon"',
      'mcp.client.name': 'tester',
      'mcp.server.name': 'forecasts',
      'mcp.tool.result.content': expect.stringContaining('sunny in Lisbon') as unknown,
    });
    expect(second?.status).toBe('error');
  });
});
