import { describe, expect, it } from 'vitest';
import {
  Scope,
  createClient,
  type ClientOptions,
  type ScopeIsolation,
  type ProbaraEvent,
  type ReplayProvider,
  type TransportResponse,
} from './index.js';

const DSN = 'https://pek_test@ingest.probara.test/';

interface Sent {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: Uint8Array }[];
}

/** Reads an envelope as the Probara ingest does: header line, then item header and payload pairs. */
function decode(body: Uint8Array): Sent {
  const text = new TextDecoder();
  const lineAt = (offset: number) => {
    const end = body.indexOf(10, offset);
    return end === -1
      ? { line: body.subarray(offset), next: body.length }
      : { line: body.subarray(offset, end), next: end + 1 };
  };
  const first = lineAt(0);
  const header = JSON.parse(text.decode(first.line)) as Record<string, unknown>;
  const items: Sent['items'] = [];
  let offset = first.next;
  while (offset < body.length) {
    const head = lineAt(offset);
    const itemHeader = JSON.parse(text.decode(head.line)) as Record<string, unknown>;
    const length = itemHeader['length'] as number;
    items.push({ header: itemHeader, payload: body.subarray(head.next, head.next + length) });
    offset = head.next + length + 1;
  }
  return { header, items };
}

const REPLAY_ID = 'abcdefabcdefabcdefabcdefabcdef12';

function replayProvider(bytes: Uint8Array | null = new Uint8Array([0x1f, 0x8b])) {
  const begun: string[] = [];
  let continuous = false;
  const replay: ReplayProvider = {
    replayId: () => REPLAY_ID,
    continuous: () => continuous,
    begin: (eventId) => {
      begun.push(eventId);
    },
    take: () => Promise.resolve(bytes),
  };
  return {
    replay,
    begun,
    setContinuous: (value: boolean) => {
      continuous = value;
    },
  };
}

const eventOf = (sent: Sent): ProbaraEvent =>
  JSON.parse(new TextDecoder().decode(sent.items[0]?.payload)) as ProbaraEvent;

function setUp(
  options: Partial<ClientOptions> = {},
  respond?: (body: Uint8Array) => TransportResponse,
) {
  const sent: Sent[] = [];
  let now = 1_700_000_000_000;
  const client = createClient({
    dsn: DSN,
    platform: 'node',
    sdk: { name: 'probara.javascript.test', version: '1.2.3' },
    send: (body) => {
      sent.push(decode(body));
      return Promise.resolve(respond?.(body) ?? { status: 200, body: { id: 'x', replay: 'skip' } });
    },
    now: () => now,
    random: () => 0.5,
    ...options,
  });
  if (client === null) throw new Error('no client');
  return {
    client,
    sent,
    events: () => sent.filter((s) => s.items[0]?.header['type'] === 'event').map(eventOf),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('the error client', () => {
  it('is null for a DSN it cannot read, so the SDK stays off', () => {
    expect(
      createClient({
        dsn: 'nope',
        platform: 'node',
        sdk: { name: 'n', version: '1' },
        send: () => Promise.resolve({ status: 200 }),
      }),
    ).toBeNull();
  });

  it('sends a captured error as an event envelope, its length in bytes in the item header', async () => {
    const { client, sent } = setUp({ release: 'shop@1.0.0', environment: 'production' });
    const error = new TypeError('cart is undefined — ünïcode');
    const id = client.captureException(error);
    await client.flush();
    expect(sent).toHaveLength(1);
    const [envelope] = sent;
    expect(envelope?.header['event_id']).toBe(id);
    expect(envelope?.items[0]?.header).toEqual({
      type: 'event',
      length: envelope?.items[0]?.payload.length,
    });
    const event = eventOf(envelope as Sent);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(event).toMatchObject({
      event_id: id,
      platform: 'node',
      level: 'error',
      release: 'shop@1.0.0',
      environment: 'production',
      sdk: { name: 'probara.javascript.test', version: '1.2.3' },
      timestamp: 1_700_000_000,
    });
    const exception = event.exception?.values.at(-1);
    expect(exception).toMatchObject({
      type: 'TypeError',
      value: 'cart is undefined — ünïcode',
      mechanism: { type: 'generic', handled: true },
    });
    expect(exception?.stacktrace?.frames.at(-1)?.filename).toContain('client.test.ts');
  });

  it('sends the causes of an error first and the error itself last', async () => {
    const { client, events } = setUp();
    client.captureException(new Error('checkout failed', { cause: new RangeError('bad total') }));
    await client.flush();
    expect(events()[0]?.exception?.values.map((value) => [value.type, value.value])).toEqual([
      ['RangeError', 'bad total'],
      ['Error', 'checkout failed'],
    ]);
  });

  it('links each cause to the error it caused by exception and parent ids', async () => {
    const { client, events } = setUp();
    const root = new TypeError('socket closed');
    const middle = new RangeError('bad total', { cause: root });
    client.captureException(new Error('checkout failed', { cause: middle }), {
      mechanism: { type: 'onerror', handled: false },
    });
    await client.flush();
    expect(events()[0]?.exception?.values.map((value) => [value.type, value.mechanism])).toEqual([
      [
        'TypeError',
        { type: 'chained', handled: true, source: 'cause', exception_id: 2, parent_id: 1 },
      ],
      [
        'RangeError',
        { type: 'chained', handled: true, source: 'cause', exception_id: 1, parent_id: 0 },
      ],
      ['Error', { type: 'onerror', handled: false, exception_id: 0 }],
    ]);
  });

  it('sends the errors of an AggregateError as an exception group, each linked to the group', async () => {
    const { client, events } = setUp();
    const group = new AggregateError(
      [
        new TypeError('first payment', { cause: new Error('card declined') }),
        new RangeError('second payment'),
      ],
      'all payments failed',
    );
    client.captureException(group);
    await client.flush();
    expect(
      events()[0]?.exception?.values.map((value) => [value.type, value.value, value.mechanism]),
    ).toEqual([
      [
        'RangeError',
        'second payment',
        { type: 'chained', handled: true, source: 'errors[1]', exception_id: 3, parent_id: 0 },
      ],
      [
        'Error',
        'card declined',
        { type: 'chained', handled: true, source: 'cause', exception_id: 2, parent_id: 1 },
      ],
      [
        'TypeError',
        'first payment',
        { type: 'chained', handled: true, source: 'errors[0]', exception_id: 1, parent_id: 0 },
      ],
      [
        'AggregateError',
        'all payments failed',
        { type: 'generic', handled: true, exception_id: 0, is_exception_group: true },
      ],
    ]);
  });

  it('keeps the error alone with its mechanism unchanged when nothing caused it', async () => {
    const { client, events } = setUp();
    client.captureException(new Error('alone'));
    await client.flush();
    expect(events()[0]?.exception?.values.map((value) => value.mechanism)).toEqual([
      { type: 'generic', handled: true },
    ]);
  });

  it("names the event's transaction from the scope unless the event names its own", async () => {
    const { client, events } = setUp();
    client.withScope((scope) => {
      scope.setTransactionName('POST /orders/:id/pay');
      client.captureMessage('from the scope');
      client.captureEvent({ message: 'own', transaction: 'GET /cart' });
    });
    client.captureMessage('outside');
    await client.flush();
    expect(events().map((event) => event.transaction)).toEqual([
      'POST /orders/:id/pay',
      'GET /cart',
      undefined,
    ]);
  });

  it('keeps the breadcrumbs an event is captured with, given as a list or as values', async () => {
    const { client, events } = setUp();
    client.addBreadcrumb({ message: 'from the scope', timestamp: 1 });
    client.captureEvent({
      message: 'as a list',
      breadcrumbs: [{ message: 'given first', timestamp: 2 }] as unknown as NonNullable<
        ProbaraEvent['breadcrumbs']
      >,
    });
    client.captureEvent({
      message: 'as values',
      breadcrumbs: { values: [{ message: 'given second', timestamp: 3 }] },
    });
    await client.flush();
    expect(
      events().map((event) => event.breadcrumbs?.values.map((crumb) => crumb.message)),
    ).toEqual([
      ['from the scope', 'given first'],
      ['from the scope', 'given second'],
    ]);
  });

  it('runs the event processors of the client, then of the scope, and drops an event one returns null for', async () => {
    const { client, events, sent } = setUp();
    client.addEventProcessor((event) => ({ ...event, tags: { ...event.tags, global: 'yes' } }));
    client.addEventProcessor((event, hint) =>
      (hint.originalException as Error | undefined)?.message === 'noise' ? null : event,
    );
    client.withScope((scope) => {
      scope.addEventProcessor((event) => ({
        ...event,
        tags: { ...event.tags, scoped: event.tags?.['global'] ?? 'no' },
      }));
      client.captureException(new Error('kept'));
    });
    client.captureException(new Error('noise'));
    client.sendClientReport();
    await client.flush();
    expect(events().map((event) => [event.exception?.values.at(-1)?.value, event.tags])).toEqual([
      ['kept', { global: 'yes', scoped: 'yes' }],
    ]);
    const report = sent.find((envelope) => envelope.items[0]?.header['type'] === 'client_report');
    expect(JSON.parse(new TextDecoder().decode(report?.items[0]?.payload))).toMatchObject({
      discarded_events: [{ reason: 'event_processor', category: 'error', quantity: 1 }],
    });
  });

  it('sets up its integrations, lists them in sdk.integrations and runs their processEvent', async () => {
    const seen: string[] = [];
    const { client, events } = setUp({
      integrations: [
        { name: 'Dedupe' },
        {
          name: 'Tenant',
          setup: (owner) => {
            owner.scope.setTag('tenant', 'ucsf');
            seen.push('setup');
          },
          processEvent: (event) => ({ ...event, extra: { ...event.extra, processed: true } }),
        },
      ],
    });
    client.addIntegration({
      name: 'Late',
      processEvent: (event) => ({ ...event, level: 'warning' }),
    });
    client.captureMessage('with integrations', 'info');
    await client.flush();
    expect(seen).toEqual(['setup']);
    expect(events()[0]).toMatchObject({
      sdk: { integrations: ['Dedupe', 'Tenant', 'Late'] },
      tags: { tenant: 'ucsf' },
      extra: { processed: true },
      level: 'warning',
    });
  });

  it('logs with debug what it sends and what came back', async () => {
    const lines: string[] = [];
    const { client } = setUp({ log: (line) => lines.push(line) });
    const id = client.captureMessage('logged');
    await client.flush();
    expect(lines).toEqual([`Sending event ${id}`, `Sent event ${id}: HTTP 200`]);
  });

  it('describes a thrown value that is not an error', async () => {
    const { client, events } = setUp();
    client.captureException({ code: 7, reason: 'x' });
    client.captureException('plain text');
    await client.flush();
    expect(events().map((event) => event.exception?.values.at(-1)?.value)).toEqual([
      'Object captured as exception with keys: code, reason',
      'plain text',
    ]);
    expect(events()[0]?.exception?.values.at(-1)?.mechanism?.synthetic).toBe(true);
  });

  it('sends a message with its level', async () => {
    const { client, events } = setUp();
    client.captureMessage('payment provider slow', 'warning');
    await client.flush();
    expect(events()[0]).toMatchObject({ message: 'payment provider slow', level: 'warning' });
  });

  it('drops an event identical to the one before it', async () => {
    const { client, events } = setUp();
    const make = (message: string) => {
      const error = new Error(message);
      error.stack = `Error: ${message}\n    at f (https://a.test/app.js:1:2)`;
      return error;
    };
    client.captureException(make('same'));
    client.captureException(make('same'));
    client.captureException(make('other'));
    client.captureException(make('same'));
    await client.flush();
    expect(events().map((event) => event.exception?.values.at(-1)?.value)).toEqual([
      'same',
      'other',
      'same',
    ]);
  });

  it('ignores ResizeObserver loops, aborts and opaque script errors by default, and the patterns given', async () => {
    const { client, events } = setUp({ ignoreErrors: [/^Flaky/, 'known noise'] });
    const abort = new Error('The user aborted a request.');
    abort.name = 'AbortError';
    client.captureMessage('ResizeObserver loop completed with undelivered notifications.');
    client.captureException(abort);
    client.captureMessage('Script error.');
    client.captureException(new Error('Flaky widget'));
    client.captureException(new Error('some known noise here'));
    client.captureException(new Error('real failure'));
    await client.flush();
    expect(events().map((event) => event.exception?.values.at(-1)?.value ?? event.message)).toEqual(
      ['real failure'],
    );
  });

  it('drops errors thrown by browser extensions, and outside allowUrls when given', async () => {
    const at = (filename: string) => {
      const error = new Error(`from ${filename}`);
      error.stack = `Error: x\n    at f (${filename}:1:2)`;
      return error;
    };
    const { client, events } = setUp({ allowUrls: ['https://shop.test'] });
    client.captureException(at('chrome-extension://abc/content.js'));
    client.captureException(at('https://cdn.other.test/lib.js'));
    client.captureException(at('https://shop.test/app.js'));
    await client.flush();
    expect(events().map((event) => event.exception?.values.at(-1)?.value)).toEqual([
      'from https://shop.test/app.js',
    ]);

    const denied = setUp({ denyUrls: [/cdn\.other/] });
    denied.client.captureException(at('https://cdn.other.test/lib.js'));
    denied.client.captureException(at('moz-extension://abc/content.js'));
    denied.client.captureException(at('https://shop.test/app.js'));
    await denied.client.flush();
    expect(denied.events()).toHaveLength(1);
  });

  it('samples events with sampleRate', async () => {
    const { client, events } = setUp({ sampleRate: 0.4 });
    client.captureException(new Error('sampled out'));
    await client.flush();
    expect(events()).toEqual([]);
    const kept = setUp({ sampleRate: 0.6 });
    kept.client.captureException(new Error('sampled in'));
    await kept.client.flush();
    expect(kept.events()).toHaveLength(1);
  });

  it('lets beforeSend change or drop an event, and drops it when beforeSend throws', async () => {
    const { client, events } = setUp({
      beforeSend: (event) => {
        const value = event.exception?.values.at(-1)?.value;
        if (value === 'drop') return null;
        if (value === 'throw') throw new Error('bug in beforeSend');
        return { ...event, tags: { ...event.tags, checked: 'yes' } };
      },
    });
    client.captureException(new Error('drop'));
    client.captureException(new Error('throw'));
    client.captureException(new Error('keep'));
    await client.flush();
    expect(
      events().map((event) => [event.exception?.values.at(-1)?.value, event.tags?.['checked']]),
    ).toEqual([['keep', 'yes']]);
  });

  it('keeps the newest maxBreadcrumbs breadcrumbs, after beforeBreadcrumb', async () => {
    const { client, events } = setUp({
      maxBreadcrumbs: 2,
      beforeBreadcrumb: (crumb) =>
        crumb.message === 'secret' ? null : { ...crumb, category: crumb.category ?? 'custom' },
    });
    for (const message of ['one', 'secret', 'two', 'three']) client.addBreadcrumb({ message });
    client.captureMessage('with crumbs');
    await client.flush();
    expect(
      events()[0]?.breadcrumbs?.values.map((crumb) => [crumb.message, crumb.category]),
    ).toEqual([
      ['two', 'custom'],
      ['three', 'custom'],
    ]);
  });

  it('sends at most 10 events a minute', async () => {
    const { client, events, advance } = setUp();
    for (let index = 0; index < 12; index += 1) client.captureMessage(`burst ${String(index)}`);
    await client.flush();
    expect(events()).toHaveLength(10);
    advance(60_001);
    client.captureMessage('after the minute');
    await client.flush();
    expect(events()).toHaveLength(11);
  });

  it('pauses silently for Retry-After after a 429', async () => {
    let limited = true;
    const { client, sent, advance } = setUp({}, () =>
      limited
        ? { status: 429, retryAfter: '30' }
        : { status: 200, body: { id: 'x', replay: 'skip' } },
    );
    client.captureMessage('limited');
    await client.flush();
    limited = false;
    client.captureMessage('while paused');
    await client.flush();
    expect(sent).toHaveLength(1);
    advance(30_001);
    client.captureMessage('after the pause');
    await client.flush();
    expect(sent).toHaveLength(2);
  });

  it('tags every event with the replay id while the replay records, never overwriting one', async () => {
    const { client, events } = setUp({
      replay: replayProvider().replay,
    });
    client.captureMessage('first');
    client.captureMessage('second');
    client.withScope((scope) => {
      scope.setContext('replay', { replay_id: 'f'.repeat(32) });
      client.captureMessage('own id');
    });
    await client.flush();
    expect(events().map((event) => event.contexts?.['replay'])).toEqual([
      { replay_id: REPLAY_ID },
      { replay_id: REPLAY_ID },
      { replay_id: 'f'.repeat(32) },
    ]);
    const off = setUp({ replay: { ...replayProvider().replay, replayId: () => undefined } });
    off.client.captureMessage('not recording');
    await off.client.flush();
    expect(off.events()[0]?.contexts?.['replay']).toBeUndefined();
  });

  it('begins the continuous replay for every event the server asks a replay for, unless it runs', async () => {
    const provider = replayProvider();
    const answers = ['requested', 'linked', 'skip', 'requested', 'requested'];
    const { client, sent } = setUp({ replay: provider.replay }, (body) => ({
      status: 200,
      body: { id: decode(body).header['event_id'], replay: answers.shift() },
    }));
    const ids = ['first', 'linked', 'skipped', 'again'].map((message) => {
      const id = client.captureMessage(message);
      return id;
    });
    await client.flush();
    expect(provider.begun).toEqual([ids[0], ids[3]]);
    provider.setContinuous(true);
    client.captureMessage('while continuous');
    await client.flush();
    expect(provider.begun).toEqual([ids[0], ids[3]]);
    expect(sent.every((envelope) => envelope.items[0]?.header['type'] === 'event')).toBe(true);
  });

  it('applies the scope: only an opaque user, tags, contexts, extra, level and fingerprint', async () => {
    const { client, events } = setUp({ initialScope: { tags: { tenant: 'ucsf' } } });
    client.scope.setUser({
      id: 'u-1',
      username: 'alias',
      segment: 'pro',
      email: 'a@b.test',
      ip_address: '1.2.3.4',
    });
    client.scope.setTags({ area: 'cart' });
    client.scope.setContext('cart', { items: 2 });
    client.scope.setExtra('attempt', 3);
    client.scope.setFingerprint(['{{ default }}', 'cart']);
    client.withScope((scope) => {
      scope.setTag('inner', 'yes');
      scope.setLevel('fatal');
      client.captureMessage('inside');
    });
    client.captureMessage('outside');
    await client.flush();
    const [inside, outside] = events();
    expect(inside).toMatchObject({
      level: 'fatal',
      user: { id: 'u-1', username: 'alias', segment: 'pro' },
      tags: { tenant: 'ucsf', area: 'cart', inner: 'yes' },
      contexts: { cart: { items: 2 } },
      extra: { attempt: 3 },
      fingerprint: ['{{ default }}', 'cart'],
    });
    expect(inside?.user).toEqual({ id: 'u-1', username: 'alias', segment: 'pro' });
    expect(outside?.tags).toEqual({ tenant: 'ucsf', area: 'cart' });
    expect(outside?.level).toBe('info');
  });

  it('scrubs messages, exception values and breadcrumb messages with the scrub hook', async () => {
    const { client, events } = setUp({ scrub: (text) => text.replaceAll('hunter2', '[x]') });
    client.addBreadcrumb({ message: 'login hunter2' });
    client.captureException(new Error('password hunter2 rejected'));
    await client.flush();
    const event = events()[0];
    expect(event?.exception?.values.at(-1)?.value).toBe('password [x] rejected');
    expect(event?.breadcrumbs?.values[0]?.message).toBe('login [x]');
  });

  it('captures with the scope the isolation hands out, so each request keeps its own', async () => {
    let active: Scope | undefined;
    const isolation: ScopeIsolation = {
      get: () => active,
      run: (scope, callback) => {
        const outer = active;
        active = scope;
        try {
          return callback();
        } finally {
          active = outer;
        }
      },
    };
    const { client, events } = setUp({ isolation });
    client.scope.setTag('global', 'yes');
    isolation.run(new Scope({ tags: { request: 'a' } }), () => {
      client.addBreadcrumb({ message: 'in request a' });
      client.scope.setUser({ id: 'u-a' });
      client.withScope((scope) => {
        expect(isolation.get()).toBe(scope);
        scope.setTag('step', 'pay');
        client.captureMessage('from a');
      });
    });
    client.captureMessage('outside');
    await client.flush();
    const [inside, outside] = events();
    expect(inside?.tags).toEqual({ request: 'a', step: 'pay' });
    expect(inside?.user).toEqual({ id: 'u-a' });
    expect(inside?.breadcrumbs?.values.map((crumb) => crumb.message)).toEqual(['in request a']);
    expect(outside?.tags).toEqual({ global: 'yes' });
    expect(outside?.user).toBeUndefined();
    expect(outside?.breadcrumbs).toBeUndefined();
  });

  it('sends up to maxEventsPerMinute events a minute when given', async () => {
    const { client, events } = setUp({ maxEventsPerMinute: 25 });
    for (let index = 0; index < 30; index += 1) client.captureMessage(`message ${String(index)}`);
    await client.flush();
    expect(events()).toHaveLength(25);
  });

  it('adds the request of the scope to its events, unless the event has its own', async () => {
    const { client, events } = setUp();
    client.scope.setRequest({ method: 'POST', url: 'https://shop.test/cart' });
    client.captureMessage('scoped');
    client.captureEvent({ message: 'own', request: { method: 'GET', url: 'https://shop.test/' } });
    await client.flush();
    expect(events().map((event) => event.request)).toEqual([
      { method: 'POST', url: 'https://shop.test/cart' },
      { method: 'GET', url: 'https://shop.test/' },
    ]);
  });
});

describe('attachments', () => {
  const attachmentsOf = (sent: Sent) =>
    sent.items
      .filter((item) => item.header['type'] === 'attachment')
      .map((item) => ({ header: item.header, text: new TextDecoder().decode(item.payload) }));

  it('sends the attachments of the scope after the event, with every later event of that scope', async () => {
    const { client, sent } = setUp();
    client.scope.addAttachment({
      filename: 'cart.json',
      data: '{"items":2}',
      contentType: 'application/json',
    });
    client.scope.addAttachment({ filename: 'shot.png', data: new Uint8Array([137, 80, 78, 71]) });
    client.captureException(new Error('first'));
    client.captureMessage('second');
    await client.flush();
    expect(sent).toHaveLength(2);
    for (const envelope of sent) {
      expect(envelope.items[0]?.header['type']).toBe('event');
      expect(attachmentsOf(envelope)).toEqual([
        {
          header: {
            type: 'attachment',
            filename: 'cart.json',
            content_type: 'application/json',
            attachment_type: 'event.attachment',
            length: 11,
          },
          text: '{"items":2}',
        },
        {
          header: {
            type: 'attachment',
            filename: 'shot.png',
            attachment_type: 'event.attachment',
            length: 4,
          },
          text: new TextDecoder().decode(new Uint8Array([137, 80, 78, 71])),
        },
      ]);
    }
  });

  it('sends the attachments given to captureException with that event only', async () => {
    const { client, sent } = setUp();
    client.captureException(new Error('with log'), {
      attachments: [{ filename: 'debug.log', data: 'line one', contentType: 'text/plain' }],
    });
    client.captureException(new Error('without log'));
    await client.flush();
    expect(attachmentsOf(sent[0] as Sent).map((a) => [a.header['filename'], a.text])).toEqual([
      ['debug.log', 'line one'],
    ]);
    expect(attachmentsOf(sent[1] as Sent)).toEqual([]);
  });

  it('keeps an attachment added in withScope to the events of that scope, and clearAttachments drops them', async () => {
    const { client, sent } = setUp();
    client.withScope((scope) => {
      scope.addAttachment({ filename: 'inner.txt', data: 'inner' });
      client.captureMessage('inside');
    });
    client.captureMessage('outside');
    client.scope.addAttachment({ filename: 'outer.txt', data: 'outer' });
    client.scope.clearAttachments();
    client.captureMessage('cleared');
    await client.flush();
    expect(
      sent.map((envelope) => attachmentsOf(envelope).map((a) => a.header['filename'])),
    ).toEqual([['inner.txt'], [], []]);
  });

  it('leaves out an attachment over 2 MB and those past 5 MB in all, and still sends the event', async () => {
    const { client, sent } = setUp();
    const mb = 1024 * 1024;
    client.captureException(new Error('big'), {
      attachments: [
        { filename: 'huge.bin', data: new Uint8Array(2 * mb + 1) },
        { filename: 'a.bin', data: new Uint8Array(2 * mb) },
        { filename: 'b.bin', data: new Uint8Array(2 * mb) },
        { filename: 'c.bin', data: new Uint8Array(2 * mb) },
        { filename: 'd.txt', data: 'small' },
      ],
    });
    await client.flush();
    expect(sent[0]?.items[0]?.header['type']).toBe('event');
    expect(attachmentsOf(sent[0] as Sent).map((a) => a.header['filename'])).toEqual([
      'a.bin',
      'b.bin',
      'd.txt',
    ]);
  });
});

describe('replays linked to a server event', () => {
  const SERVER_EVENT = '0123456789abcdef0123456789abcdef';

  function linked(answers: string[], options: { limits?: string } = {}) {
    const delays: number[] = [];
    const timers: (() => void)[] = [];
    const provider = replayProvider();
    const setup = setUp(
      {
        schedule: (callback, ms) => {
          delays.push(ms);
          timers.push(callback);
          return () => undefined;
        },
        replay: provider.replay,
      },
      (body) => {
        const type = decode(body).items[0]?.header['type'];
        if (type !== 'replay_offer') return { status: 200, rateLimits: options.limits ?? null };
        return {
          status: 200,
          body: { id: decode(body).header['event_id'], replay: answers.shift() ?? 'skip' },
        };
      },
    );
    const tick = async () => {
      for (let round = 0; round < 20; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        timers.shift()?.();
      }
      await setup.client.flush();
    };
    const offers = () =>
      setup.sent.filter((envelope) => envelope.items[0]?.header['type'] === 'replay_offer');
    return { ...setup, ...provider, delays, tick, offers };
  }

  it('offers the replay for the server event and begins the continuous replay when requested', async () => {
    const { client, tick, offers, begun, sent } = linked(['requested']);
    client.offerReplay(SERVER_EVENT, REPLAY_ID);
    await tick();
    const [offer] = offers();
    expect(offer?.header).toMatchObject({
      event_id: SERVER_EVENT,
      replay_id: REPLAY_ID,
      sdk: { name: 'probara.javascript.test', version: '1.2.3' },
    });
    expect(typeof offer?.header['sent_at']).toBe('string');
    expect(offer?.items).toHaveLength(1);
    expect(offer?.items[0]?.header['type']).toBe('replay_offer');
    expect(new TextDecoder().decode(offer?.items[0]?.payload)).toBe('{}');
    expect(begun).toEqual([SERVER_EVENT]);
    expect(sent).toHaveLength(1);
  });

  it('asks again after 1, 2, 4 and 8 seconds while the server event is pending, then stops', async () => {
    const { client, tick, offers, delays, begun } = linked([
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
      'requested',
    ]);
    client.offerReplay(SERVER_EVENT, REPLAY_ID);
    await tick();
    expect(offers()).toHaveLength(5);
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
    expect(begun).toEqual([]);
  });

  it('begins once a pending server event is requested', async () => {
    const { client, tick, offers, begun } = linked(['pending', 'requested']);
    client.offerReplay(SERVER_EVENT, REPLAY_ID);
    await tick();
    expect(offers()).toHaveLength(2);
    expect(begun).toEqual([SERVER_EVENT]);
  });

  it('begins nothing when the server answers linked or skip', async () => {
    const { client, tick, offers, begun } = linked(['linked', 'skip']);
    client.offerReplay(SERVER_EVENT, REPLAY_ID);
    await tick();
    client.offerReplay('e'.repeat(32), REPLAY_ID);
    await tick();
    expect(offers()).toHaveLength(2);
    expect(begun).toEqual([]);
  });

  it('offers each server event once at a time, every time, and none while the replay is continuous', async () => {
    const { client, tick, offers, setContinuous } = linked(['pending', 'skip', 'skip', 'skip']);
    client.offerReplay(SERVER_EVENT, REPLAY_ID);
    client.offerReplay(SERVER_EVENT, REPLAY_ID);
    client.offerReplay('f'.repeat(32), REPLAY_ID);
    await tick();
    expect(offers().map((offer) => offer.header['event_id'])).toEqual([
      SERVER_EVENT,
      'f'.repeat(32),
      SERVER_EVENT,
    ]);
    client.offerReplay('e'.repeat(32), REPLAY_ID);
    await tick();
    expect(offers()).toHaveLength(4);
    setContinuous(true);
    client.offerReplay('d'.repeat(32), REPLAY_ID);
    await tick();
    expect(offers()).toHaveLength(4);
  });

  it('sends no offer while replays are rate limited', async () => {
    const { client, tick, offers } = linked(['requested'], { limits: '60:replay' });
    client.captureMessage('limits replays');
    await tick();
    client.offerReplay(SERVER_EVENT, REPLAY_ID);
    await tick();
    expect(offers()).toEqual([]);
  });

  it('names each event handed to the transport, with the isolation scope it was captured in', async () => {
    const seen: [string, Scope][] = [];
    const { client } = setUp({
      onSent: (eventId, scope) => {
        seen.push([eventId, scope]);
      },
      beforeSend: (event) => (event.message === 'dropped' ? null : event),
    });
    let request: Scope | undefined;
    let id = '';
    client.withIsolationScope((scope) => {
      request = scope;
      client.withScope(() => {
        id = client.captureMessage('sent');
      });
      client.captureMessage('dropped');
    });
    await client.flush();
    expect(seen).toEqual([[id, request]]);
  });

  it('names no event that sampling or the rate limit dropped', () => {
    const seen: string[] = [];
    const sampled = setUp({ sampleRate: 0, onSent: (id) => seen.push(id) });
    sampled.client.captureMessage('sampled out');
    const limited = setUp({ maxEventsPerMinute: 1, onSent: (id) => seen.push(id) });
    const first = limited.client.captureMessage('first');
    limited.client.captureMessage('over the limit');
    expect(seen).toEqual([first]);
  });
});

describe('replay segments', () => {
  const segment = {
    replayId: REPLAY_ID,
    segmentId: 0,
    eventId: '0123456789abcdef0123456789abcdef',
    start: 1_700_000_000_000,
    end: 1_700_000_004_000,
    payload: new Uint8Array([0x1f, 0x8b, 0x08]),
  };

  it('sends a segment as one replay item under the replay id, the event id on segment 0 only', async () => {
    const { client, sent } = setUp({}, () => ({
      status: 200,
      body: { id: REPLAY_ID, replay: 'continue' },
    }));
    expect(await client.sendReplaySegment(segment)).toBe('continue');
    const later = {
      replayId: REPLAY_ID,
      segmentId: 1,
      start: segment.start,
      end: segment.end,
      payload: segment.payload,
    };
    expect(await client.sendReplaySegment(later)).toBe('continue');
    expect(sent.map((envelope) => envelope.header)).toEqual([
      {
        replay_id: REPLAY_ID,
        event_id: segment.eventId,
        sent_at: new Date(1_700_000_000_000).toISOString(),
        sdk: { name: 'probara.javascript.test', version: '1.2.3' },
      },
      {
        replay_id: REPLAY_ID,
        sent_at: new Date(1_700_000_000_000).toISOString(),
        sdk: { name: 'probara.javascript.test', version: '1.2.3' },
      },
    ]);
    expect(sent.map((envelope) => envelope.items.map((item) => item.header))).toEqual([
      [
        {
          type: 'replay',
          content_type: 'application/gzip',
          segment_id: 0,
          timestamp_start: segment.start,
          timestamp_end: segment.end,
          length: 3,
        },
      ],
      [
        {
          type: 'replay',
          content_type: 'application/gzip',
          segment_id: 1,
          timestamp_start: segment.start,
          timestamp_end: segment.end,
          length: 3,
        },
      ],
    ]);
    expect([...(sent[0]?.items[0]?.payload ?? [])]).toEqual([0x1f, 0x8b, 0x08]);
  });

  it('answers stop when the server stops the replay, and failed when it could not be sent', async () => {
    const answers: TransportResponse[] = [
      { status: 200, body: { id: REPLAY_ID, replay: 'stop' } },
      { status: 413 },
      { status: 503 },
    ];
    const { client } = setUp({}, () => answers.shift() ?? { status: 200 });
    expect(await client.sendReplaySegment(segment)).toBe('stop');
    expect(await client.sendReplaySegment(segment)).toBe('failed');
    expect(await client.sendReplaySegment(segment)).toBe('failed');
  });

  it('keeps a failed segment for a retry only when asked to, and sends none while replays are limited', async () => {
    const stored: unknown[] = [];
    const store = {
      push: (entry: unknown) => (stored.push(entry), Promise.resolve(true)),
      unshift: () => Promise.resolve(),
      shift: () => Promise.resolve(undefined),
    };
    const reports: string[] = [];
    const { client, sent } = setUp(
      { store, schedule: () => () => undefined, log: (message) => reports.push(message) },
      () => ({ status: 503 }),
    );
    expect(await client.sendReplaySegment(segment)).toBe('failed');
    expect(stored).toHaveLength(0);
    expect(await client.sendReplaySegment(segment, { persist: true })).toBe('failed');
    expect(stored).toHaveLength(1);
    const limited = setUp({ log: (message) => reports.push(message) }, () => ({
      status: 200,
      rateLimits: '60:replay',
    }));
    limited.client.captureMessage('limits replays');
    await limited.client.flush();
    expect(await limited.client.sendReplaySegment(segment)).toBe('failed');
    expect(limited.sent).toHaveLength(1);
    expect(reports).toContain('Dropped 1 replay (ratelimit_backoff)');
    expect(sent).toHaveLength(2);
  });
});

describe('the trace of events', () => {
  it('gives every event the trace of the client, until startTrace starts a new one', async () => {
    const { client, events } = setUp();
    const first = client.traceContext();
    expect(first).toEqual({
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown,
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
    client.captureMessage('one');
    client.captureException(new Error('two'));
    client.startTrace();
    client.captureMessage('three');
    await client.flush();
    const traces = events().map((event) => event.contexts?.['trace']);
    expect(traces.slice(0, 2)).toEqual([first, first]);
    expect(traces[2]?.['trace_id']).toBe(client.traceContext().trace_id);
    expect(traces[2]?.['trace_id']).not.toBe(first.trace_id);
  });

  it('gives each event a new trace with traceEachEvent, unless its scope sets one', async () => {
    const { client, events } = setUp({ traceEachEvent: true });
    const request = { trace_id: 'c'.repeat(32), span_id: 'e'.repeat(16) };
    client.captureMessage('one');
    client.captureMessage('two');
    client.withScope((scope) => {
      scope.setContext('trace', request);
      client.captureMessage('in a request');
    });
    await client.flush();
    const [one, two, inRequest] = events().map((event) => event.contexts?.['trace']);
    expect(one?.['trace_id']).toMatch(/^[0-9a-f]{32}$/);
    expect(two?.['trace_id']).toMatch(/^[0-9a-f]{32}$/);
    expect(one?.['trace_id']).not.toBe(two?.['trace_id']);
    expect(inRequest).toEqual(request);
  });

  it('keeps the trace the scope or the event sets', async () => {
    const { client, events } = setUp();
    const request = {
      trace_id: 'c'.repeat(32),
      parent_span_id: 'd'.repeat(16),
      span_id: 'e'.repeat(16),
    };
    client.withScope((scope) => {
      scope.setContext('trace', request);
      client.captureMessage('in a request');
    });
    client.captureEvent({
      message: 'own',
      contexts: { trace: { trace_id: 'f'.repeat(32), span_id: '1'.repeat(16) } },
    });
    await client.flush();
    expect(events().map((event) => event.contexts?.['trace'])).toEqual([
      request,
      { trace_id: 'f'.repeat(32), span_id: '1'.repeat(16) },
    ]);
  });
});

describe('the order of breadcrumbs', () => {
  it('keeps breadcrumbs sorted by timestamp, in the order added for equal ones, dropping the oldest', async () => {
    const { client, events } = setUp({ maxBreadcrumbs: 3 });
    client.addBreadcrumb({ message: 'request ended', timestamp: 1_700_000_000.583_664 });
    client.addBreadcrumb({ message: 'request started', timestamp: 1_700_000_000.583_622 });
    client.addBreadcrumb({ message: 'click', timestamp: 1_700_000_000.583_664 });
    client.addBreadcrumb({ message: 'oldest', timestamp: 1_700_000_000.1 });
    client.captureMessage('ordered');
    await client.flush();
    expect(events()[0]?.breadcrumbs?.values.map((crumb) => crumb.message)).toEqual([
      'request started',
      'request ended',
      'click',
    ]);
  });
});
