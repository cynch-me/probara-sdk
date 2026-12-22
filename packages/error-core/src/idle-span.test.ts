import { describe, expect, it } from 'vitest';
import {
  getActiveSpan,
  getTraceData,
  startIdleSpan,
  startInactiveSpan,
  startSpan,
  type IdleSpan,
} from './index.js';
import { START, startClient, type Json, type TestIngest } from '../test/ingest.js';

const on = { tracesSampleRate: 1 };
const valueOf = (span: Json | undefined, key: string): unknown =>
  (span?.['attributes'] as Record<string, Json> | undefined)?.[key]?.['value'];

async function rootOf({ client, entries }: TestIngest): Promise<Json | undefined> {
  await client.flush();
  return entries('span').find((span) => span['is_segment'] === true);
}

const lastsMs = (span: Json | undefined): number =>
  Math.round((span?.['end_timestamp'] as number) * 1000) - START;

const reason = (span: Json | undefined): unknown => valueOf(span, 'sentry.idle_span_finish_reason');

describe('an idle span', () => {
  it('is the parent of what starts while it runs, and ends with its last child once idle', async () => {
    const ingest = startClient(on);
    startIdleSpan({ name: '/cart', op: 'pageload' });
    const { advance, client } = ingest;
    const request = startInactiveSpan({ name: 'fetch' });
    advance(3000);
    expect(getActiveSpan()).toBeDefined();
    request.end();
    advance(999);
    startSpan({ name: 'render' }, () => {
      advance(50);
    });
    advance(1000);
    expect(getActiveSpan()).toBeUndefined();
    const root = await rootOf(ingest);
    expect(ingest.entries('span').map((span) => [span['name'], span['parent_span_id']])).toEqual([
      ['fetch', root?.['span_id']],
      ['render', root?.['span_id']],
      ['/cart', undefined],
    ]);
    expect([lastsMs(root), reason(root), root?.['status']]).toEqual([4049, 'idleTimeout', 'ok']);
    expect(client.scope.getActiveSpan()).toBeUndefined();
  });

  it('ends at its start when nothing happened', async () => {
    const ingest = startClient(on);
    startIdleSpan({ name: '/empty' }, { idleTimeout: 200 });
    ingest.advance(200);
    expect(lastsMs(await rootOf(ingest))).toBe(0);
  });

  it('gives up on a child that never ends, marking it cancelled', async () => {
    const ingest = startClient(on);
    startIdleSpan({ name: '/slow' });
    startInactiveSpan({ name: 'stuck' });
    ingest.advance(15_000);
    const root = await rootOf(ingest);
    expect([lastsMs(root), reason(root)]).toEqual([15_000, 'heartbeatFailed']);
    expect(valueOf(ingest.entries('span')[0], 'sentry.status.message')).toBe('cancelled');
  });

  it('never lasts more than 30 s, whatever starts inside', async () => {
    const ingest = startClient(on);
    startIdleSpan({ name: '/busy' });
    for (let second = 0; second < 40; second += 1) {
      startSpan({ name: 'tick' }, () => {
        ingest.advance(900);
      });
    }
    const root = await rootOf(ingest);
    expect([lastsMs(root), reason(root), root?.['status']]).toEqual([
      30_000,
      'finalTimeout',
      'error',
    ]);
    expect(valueOf(root, 'sentry.status.message')).toBe('deadline_exceeded');
  });

  it('says who ended it, and ends once', async () => {
    const finish = async (end: (idle: IdleSpan) => void): Promise<unknown> => {
      const ingest = startClient(on);
      const idle = startIdleSpan({ name: '/x' });
      ingest.advance(10);
      end(idle);
      end(idle);
      ingest.advance(60_000);
      const root = await rootOf(ingest);
      expect(ingest.entries('span')).toHaveLength(1);
      return reason(root);
    };
    expect(
      await finish((idle) => {
        idle.finish('documentHidden');
      }),
    ).toBe('documentHidden');
    expect(
      await finish((idle) => {
        idle.span.end();
      }),
    ).toBe('externalFinish');
  });

  it('leaves out a child longer than it could last, and counts it', async () => {
    const ingest = startClient(on);
    const idle = startIdleSpan({ name: '/x' });
    startInactiveSpan({ name: 'too long', startTime: START - 40_000 });
    startInactiveSpan({ name: 'sent already', startTime: START - 40_000 }).end();
    startInactiveSpan({ name: 'fine' }).end();
    ingest.advance(20);
    idle.finish('cancelled');
    const root = await rootOf(ingest);
    expect(ingest.entries('span').map((span) => span['name'])).toEqual(['fine', '/x']);
    expect(valueOf(root, 'sentry.idle_span_discarded_spans')).toBe(2);
  });

  it('hands itself over just before it ends, to add what is only known then', async () => {
    const ingest = startClient(on);
    startIdleSpan(
      { name: '/x' },
      {
        beforeFinish(span) {
          span.setAttribute('late', true);
          startInactiveSpan({ name: 'timing', parentSpan: span, startTime: START + 100 }).end(
            START + 300,
          );
          throw new Error('callback');
        },
      },
    );
    ingest.advance(1000);
    const root = await rootOf(ingest);
    expect([lastsMs(root), valueOf(root, 'late')]).toEqual([300, true]);
    expect(ingest.entries('span')[0]).toMatchObject({
      name: 'timing',
      parent_span_id: root?.['span_id'],
    });
  });

  it('waits for the caller with autoFinish off, but never past its final timeout', async () => {
    const ingest = startClient(on);
    const idle = startIdleSpan({ name: '/x' }, { autoFinish: false });
    ingest.advance(5000);
    expect(idle.span.isRecording()).toBe(true);
    idle.enableAutoFinish();
    ingest.advance(1000);
    expect(reason(await rootOf(ingest))).toBe('idleTimeout');
  });

  it('keeps its decision for the rest of the trace, sampled or not', async () => {
    const rates = { '/kept': 1, '/dropped': 0 } as Record<string, number>;
    const tracesSampler = ({ name }: { name: string }) => rates[name] ?? 0.9;
    for (const name of ['/kept', '/dropped']) {
      const ingest = startClient({ tracesSampler });
      startIdleSpan({ name });
      ingest.advance(1000);
      expect(getTraceData()['sentry-trace']?.slice(-2)).toBe(name === '/kept' ? '-1' : '-0');
      startSpan({ name: 'later' }, () => undefined);
      await ingest.client.flush();
      expect(ingest.entries('span').map((span) => span['name'])).toEqual(
        name === '/kept' ? ['/kept', 'later'] : [],
      );
    }
  });
});
