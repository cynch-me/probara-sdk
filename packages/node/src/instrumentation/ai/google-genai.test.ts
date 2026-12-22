import '../../register.js';
import { GoogleGenAI } from '@google/genai';
import { describe, expect, it } from 'vitest';
import { RECORD, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const model = 'gemini-test';

async function connect() {
  const { origin } = await models(sdk);
  return new GoogleGenAI({ apiKey: 'test', httpOptions: { baseUrl: origin } });
}

describe('Google GenAI', () => {
  it('records content, streams, chats and embeddings', async () => {
    sdk.init(RECORD);
    const client = await connect();
    await inRequest(async () => {
      const answer = await client.models.generateContent({
        model,
        contents: 'hello',
        config: { systemInstruction: 'be kind', temperature: 0.2, maxOutputTokens: 40 },
      });
      expect(answer.text).toBe('It is sunny.');
      const stream = await client.models.generateContentStream({ model, contents: 'weather?' });
      for await (const chunk of stream) expect(chunk.responseId).toBe('gemini-1');
      const chat = client.chats.create({ model });
      expect((await chat.sendMessage({ message: 'hello' })).text).toBe('It is sunny.');
      await client.models.embedContent({ model: 'embed-test', contents: 'a' });
    });
    const spans = await aiSpans(sdk.ingest);
    expect(spans.map((span) => span.name)).toEqual([
      'generate_content gemini-test',
      'generate_content gemini-test',
      'generate_content gemini-test',
      'embeddings embed-test',
    ]);
    const [asked, streamed] = spans;
    expect(attribute(asked, 'sentry.op')).toBe('gen_ai.generate_content');
    expect(attribute(asked, 'sentry.origin')).toBe('auto.ai.google_genai');
    expect(genAi(asked)).toMatchObject({
      'provider.name': 'google_genai',
      'request.temperature': 0.2,
      'request.max_tokens': 40,
      'response.id': 'gemini-1',
      'response.model': 'gemini-test-001',
      'response.finish_reasons': '["STOP"]',
      'usage.input_tokens': 20,
      'usage.output_tokens': 9,
      'usage.total_tokens': 29,
      'usage.cache_read.input_tokens': 8,
      'usage.reasoning.output_tokens': 4,
    });
    expect(parsed(asked, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'hello' }] },
    ]);
    expect(parsed(asked, 'gen_ai.system_instructions')).toEqual([
      { type: 'text', content: 'be kind' },
    ]);
    expect(genAi(streamed)).toMatchObject({ 'response.streaming': true, 'usage.output_tokens': 9 });
    expect(parsed(streamed, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'tool_call', id: 'call_1', name: 'weather' }] },
    ]);
  });

  it('marks a failed call and a stream left early', async () => {
    sdk.init();
    const client = await connect();
    await inRequest(async () => {
      await expect(client.models.generateContent({ model, contents: 'break' })).rejects.toThrow();
      const stream = await client.models.generateContentStream({ model, contents: 'wait' });
      for await (const chunk of stream) if (chunk.responseId !== undefined) break;
    });
    const [failed, left] = await aiSpans(sdk.ingest);
    expect(attribute(failed, 'error.type')).toBe('ApiError');
    expect(attribute(left, 'sentry.status.message')).toBe('cancelled');
  });

  it('instruments the client of a bundled app, once', async () => {
    sdk.init({ defaultIntegrations: false });
    const client = await connect();
    expect(Probara.instrumentGoogleGenAiClient(client)).toBe(client);
    Probara.instrumentGoogleGenAiClient(client);
    await inRequest(() => client.models.generateContent({ model, contents: 'hello' }));
    expect(await aiSpans(sdk.ingest)).toHaveLength(1);
  });
});
