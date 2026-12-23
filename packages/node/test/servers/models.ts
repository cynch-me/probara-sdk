import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { elsewhere, listen } from '../spans.js';

type Json = Record<string, unknown>;

export interface ModelRequest {
  path: string;
  headers: IncomingHttpHeaders;
  body: Json;
}

export interface ModelServer {
  origin: string;
  requests: ModelRequest[];
  closed: string[];
  close(): void;
}

const ARGUMENTS = '{"city":"Lisbon"}';
const REPLY = ['It is ', 'sunny.'];

type Kind = 'text' | 'tool' | 'slow' | 'broken';

const FAILURE = { error: { type: 'invalid_request_error', message: 'secret prompt refused' } };

function kindOf(body: Json): Kind {
  const asked = JSON.stringify(body);
  if (asked.includes('break')) return 'broken';
  if (asked.includes('wait')) return 'slow';
  return asked.includes('weather') && !isAnswered(asked) ? 'tool' : 'text';
}

function chatUsage(): Json {
  return {
    prompt_tokens: 20,
    completion_tokens: 9,
    total_tokens: 29,
    prompt_tokens_details: { cached_tokens: 8 },
    completion_tokens_details: { reasoning_tokens: 4 },
  };
}

const isAnswered = (asked: string): boolean =>
  /"role":"tool"|tool_result|functionResponse|function_call_output/.test(asked);

const chatId = (body: Json): string =>
  isAnswered(JSON.stringify(body)) ? 'chatcmpl-2' : 'chatcmpl-1';

function chat(kind: Kind, body: Json): Json {
  const { model } = body;
  const call = {
    id: 'call_1',
    type: 'function',
    function: { name: 'weather', arguments: ARGUMENTS },
  };
  return {
    id: chatId(body),
    object: 'chat.completion',
    created: 1,
    model: `${String(model)}-2026-01-01`,
    choices: [
      {
        index: 0,
        finish_reason: kind === 'tool' ? 'tool_calls' : 'stop',
        message:
          kind === 'tool'
            ? { role: 'assistant', content: null, tool_calls: [call] }
            : { role: 'assistant', content: REPLY.join('') },
      },
    ],
    usage: chatUsage(),
  };
}

function chatChunks(kind: Kind, body: Json): Json[] {
  const { model } = body;
  const chunk = (delta: Json, finish: string | null = null): Json => ({
    id: chatId(body),
    object: 'chat.completion.chunk',
    created: 1,
    model: `${String(model)}-2026-01-01`,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const call = (fn: Json, id?: string): Json => ({
    tool_calls: [{ index: 0, ...(id === undefined ? {} : { id, type: 'function' }), function: fn }],
  });
  const said =
    kind === 'tool'
      ? [
          chunk({ role: 'assistant', ...call({ name: 'weather', arguments: '' }, 'call_1') }),
          chunk(call({ arguments: ARGUMENTS.slice(0, 6) })),
          chunk(call({ arguments: ARGUMENTS.slice(6) })),
        ]
      : REPLY.map((content) => chunk({ role: 'assistant', content }));
  return [
    ...said,
    chunk({}, kind === 'tool' ? 'tool_calls' : 'stop'),
    { ...chunk({}), choices: [], usage: chatUsage() },
  ];
}

function response(kind: Kind, model: unknown): Json {
  const output =
    kind === 'tool'
      ? {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'weather',
          arguments: ARGUMENTS,
        }
      : {
          type: 'message',
          id: 'msg_1',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: REPLY.join(''), annotations: [] }],
        };
  return {
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    status: 'completed',
    model: `${String(model)}-2026-01-01`,
    output: [output],
    usage: {
      input_tokens: 20,
      input_tokens_details: { cached_tokens: 8 },
      output_tokens: 9,
      output_tokens_details: { reasoning_tokens: 4 },
      total_tokens: 29,
    },
  };
}

function responseEvents(kind: Kind, model: unknown): Json[] {
  const whole = response(kind, model);
  const [item] = whole['output'] as Json[];
  const started = { ...whole, status: 'in_progress', output: [], usage: null };
  const place = { output_index: 0, item_id: item?.['id'], content_index: 0 };
  const deltas =
    kind === 'tool'
      ? [{ type: 'response.function_call_arguments.delta', ...place, delta: ARGUMENTS }]
      : [
          {
            type: 'response.content_part.added',
            ...place,
            part: { type: 'output_text', text: '', annotations: [] },
          },
          ...REPLY.map((delta) => ({ type: 'response.output_text.delta', ...place, delta })),
        ];
  return [
    { type: 'response.created', response: started },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: kind === 'tool' ? { ...item, arguments: '' } : { ...item, content: [] },
    },
    ...deltas,
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: whole },
  ];
}

function claude(kind: Kind, model: unknown): Json {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: `${String(model)}-2026`,
    content:
      kind === 'tool'
        ? [
            {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'weather',
              input: JSON.parse(ARGUMENTS) as Json,
            },
          ]
        : [{ type: 'text', text: REPLY.join('') }],
    stop_reason: kind === 'tool' ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 9,
      cache_read_input_tokens: 8,
      cache_creation_input_tokens: 2,
    },
  };
}

function claudeEvents(kind: Kind, model: unknown): Json[] {
  const whole = claude(kind, model);
  const usage = whole['usage'] as Json;
  const isTool = kind === 'tool';
  const block = isTool
    ? { type: 'tool_use', id: 'toolu_1', name: 'weather', input: {} }
    : { type: 'text', text: '' };
  const deltas = isTool
    ? [ARGUMENTS.slice(0, 6), ARGUMENTS.slice(6)].map((partial_json) => ({
        type: 'input_json_delta',
        partial_json,
      }))
    : REPLY.map((text) => ({ type: 'text_delta', text }));
  return [
    {
      type: 'message_start',
      message: { ...whole, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } },
    },
    { type: 'content_block_start', index: 0, content_block: block },
    ...deltas.map((delta) => ({ type: 'content_block_delta', index: 0, delta })),
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: whole['stop_reason'], stop_sequence: null },
      usage: { output_tokens: 9 },
    },
    { type: 'message_stop' },
  ];
}

function gemini(kind: Kind, text: string, finish?: string): Json {
  const part =
    kind === 'tool'
      ? { functionCall: { id: 'call_1', name: 'weather', args: JSON.parse(ARGUMENTS) as Json } }
      : { text };
  return {
    responseId: 'gemini-1',
    modelVersion: 'gemini-test-001',
    candidates: [
      {
        index: 0,
        content: { role: 'model', parts: [part] },
        ...(finish === undefined ? {} : { finishReason: finish }),
      },
    ],
    usageMetadata: {
      promptTokenCount: 20,
      candidatesTokenCount: 5,
      thoughtsTokenCount: 4,
      cachedContentTokenCount: 8,
      totalTokenCount: 29,
    },
  };
}

const COUNTED = { input_tokens: 12, output_tokens: 3 };
const GOOGLE_COUNTED = {
  total_input_tokens: 12,
  total_tool_use_tokens: 8,
  total_output_tokens: 5,
  total_thought_tokens: 4,
  total_cached_tokens: 8,
  total_tokens: 29,
};

function interaction(kind: Kind, { model, agent }: Json): Json {
  return {
    id: 'int_1',
    object: 'interaction',
    status: kind === 'tool' ? 'requires_action' : 'completed',
    ...(agent === undefined ? { model: `${String(model)}-001` } : { agent }),
    steps: [
      { type: 'user_input', content: [{ type: 'text', text: 'echoed' }] },
      kind === 'tool'
        ? {
            type: 'function_call',
            id: 'call_1',
            name: 'weather',
            arguments: JSON.parse(ARGUMENTS) as Json,
          }
        : { type: 'model_output', content: [{ type: 'text', text: REPLY.join('') }] },
    ],
    usage: GOOGLE_COUNTED,
  };
}

function interactionEvents(kind: Kind, body: Json): Json[] {
  const whole = interaction(kind, body);
  const step =
    kind === 'tool'
      ? { type: 'function_call', id: 'call_1', name: 'weather', arguments: {} }
      : { type: 'model_output', content: [] };
  const deltas =
    kind === 'tool'
      ? [{ type: 'arguments_delta', arguments: ARGUMENTS }]
      : REPLY.map((text) => ({ type: 'text', text }));
  return [
    {
      event_type: 'interaction.created',
      interaction: { ...whole, status: 'in_progress', steps: [], usage: undefined },
    },
    { event_type: 'step.start', index: 0, step },
    ...deltas.map((delta) => ({ event_type: 'step.delta', index: 0, delta })),
    { event_type: 'step.stop', index: 0 },
    { event_type: 'interaction.completed', interaction: { ...whole, steps: undefined } },
  ];
}

function completion(model: unknown, text: string, reason: string | null): Json {
  return { type: 'completion', id: 'compl_1', completion: text, stop_reason: reason, model };
}

function decisionOf(path: string, body: Json): Json {
  const answers = { urgent: { type: 'noul', noul: 0.9 } };
  const isGoogle = path.endsWith('/decisions') && !Array.isArray(body['questions']);
  if (isGoogle) return { answers, usage: GOOGLE_COUNTED };
  return {
    model: `${String(body['model'])}-001`,
    answers: path.endsWith('/decisions')
      ? [{ type: 'predicate', name: 'urgent', probability: 0.9 }]
      : answers,
    usage: COUNTED,
  };
}

function answerOf(path: string, kind: Kind, body: Json): Json {
  const { model } = body;
  if (/\/(?:decisions|systemone)$/.test(path)) return decisionOf(path, body);
  if (path.endsWith('/interactions')) return interaction(kind, body);
  if (path.endsWith('/complete')) return completion(model, REPLY.join(''), 'stop_sequence');
  if (path.endsWith('/conversations')) {
    return { id: 'conv_1', object: 'conversation', created_at: 1, metadata: {} };
  }
  if (path.includes('embedContent') || path.includes('batchEmbedContents')) {
    return { embeddings: [{ values: [0.1, 0.2] }], embedding: { values: [0.1, 0.2] } };
  }
  if (path.endsWith('/embeddings')) {
    return {
      id: 'embd-1',
      object: 'list',
      model,
      data: [body['input']].flat().map((_input, index) => ({
        object: 'embedding',
        index,
        embedding: [0.1, 0.2],
      })),
      usage: { prompt_tokens: 6, total_tokens: 6 },
    };
  }
  if (path.endsWith('/messages')) return claude(kind, model);
  if (path.endsWith('/responses')) return response(kind, model);
  if (path.includes('generateContent')) return gemini(kind, REPLY.join(''), 'STOP');
  return chat(kind, body);
}

function eventsOf(path: string, kind: Kind, body: Json): Json[] {
  const { model } = body;
  if (path.endsWith('/messages')) return claudeEvents(kind, model);
  if (path.endsWith('/responses')) return responseEvents(kind, model);
  if (path.endsWith('/interactions')) return interactionEvents(kind, body);
  if (path.endsWith('/complete')) {
    return [completion(model, 'It is ', null), completion(model, 'sunny.', 'stop_sequence')];
  }
  if (path.includes('streamGenerateContent')) {
    return kind === 'tool'
      ? [gemini(kind, '', 'STOP')]
      : REPLY.map((text, index) => gemini(kind, text, index === 1 ? 'STOP' : undefined));
  }
  return chatChunks(kind, body);
}

async function stream(
  path: string,
  kind: Kind,
  body: Json,
  to: ServerResponse,
  resumesAfter: number | undefined,
): Promise<void> {
  to.writeHead(200, { 'content-type': 'text/event-stream' });
  const isTyped = /\/(?:messages|responses|complete)$/.test(path);
  const events = eventsOf(path, kind, body);
  const first = kind === 'slow' ? (isTyped ? 4 : 1) : events.length;
  for (const [index, event] of events.entries()) {
    if (index === first) {
      if (resumesAfter === undefined) return;
      await new Promise((resolve) => setTimeout(resolve, resumesAfter));
      if (to.destroyed) return;
    }
    const name = isTyped ? `event: ${String(event['type'])}\n` : '';
    to.write(`${name}data: ${JSON.stringify(event)}\n\n`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  if (/\/(?:chat|agents)\/completions$/.test(path)) to.write('data: [DONE]\n\n');
  to.end();
}

/**
 * `waits: false` answers at once also what is told to wait. A stream told to wait never goes on,
 * unless `resumesAfter` says after how many milliseconds.
 */
export async function startModels({
  waits = true,
  resumesAfter,
}: { waits?: boolean; resumesAfter?: number } = {}): Promise<ModelServer> {
  const requests: ModelRequest[] = [];
  const closed: string[] = [];
  const server = elsewhere(
    createServer((request, to) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Json;
        const path = (request.url ?? '').replace(/\?.*$/, '');
        requests.push({ path, headers: request.headers, body });
        to.on('close', () => {
          if (!to.writableFinished) closed.push(path);
        });
        const asked = kindOf(body);
        const kind = asked === 'slow' && !waits ? 'text' : asked;
        if (kind === 'broken') {
          to.writeHead(400, { 'content-type': 'application/json' });
          to.end(JSON.stringify(FAILURE));
          return;
        }
        if (body['stream'] === true || path.includes('streamGenerateContent')) {
          void stream(path, kind, body, to, resumesAfter);
          return;
        }
        if (kind === 'slow') return;
        to.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req_1' });
        to.end(JSON.stringify(answerOf(path, kind, body)));
      });
    }),
  );
  const listening = await listen(server);
  return {
    origin: listening.origin,
    requests,
    closed,
    close() {
      listening.close();
    },
  };
}
