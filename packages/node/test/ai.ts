import * as Probara from '../src/index.js';
import type { FakeIngest } from './ingest.js';
import type { Fixture } from './fixture.js';
import { startModels, type ModelServer } from './servers/models.js';
import { attribute, segmentsSent, type SentSpan } from './spans.js';

export const inRequest = <T>(run: () => T): T =>
  Probara.startSpan({ name: 'request', op: 'test' }, run);

export async function models(
  sdk: Fixture,
  options?: Parameters<typeof startModels>[0],
): Promise<ModelServer> {
  const server = await startModels(options);
  sdk.after(() => {
    server.close();
  });
  return server;
}

export async function aiSpans(ingest: FakeIngest, segments = 1): Promise<SentSpan[]> {
  const spans = await segmentsSent(ingest, segments);
  return spans.filter((span) => String(attribute(span, 'sentry.op')).startsWith('gen_ai.'));
}

export function genAi(span: SentSpan | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(span?.attributes ?? {})
      .filter(([key]) => key.startsWith('gen_ai.') || key === 'error.type')
      .map(([key, value]) => [key.replace('gen_ai.', ''), value?.value]),
  );
}

export function parsed(span: SentSpan | undefined, key: string): unknown {
  return JSON.parse(String(attribute(span, key)));
}

export const RECORD = { dataCollection: { genAI: { inputs: true, outputs: true } } };
export const TOOL_CALL = {
  type: 'tool_call',
  name: 'weather',
  arguments: '{"city":"Lisbon"}',
};
