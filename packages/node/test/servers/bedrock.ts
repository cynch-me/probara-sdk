/** Answers as the runtime of Amazon Bedrock, which its client asks with HTTP/2. */
import { createServer, type ServerHttp2Stream } from 'node:http2';
import { crc32 } from 'node:zlib';
import { elsewhere, listen, type Listening } from '../spans.js';

type Json = Record<string, unknown>;

const REPLY = ['It is ', 'sunny.'];
const USAGE = {
  inputTokens: 10,
  outputTokens: 9,
  totalTokens: 29,
  cacheReadInputTokens: 8,
  cacheWriteInputTokens: 2,
};
const METRICS = {
  'amazon-bedrock-invocationMetrics': { inputTokenCount: 20, outputTokenCount: 9 },
};
const TOOL = { toolUseId: 'tool_1', name: 'weather' };

/** One message of the event stream of AWS: its lengths, its headers, its body and their checksums. */
function frame(type: string, body: Json): Buffer {
  const headers = Buffer.concat(
    Object.entries({
      ':event-type': type,
      ':content-type': 'application/json',
      ':message-type': 'event',
    }).map(([name, value]) => {
      const size = Buffer.alloc(2);
      size.writeUInt16BE(value.length);
      return Buffer.concat([
        Buffer.from([name.length]),
        Buffer.from(name),
        Buffer.from([7]),
        size,
        Buffer.from(value),
      ]);
    }),
  );
  const payload = Buffer.from(JSON.stringify(body));
  const prelude = Buffer.alloc(12);
  prelude.writeUInt32BE(16 + headers.length + payload.length, 0);
  prelude.writeUInt32BE(headers.length, 4);
  prelude.writeUInt32BE(crc32(prelude.subarray(0, 8)), 8);
  const end = Buffer.alloc(4);
  const whole = Buffer.concat([prelude, headers, payload]);
  end.writeUInt32BE(crc32(whole));
  return Buffer.concat([whole, end]);
}

function converse(isTool: boolean): Json {
  const content = isTool
    ? [{ toolUse: { ...TOOL, input: { city: 'Lisbon' } } }]
    : [{ text: REPLY.join('') }];
  return {
    output: { message: { role: 'assistant', content } },
    stopReason: isTool ? 'tool_use' : 'end_turn',
    usage: USAGE,
    metrics: { latencyMs: 1 },
  };
}

function converseEvents(isTool: boolean): [string, Json][] {
  const deltas = isTool
    ? ['{"city":', '"Lisbon"}'].map((input) => ({ toolUse: { input } }))
    : REPLY.map((text) => ({ text }));
  return [
    ['messageStart', { role: 'assistant' }],
    ...(isTool
      ? [
          ['contentBlockStart', { contentBlockIndex: 0, start: { toolUse: TOOL } }] as [
            string,
            Json,
          ],
        ]
      : []),
    ...deltas.map((delta): [string, Json] => [
      'contentBlockDelta',
      { contentBlockIndex: 0, delta },
    ]),
    ['contentBlockStop', { contentBlockIndex: 0 }],
    ['messageStop', { stopReason: isTool ? 'tool_use' : 'end_turn' }],
    ['metadata', { usage: USAGE, metrics: { latencyMs: 1 } }],
  ];
}

const TEXT = REPLY.join('');
const CLAUDE_USAGE = {
  input_tokens: 10,
  output_tokens: 9,
  cache_read_input_tokens: 8,
  cache_creation_input_tokens: 2,
};

/** What each family of models answers to `InvokeModel`. */
function invoke(model: string): Json {
  if (model.includes('claude')) {
    return {
      id: 'msg_1',
      model: 'claude-test',
      role: 'assistant',
      content: [{ type: 'text', text: TEXT }],
      stop_reason: 'end_turn',
      usage: CLAUDE_USAGE,
    };
  }
  if (model.includes('nova')) return converse(false);
  if (model.includes('embed')) return { embedding: [0.1, 0.2], inputTextTokenCount: 6 };
  if (model.includes('titan')) {
    const result = { outputText: TEXT, tokenCount: 9, completionReason: 'FINISH' };
    return { inputTextTokenCount: 20, results: [result] };
  }
  if (model.includes('llama')) {
    const counts = { prompt_token_count: 20, generation_token_count: 9 };
    return { generation: TEXT, stop_reason: 'stop', ...counts };
  }
  if (model.includes('command-r')) return { text: TEXT, finish_reason: 'COMPLETE' };
  if (model.includes('command')) {
    return { generations: [{ text: TEXT, finish_reason: 'COMPLETE' }] };
  }
  if (model.includes('gpt')) {
    const message = { role: 'assistant', content: TEXT };
    return {
      choices: [{ message, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 9, total_tokens: 29 },
    };
  }
  return { outputs: [{ text: TEXT, stop_reason: 'stop' }] };
}

function invokeEvents(model: string): Json[] {
  if (model.includes('claude')) {
    const message = { ...invoke(model), content: [], stop_reason: null };
    return [
      { type: 'message_start', message },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ...REPLY.map((text) => ({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      })),
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
      { type: 'message_stop', ...METRICS },
    ];
  }
  if (model.includes('nova')) {
    return converseEvents(false).map(([name, event]) => ({ [name]: event }));
  }
  return REPLY.map((generation, index) => ({
    generation,
    stop_reason: index === 1 ? 'stop' : null,
    ...(index === 1 ? METRICS : {}),
  }));
}

function sendAll(stream: ServerHttp2Stream, frames: readonly Buffer[], isEnded: boolean): void {
  stream.respond({ ':status': 200, 'content-type': 'application/vnd.amazon.eventstream' });
  for (const one of frames) stream.write(one);
  if (isEnded) stream.end();
}

export async function startBedrock(): Promise<Listening> {
  const server = elsewhere(createServer());
  const sessions = new Set<{ destroy(): void }>();
  server.on('session', (session) => sessions.add(session));
  server.on('stream', (stream, headers) => {
    let sent = '';
    stream.on('error', () => undefined);
    stream.on('data', (chunk: Buffer) => (sent += chunk.toString()));
    stream.on('end', () => {
      const [, , id = '', operation = ''] = String(headers[':path']).split('/');
      const model = decodeURIComponent(id);
      const isTool = sent.includes('weather') && !sent.includes('toolResult');
      const isSlow = sent.includes('wait');
      const frames =
        operation === 'converse-stream'
          ? converseEvents(isTool).map(([name, body]) => frame(name, body))
          : invokeEvents(model).map((body) =>
              frame('chunk', { bytes: Buffer.from(JSON.stringify(body)).toString('base64') }),
            );
      if (sent.includes('break')) {
        stream.respond({
          ':status': 400,
          'content-type': 'application/json',
          'x-amzn-errortype': 'ValidationException',
        });
        stream.end(JSON.stringify({ message: 'secret prompt refused' }));
      } else if (operation.endsWith('-stream')) {
        sendAll(stream, isSlow ? frames.slice(0, 3) : frames, !isSlow);
      } else {
        stream.respond({
          ':status': 200,
          'content-type': 'application/json',
          'x-amzn-requestid': 'request-1',
        });
        stream.end(JSON.stringify(operation === 'converse' ? converse(isTool) : invoke(model)));
      }
    });
  });
  const listening = await listen(server);
  return {
    ...listening,
    close() {
      for (const session of sessions) session.destroy();
      listening.close();
    },
  };
}
