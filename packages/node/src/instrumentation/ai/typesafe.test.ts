import '../../register.js';
import { TypeSafeClient, noul } from '@typesafe-ai/sdk';
import { describe, expect, it } from 'vitest';
import { RECORD, aiSpans, genAi, inRequest, models, parsed } from '../../../test/ai.js';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();
const ask = (state: string) => ({ state, questions: { urgent: noul('Is it urgent?') } });

async function connect() {
  const { origin } = await models(sdk);
  return new TypeSafeClient({ baseURL: origin, apiKey: 'test' });
}

describe('TypeSafe', () => {
  it('records the model, the tokens and the content of a decision', async () => {
    sdk.init(RECORD);
    const client = await connect();
    await inRequest(async () => {
      const { answers } = await client.systemOne(ask('it is down'));
      expect(answers.urgent.noul).toBe(0.9);
    });
    const [span, ...others] = await aiSpans(sdk.ingest);
    expect(others).toEqual([]);
    expect(span?.name).toBe(`decide ${client.defaultModel}`);
    expect(attribute(span, 'sentry.op')).toBe('gen_ai.decide');
    expect(attribute(span, 'sentry.origin')).toBe('auto.ai.typesafe');
    expect(genAi(span)).toMatchObject({
      'provider.name': 'typesafe',
      'request.model': client.defaultModel,
      'response.model': `${client.defaultModel}-001`,
      'usage.input_tokens': 12,
      'usage.output_tokens': 3,
      'usage.total_tokens': 15,
    });
    expect(parsed(span, 'gen_ai.input.messages')).toMatchObject([
      { parts: [{ content: 'it is down' }, { type: 'questions', questions: { urgent: {} } }] },
    ]);
    expect(parsed(span, 'gen_ai.output.messages')).toMatchObject([
      { parts: [{ type: 'answers', answers: { urgent: { noul: 0.9 } } }] },
    ]);
  });

  it('leaves the body of the response to the app, and marks a failure', async () => {
    sdk.init();
    const client = await connect();
    await inRequest(async () => {
      const response = await client.systemOne({ ...ask('secret'), model: 'jev' }).asResponse();
      expect(await response.json()).toMatchObject({ model: 'jev-001' });
      const { data } = await client.systemOne(ask('secret')).withResponse();
      expect(data.answers.urgent.noul).toBe(0.9);
      await expect(client.systemOne(ask('break'))).rejects.toThrow();
    });
    const [raw, parsedToo, failed] = await aiSpans(sdk.ingest);
    expect(raw?.status).toBe('ok');
    expect(genAi(raw)).toMatchObject({ 'request.model': 'jev' });
    expect(genAi(parsedToo)).toMatchObject({ 'usage.input_tokens': 12 });
    expect(failed?.status).toBe('error');
    expect(genAi(failed)).toHaveProperty(['error.type']);
    expect(JSON.stringify(await aiSpans(sdk.ingest))).not.toMatch(/secret|urgent/);
  });

  it('instruments the client of a bundled app, once', async () => {
    sdk.init({ defaultIntegrations: false });
    const client = await connect();
    expect(Probara.instrumentTypeSafeClient(client)).toBe(client);
    Probara.instrumentTypeSafeClient(client);
    await inRequest(() => client.systemOne(ask('it is down')));
    expect(await aiSpans(sdk.ingest)).toHaveLength(1);
  });
});
