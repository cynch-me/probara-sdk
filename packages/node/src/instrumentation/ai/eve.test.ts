/** The conversation of a session of eve; its hooks run with the shape its documentation gives. */
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../../test/fixture.js';
import { attribute, segmentsSent } from '../../../test/spans.js';
import * as Probara from '../../index.js';

const sdk = sdkFixture();

const ask = (name: string) => {
  Probara.startSpan({ name, op: 'gen_ai.chat', forceTransaction: true }, () => undefined);
};

describe('eve', () => {
  it('groups the turns of a session, one resumed in another request too', async () => {
    sdk.init();
    const { events } = Probara.eveConversationHook();
    Probara.withIsolationScope(() => {
      events['turn.started']({}, { session: { id: 'session-1' } });
      ask('first');
    });
    Probara.withIsolationScope(() => {
      events['step.started']({}, { session: { id: 'session-1' } });
      ask('resumed');
    });
    Probara.withIsolationScope(() => {
      ask('other');
    });
    const spans = await segmentsSent(sdk.ingest, 3);
    expect(spans.map((span) => [span.name, attribute(span, 'gen_ai.conversation.id')])).toEqual([
      ['first', 'session-1'],
      ['resumed', 'session-1'],
      ['other', undefined],
    ]);
  });

  it('starts the SDK and follows the session from the instrumentation file', async () => {
    const provider = Probara.eveInstrumentation({
      dsn: sdk.ingest.dsn,
      tracesSampleRate: 1,
      getConversationId: ({ session }) => `eve:${session.id}`,
    });
    provider.setup();
    expect(provider.tracePolicy()).toEqual({ emit: true, recordInputs: true, recordOutputs: true });
    for (const start of [
      () => {
        provider.events['turn.started']({ sessionId: 'a' });
      },
      () => {
        provider.events['step.attempt.started']({ scope: { sessionId: 'b' } });
      },
      () => {
        provider.events['model.started']({ scope: { sessionId: 'c' } });
      },
    ]) {
      Probara.withIsolationScope(() => {
        start();
        ask('chat');
      });
    }
    const spans = await segmentsSent(sdk.ingest, 3);
    expect(spans.map((span) => attribute(span, 'gen_ai.conversation.id'))).toEqual([
      'eve:a',
      'eve:b',
      'eve:c',
    ]);
  });
});
