import { SHARED_CAPTURE_KEY } from '@probara/vis-capture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Probara from './index.js';

const DSN = 'https://pek_browser@ingest.probara.test/';
const ENDPOINT = 'https://ingest.probara.test/api/v1/public/errors/envelope?key=pek_browser';

interface Envelope {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: Uint8Array }[];
}

function decode(body: Uint8Array): Envelope {
  const text = new TextDecoder();
  const lineAt = (offset: number) => {
    const end = body.indexOf(10, offset);
    return end === -1
      ? { line: body.subarray(offset), next: body.length }
      : { line: body.subarray(offset, end), next: end + 1 };
  };
  const first = lineAt(0);
  const items: Envelope['items'] = [];
  let offset = first.next;
  while (offset < body.length) {
    const head = lineAt(offset);
    const header = JSON.parse(text.decode(head.line)) as Record<string, unknown>;
    const length = header['length'] as number;
    items.push({ header, payload: body.subarray(head.next, head.next + length) });
    offset = head.next + length + 1;
  }
  return { header: JSON.parse(text.decode(first.line)) as Record<string, unknown>, items };
}

const json = (payload: Uint8Array | undefined): unknown =>
  JSON.parse(new TextDecoder().decode(payload));

interface Sent {
  url: string;
  envelope: Envelope;
}

const originalFetch = globalThis.fetch;
let sent: Sent[] = [];
let respond: (sent: Sent) => Response | 'network-error' = () => Response.json({});

beforeEach(() => {
  sent = [];
  respond = () => Response.json({});
  globalThis.fetch = (input: RequestInfo | URL, requestInit: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    const entry = { url, envelope: decode(requestInit.body as Uint8Array) };
    sent.push(entry);
    const answer = respond(entry);
    return answer === 'network-error'
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(answer);
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Probara.close();
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase('probara-errors');
    request.onsuccess =
      request.onerror =
      request.onblocked =
        () => {
          resolve();
        };
  });
});

const typed = (type: string) =>
  sent.filter((entry) => entry.envelope.items.some((item) => item.header['type'] === type));
const events = (): Probara.ProbaraEvent[] =>
  typed('event').map((entry) => json(entry.envelope.items[0]?.payload) as Probara.ProbaraEvent);

function start(options: Partial<Probara.BrowserOptions> = {}): void {
  Probara.init({ dsn: DSN, ...options });
}

function swallowUncaught(): () => void {
  const swallow = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener('error', swallow, { capture: true });
  return () => {
    window.removeEventListener('error', swallow, { capture: true });
  };
}

describe('the integrations and event processors of @probara/browser', () => {
  it('lists its integrations in sdk.integrations, with those added and without those left out', async () => {
    start({
      integrations: (defaults) => [
        ...defaults.filter((integration) => integration.name !== 'Breadcrumbs'),
        { name: 'Tenant', processEvent: (event) => ({ ...event, tags: { tenant: 'ucsf' } }) },
      ],
    });
    Probara.addBreadcrumb({ message: 'manual' });
    console.info('not a breadcrumb without the Breadcrumbs integration');
    Probara.captureMessage('listed');
    await Probara.flush();
    const [event] = events();
    expect(event?.sdk?.integrations).toEqual([
      'InboundFilters',
      'Dedupe',
      'LinkedErrors',
      'GlobalHandlers',
      'BrowserApiErrors',
      'HttpContext',
      'BrowserContext',
      'Tenant',
    ]);
    expect(event?.tags).toEqual({ tenant: 'ucsf' });
    expect(event?.breadcrumbs?.values.map((crumb) => crumb.message)).toEqual(['manual']);
  });

  it('runs none of the built-in parts with defaultIntegrations: false', async () => {
    const restore = swallowUncaught();
    try {
      start({ defaultIntegrations: false });
      window.dispatchEvent(
        new ErrorEvent('error', { error: new Error('not handled'), message: 'not handled' }),
      );
      Probara.captureException(new Error('captured', { cause: new Error('cause') }));
      await Probara.flush();
    } finally {
      restore();
    }
    const [event] = events();
    expect(events()).toHaveLength(1);
    expect(event?.sdk?.integrations).toBeUndefined();
    expect(event?.exception?.values.map((value) => value.value)).toEqual(['captured']);
    expect(event?.request).toBeUndefined();
    expect(event?.contexts?.['browser']).toBeUndefined();
  });

  it('runs addEventProcessor on every next event and drops those it returns null for', async () => {
    start();
    Probara.addEventProcessor((event) =>
      event.message === 'drop me' ? null : { ...event, extra: { processed: true } },
    );
    Probara.captureMessage('drop me');
    Probara.captureMessage('keep me');
    await Probara.flush();
    expect(events().map((event) => [event.message, event.extra])).toEqual([
      ['keep me', { processed: true }],
    ]);
  });

  it('lists the feature flags evaluated, from addFeatureFlag and the OpenFeature hook, in contexts.flags', async () => {
    start();
    Probara.addFeatureFlag('new-checkout', true);
    const hook = Probara.createOpenFeatureHook();
    hook.after({ flagKey: 'dark-mode' }, { flagKey: 'dark-mode', value: false });
    Probara.addFeatureFlag('new-checkout', false);
    Probara.captureMessage('with flags');
    await Probara.flush();
    expect(events()[0]?.contexts?.['flags']).toEqual({
      values: [
        { flag: 'dark-mode', result: false },
        { flag: 'new-checkout', result: false },
      ],
    });
  });

  it('adds the lines of the page around the frames of inline scripts with contextLinesIntegration', async () => {
    start({ integrations: [Probara.contextLinesIntegration({ frameContextLines: 1 })] });
    const marker = document.createElement('div');
    marker.textContent = 'inline-marker-7f3a';
    document.body.append(marker);
    try {
      const lines = [
        '<!DOCTYPE html>',
        '<html>',
        ...document.documentElement.innerHTML.split('\n'),
        '</html>',
      ];
      const lineno = lines.findIndex((line) => line.includes('inline-marker-7f3a')) + 1;
      Probara.captureEvent({
        exception: {
          values: [
            {
              type: 'Error',
              value: 'inline',
              stacktrace: {
                frames: [
                  { filename: location.href.split('#')[0] ?? '', function: 'onload', lineno },
                ],
              },
            },
          ],
        },
      });
      await Probara.flush();
      const frame = events()[0]?.exception?.values[0]?.stacktrace?.frames[0];
      expect(frame?.context_line).toContain('inline-marker-7f3a');
      expect(frame?.pre_context).toEqual([lines[lineno - 2]]);
      expect(frame?.post_context).toEqual(lines.slice(lineno, lineno + 1));
    } finally {
      marker.remove();
    }
  });

  it('sends at most maxEventsPerMinute error events a minute', async () => {
    start({ maxEventsPerMinute: 3 });
    for (let index = 0; index < 5; index += 1) Probara.captureMessage(`event ${String(index)}`);
    await Probara.flush();
    expect(events().map((event) => event.message)).toEqual(['event 0', 'event 1', 'event 2']);
  });

  it('logs with debug its start, its integrations and each event it sends', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    try {
      start({ debug: true, defaultIntegrations: false, integrations: [{ name: 'Tenant' }] });
      const id = Probara.captureMessage('logged');
      await Probara.flush();
      expect(lines).toEqual(
        expect.arrayContaining([
          `[probara] Initialized probara.javascript.browser ${Probara.VERSION} with integrations: Tenant`,
          `[probara] Sending event ${id}`,
          `[probara] Sent event ${id}: HTTP 200`,
        ]),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the options of @probara/browser', () => {
  it('takes the release the bundler plugins inject when the release option is not given', async () => {
    const page = globalThis as { PROBARA_RELEASE?: { id: string } };
    page.PROBARA_RELEASE = { id: 'shop@injected' };
    try {
      start();
      Probara.captureMessage('injected');
      await Probara.flush();
      start({ release: 'shop@given' });
      Probara.captureMessage('given');
      await Probara.flush();
    } finally {
      delete page.PROBARA_RELEASE;
    }
    expect(events().map((event) => event.release)).toEqual(['shop@injected', 'shop@given']);
  });

  it('stays off with enabled: false', async () => {
    start({ enabled: false });
    expect(Probara.captureMessage('nothing')).toBe('');
    await Probara.flush();
    expect(sent).toEqual([]);
  });

  it('posts to the tunnel with the DSN in the envelope header, and sets dist', async () => {
    start({ tunnel: '/probara-tunnel', dist: 'web-1' });
    Probara.captureMessage('tunneled');
    await Probara.flush();
    expect(sent.map((entry) => entry.url)).toEqual(['/probara-tunnel']);
    expect(sent[0]?.envelope.header['dsn']).toBe(DSN);
    expect(events()[0]?.dist).toBe('web-1');
  });

  it('sends through a custom transport, given the URL', async () => {
    const calls: { url: string; length: number }[] = [];
    start({
      transport: ({ url }) => ({
        send: (body) => {
          calls.push({ url, length: body.length });
          return Promise.resolve({ status: 200 });
        },
      }),
    });
    Probara.captureMessage('custom');
    await Probara.flush();
    expect(sent).toEqual([]);
    expect(calls).toEqual([{ url: ENDPOINT, length: expect.any(Number) as number }]);
  });

  it('sends the email of the user only with sendDefaultPii, and applies normalizeDepth and maxValueLength', async () => {
    start({ sendDefaultPii: true, normalizeDepth: 1, maxValueLength: 4 });
    Probara.setUser({ id: 'u-1', email: 'a@b.test' });
    Probara.setExtra('nested', { a: { b: 1 } });
    Probara.captureMessage('truncated');
    await Probara.flush();
    expect(events()[0]).toMatchObject({
      user: { id: 'u-1', email: 'a@b.test' },
      extra: { nested: '[Object]' },
      message: 'trun...',
    });
  });

  it('attaches the stack of the call to messages with attachStacktrace', async () => {
    start({ attachStacktrace: true });
    function checkout(): void {
      Probara.captureMessage('with stack');
    }
    checkout();
    await Probara.flush();
    const frames = events()[0]?.exception?.values[0]?.stacktrace?.frames ?? [];
    expect(frames.at(-1)?.function).toContain('checkout');
  });

  it('logs what it drops to the console with debug, never as breadcrumbs', async () => {
    const warn = vi.spyOn(console, 'warn');
    try {
      start({ debug: true, sampleRate: 0 });
      Probara.captureMessage('sampled out');
      await Probara.flush();
      expect(warn.mock.calls.flat().join(' ')).toContain('[probara]');
    } finally {
      warn.mockRestore();
    }
    start();
    Probara.captureMessage('next');
    await Probara.flush();
    const crumbs = events()[0]?.breadcrumbs?.values ?? [];
    expect(crumbs.filter((crumb) => crumb.message?.includes('[probara]') === true)).toEqual([]);
  });
});

describe('the top-level API of @probara/browser', () => {
  it('sets extras, level and fingerprint, and hands out the last event id and the scopes', async () => {
    expect(Probara.lastEventId()).toBeUndefined();
    start();
    Probara.setExtras({ cart: 2, step: 'pay' });
    Probara.setLevel('warning');
    Probara.setFingerprint(['checkout']);
    Probara.getIsolationScope().setTag('page', 'cart');
    Probara.withScope(() => {
      Probara.getCurrentScope().setTag('inner', 'yes');
      expect(Probara.getCurrentScope()).not.toBe(Probara.getIsolationScope());
      Probara.captureMessage('inside');
    });
    const id = Probara.captureMessage('outside');
    expect(Probara.lastEventId()).toBe(id);
    await Probara.flush();
    expect(
      events().map((event) => [event.level, event.fingerprint, event.extra, event.tags]),
    ).toEqual([
      ['warning', ['checkout'], { cart: 2, step: 'pay' }, { page: 'cart', inner: 'yes' }],
      ['warning', ['checkout'], { cart: 2, step: 'pay' }, { page: 'cart' }],
    ]);
  });
});

describe('the instrumentation of @probara/browser', () => {
  it('captures errors thrown in setTimeout, requestAnimationFrame and event listener callbacks once, with mechanism instrument', async () => {
    const restore = swallowUncaught();
    try {
      start();
      const timeout = new Error('in a timeout');
      const frame = new Error('in a frame');
      const listened = new Error('in a listener');
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          setTimeout(resolve, 0);
          throw timeout;
        }, 0);
      });
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          setTimeout(resolve, 0);
          throw frame;
        });
      });
      const button = document.createElement('button');
      document.body.append(button);
      const onClick = (): void => {
        throw listened;
      };
      button.addEventListener('click', onClick);
      button.click();
      button.removeEventListener('click', onClick);
      button.click();
      button.remove();
      await Probara.flush();
    } finally {
      restore();
    }
    expect(
      events().map((event) => [
        event.exception?.values.at(-1)?.value,
        event.exception?.values.at(-1)?.mechanism,
      ]),
    ).toEqual([
      ['in a timeout', { type: 'instrument', handled: false, data: { function: 'setTimeout' } }],
      [
        'in a frame',
        { type: 'instrument', handled: false, data: { function: 'requestAnimationFrame' } },
      ],
      [
        'in a listener',
        {
          type: 'instrument',
          handled: false,
          data: { function: 'addEventListener', handler: 'onClick' },
        },
      ],
    ]);
  });

  it("never shows its own callback wrapper as a frame of the page's errors", async () => {
    const restore = swallowUncaught();
    try {
      start();
      const button = document.createElement('button');
      document.body.append(button);
      const onThrow = (): void => {
        throw new Error('thrown from a listener');
      };
      const onCatch = (): void => {
        try {
          throw new Error('caught in a listener');
        } catch (error) {
          Probara.captureException(error);
        }
      };
      button.addEventListener('click', onThrow);
      button.addEventListener('click', onCatch);
      button.click();
      button.remove();
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          setTimeout(resolve, 0);
          throw new Error('thrown from a timeout');
        }, 0);
      });
      await Probara.flush();
    } finally {
      restore();
    }
    const stacks = events().map((event) => {
      const value = event.exception?.values.at(-1);
      return {
        value: value?.value,
        files: value?.stacktrace?.frames.map((frame) => frame.filename ?? '') ?? [],
      };
    });
    expect(stacks.map((stack) => stack.value)).toEqual([
      'thrown from a listener',
      'caught in a listener',
      'thrown from a timeout',
    ]);
    for (const { files } of stacks) {
      expect(files.length).toBeGreaterThan(0);
      expect(files.filter((file) => file.includes('/src/instrument.ts'))).toEqual([]);
      expect(files.some((file) => file.includes('reliability.browser.test.ts'))).toBe(true);
    }
  });

  it('leaves callbacks alone with browserApiErrors: false', async () => {
    const restore = swallowUncaught();
    try {
      start({ browserApiErrors: false });
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          setTimeout(resolve, 0);
          throw new Error('not wrapped');
        }, 0);
      });
      await Probara.flush();
    } finally {
      restore();
    }
    expect(events()).toEqual([]);
  });

  it('sends console calls of the levels asked for as message events with captureConsole', async () => {
    start({ captureConsole: { levels: ['warn', 'error'] } });
    console.warn('low stock', 3);
    console.info('not captured');
    await Probara.flush();
    expect(events()).toMatchObject([
      {
        message: 'low stock 3',
        level: 'warning',
        logger: 'console',
        extra: { arguments: ['low stock', '3'] },
      },
    ]);
  });

  it('sends the reports of the ReportingObserver as messages when asked to', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'ReportingObserver');
    let deliver: ((reports: unknown[]) => void) | undefined;
    let types: unknown;
    Object.defineProperty(window, 'ReportingObserver', {
      configurable: true,
      value: class {
        constructor(handler: (reports: unknown[]) => void, options: { types?: unknown }) {
          deliver = handler;
          types = options.types;
        }
        observe(): void {}
        disconnect(): void {}
      },
    });
    try {
      start({ reportingObserver: { types: ['deprecation'] } });
      deliver?.([
        {
          type: 'deprecation',
          url: 'https://shop.test/',
          body: { id: 'x', message: 'Synchronous XHR is deprecated' },
        },
      ]);
      await Probara.flush();
    } finally {
      if (original === undefined) Reflect.deleteProperty(window, 'ReportingObserver');
      else Object.defineProperty(window, 'ReportingObserver', original);
    }
    expect(types).toEqual(['deprecation']);
    expect(events()).toMatchObject([
      {
        message: 'ReportingObserver [deprecation]: Synchronous XHR is deprecated',
        extra: { url: 'https://shop.test/', body: { message: 'Synchronous XHR is deprecated' } },
      },
    ]);
  });
});

/** Below the delay of the automatic retry when `Math.random` is `LATEST_RETRY`: about one second. */
const BEFORE_THE_RETRY_MS = 900;
const LATEST_RETRY = 0.99;

describe('the transport of @probara/browser', () => {
  it('reads X-Probara-Rate-Limits and stops sending the limited categories', async () => {
    respond = () =>
      Response.json({}, { headers: { 'x-probara-rate-limits': '60:error:key:quota_exceeded' } });
    start();
    Probara.captureMessage('first');
    await Probara.flush();
    Probara.captureMessage('limited');
    await Probara.flush();
    expect(events().map((event) => event.message)).toEqual(['first']);
  });

  it('keeps envelopes that fail to send in IndexedDB, and sends them when the browser is back online', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(LATEST_RETRY);
    respond = () => 'network-error';
    start();
    Probara.captureMessage('offline');
    await Probara.flush();
    respond = () => Response.json({});
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(
      () => {
        expect(events().map((event) => event.message)).toEqual(['offline', 'offline']);
      },
      { timeout: BEFORE_THE_RETRY_MS },
    );
  });

  it('sends the envelopes kept in IndexedDB on the next init', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(LATEST_RETRY);
    respond = () => 'network-error';
    start();
    Probara.captureMessage('from the last page');
    await Probara.flush();
    await Probara.close();
    respond = () => Response.json({});
    start();
    await vi.waitFor(
      () => {
        expect(events().map((event) => event.message)).toEqual([
          'from the last page',
          'from the last page',
        ]);
      },
      { timeout: BEFORE_THE_RETRY_MS },
    );
  });

  it('sends a client report of what it dropped when the page is hidden', async () => {
    start({ sampleRate: 0 });
    Probara.captureMessage('sampled out');
    const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      await Probara.flush();
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
    expect(visibility).toBeDefined();
    const report = typed('client_report')[0]?.envelope.items[0];
    expect(report?.header['type']).toBe('client_report');
    expect(json(report?.payload)).toMatchObject({
      discarded_events: [{ reason: 'sample_rate', category: 'error', quantity: 1 }],
    });
  });
});
