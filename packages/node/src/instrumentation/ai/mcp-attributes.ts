import {
  getActiveSpan,
  getRootSpan,
  RecordingSpan,
  type Attributes,
  type AttributeValue,
  type Client,
  type Span,
} from '@probara/error-core';
import { clientAddress } from '../../privacy.js';
import { encodeContent } from './content.js';
import type { Recording } from './model-call.js';
import { listOf, methodOf, numberOf, objectOf, stringOf, type Json } from './values.js';

const MAX_ARGUMENTS = 50;
const TARGET_KEYS: Readonly<Record<string, string>> = {
  'tools/call': 'name',
  'prompts/get': 'name',
};
const TRANSPORTS: readonly (readonly [name: RegExp, transport: string, network: string])[] = [
  [/streamable|http/i, 'http', 'tcp'],
  [/sse/i, 'sse', 'tcp'],
  [/websocket/i, 'websocket', 'tcp'],
  [/stdio/i, 'stdio', 'pipe'],
  [/memory/i, 'in-memory', 'pipe'],
];
const VERSION_HEADER = 'mcp-protocol-version';
const CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
const PROTOCOL_VERSION = 'io.modelcontextprotocol/protocolVersion';

export interface Peer {
  client?: Json;
  version?: string | undefined;
}

export interface Connection {
  protocol: object;
  transport: Json;
  peer: Peer;
}

export function spanNameOf(method: string, params: Json): string {
  const target = stringOf(params[TARGET_KEYS[method] ?? '']);
  return target === undefined ? method : `${method} ${target}`;
}

function encoded(value: unknown): string | undefined {
  const content = encodeContent(value);
  return typeof value === 'string' ? JSON.stringify(content) : content;
}

const simple = (value: unknown): string | undefined =>
  typeof value === 'number' ? String(value) : stringOf(value);

function identity(side: 'client' | 'server', info: Json): Attributes {
  return Object.fromEntries(
    ['name', 'title', 'version'].map((key) => [`mcp.${side}.${key}`, stringOf(info[key])]),
  );
}

function networkAttributes(
  client: Client,
  extra: Json,
  transport: Json,
  local: Span | undefined,
): Attributes {
  const name = objectOf(transport).constructor.name;
  const [, kind, network] = TRANSPORTS.find(([pattern]) => pattern.test(name)) ?? [];
  const active = local ?? getActiveSpan();
  const root = active === undefined ? undefined : getRootSpan(active);
  const served = root instanceof RecordingSpan ? root.attributes : {};
  const headers = objectOf(objectOf(extra['requestInfo'])['headers']);
  const personal = client.telemetry.dataCollection.userInfo;
  const own = personal ? clientAddress(headers as Record<string, string | undefined>) : undefined;
  return {
    'mcp.transport': kind ?? 'custom',
    'network.transport': network,
    'network.protocol.version': stringOf(served['network.protocol.version']),
    'client.address': personal ? (own ?? stringOf(served['client.address'])) : undefined,
    'client.port': personal ? numberOf(served['client.port']) : undefined,
  };
}

export function connectionAttributes(
  client: Client,
  { protocol, transport, peer }: Connection,
  params: Json,
  extra: Json,
  local: Span | undefined,
): Attributes {
  const meta = objectOf(params['_meta']);
  const headers = objectOf(objectOf(extra['requestInfo'])['headers']);
  const known = methodOf(protocol, 'getClientVersion')?.call(protocol);
  return {
    ...networkAttributes(client, extra, transport, local),
    ...identity('client', objectOf(meta[CLIENT_INFO] ?? known ?? peer.client)),
    ...identity('server', objectOf(objectOf(protocol)['_serverInfo'])),
    'mcp.session.id': stringOf(transport['sessionId']) ?? stringOf(extra['sessionId']),
    'mcp.protocol.version':
      stringOf(meta[PROTOCOL_VERSION]) ?? stringOf(headers[VERSION_HEADER]) ?? peer.version,
  };
}

function progressAttributes(params: Json): Attributes {
  const progress = numberOf(params['progress']);
  const total = numberOf(params['total']);
  const isRatio = progress !== undefined && total !== undefined && total !== 0;
  return {
    'mcp.progress.token': simple(params['progressToken']),
    'mcp.progress.current': progress,
    'mcp.progress.total': total,
    'mcp.progress.percentage': isRatio ? (progress / total) * 100 : undefined,
  };
}

export function messageAttributes(
  client: Client,
  method: string,
  params: Json,
  recording: Recording,
  contents: boolean,
): Attributes {
  const name = stringOf(params['name']);
  const uri = stringOf(params['uri']);
  const attributes: Record<string, AttributeValue | undefined> = {
    'mcp.method.name': method,
    'mcp.resource.uri': client.telemetry.dataCollection.userInfo ? uri : undefined,
    'mcp.resource.protocol': /^([a-z][\w+.-]*):/i.exec(uri ?? '')?.[1],
  };
  switch (method) {
    case 'tools/call':
      Object.assign(attributes, { 'mcp.tool.name': name, 'gen_ai.tool.name': name });
      break;
    case 'prompts/get':
      Object.assign(attributes, { 'mcp.prompt.name': name, 'gen_ai.prompt.name': name });
      break;
    case 'notifications/cancelled':
      attributes['mcp.cancelled.request_id'] = simple(params['requestId']);
      if (contents) attributes['mcp.cancelled.reason'] = encodeContent(params['reason']);
      break;
    case 'notifications/progress':
      Object.assign(attributes, progressAttributes(params));
      if (contents) attributes['mcp.progress.message'] = encodeContent(params['message']);
      break;
    case 'notifications/message':
      Object.assign(attributes, {
        'mcp.logging.level': stringOf(params['level']),
        'mcp.logging.logger': stringOf(params['logger']),
        'mcp.logging.data_type': typeof params['data'],
        'mcp.logging.message': contents ? encodeContent(params['data']) : undefined,
      });
      break;
  }
  if (recording.inputs && method in TARGET_KEYS) {
    for (const [key, value] of Object.entries(objectOf(params['arguments'])).slice(
      0,
      MAX_ARGUMENTS,
    )) {
      attributes[`mcp.request.argument.${key}`] = encoded(value);
    }
  }
  return attributes;
}

/** A task runs after the call that started it was answered: only its status says it failed. */
function taskFailure(task: unknown): string | undefined {
  return objectOf(task)['status'] === 'failed' ? 'task_failed' : undefined;
}

export function resultAttributes(method: string, result: Json, recording: Recording): Attributes {
  const { outputs } = recording;
  if (method === 'tools/call' || method === 'tasks/result') {
    const isError = result['isError'] === true;
    return {
      'mcp.tool.result.is_error': isError,
      'mcp.tool.result.content_count': listOf(result['content']).length,
      'mcp.tool.result.content': outputs ? encodeContent(result['content']) : undefined,
      'error.type': isError ? 'tool_error' : taskFailure(result['task']),
    };
  }
  if (method === 'tasks/get') return { 'error.type': taskFailure(result) };
  if (method !== 'prompts/get') return {};
  const messages = listOf(result['messages']);
  return {
    'mcp.prompt.result.message_count': messages.length,
    'mcp.prompt.result.description': outputs ? encodeContent(result['description']) : undefined,
    'mcp.prompt.result.message_content':
      outputs && messages.length > 0
        ? encodeContent(messages.map((message) => objectOf(message)['content']))
        : undefined,
  };
}
