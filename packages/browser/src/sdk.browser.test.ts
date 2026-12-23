/**
 * The browser SDK in a real Chromium page, through its public API: what reaches the ingest for
 * errors the page throws or captures, the breadcrumbs of what led to them and the privacy defaults,
 * read from the one capture the page shares with Probara Vis.
 */
import {
  ERROR_CAPTURE_LIMITS,
  SHARED_CAPTURE_KEY,
  attachSharedCapture,
  redactString,
  type SharedCapture,
} from '@probara/vis-capture';
import * as replayEntry from '@probara/vis-capture/replay';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VERSION,
  addAttachment,
  addBreadcrumb,
  captureCheckIn,
  captureException,
  captureHttpError,
  captureMessage,
  close,
  flush,
  init,
  setContext,
  setExtra,
  setTag,
  setUser,
  withMonitor,
  withScope,
  type BrowserOptions,
  type ProbaraEvent,
} from './index.js';

const DSN = 'https://pek_browser@ingest.probara.test/';
const ENDPOINT = 'https://ingest.probara.test/api/v1/public/errors/envelope?key=pek_browser';

interface Envelope {
  header: Record<string, unknown>;
  items: { header: Record<string, unknown>; payload: Uint8Array }[];
}

interface Sent {
  url: string;
  init: RequestInit;
  envelope: Envelope;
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

type Json = Record<string, unknown>;

const payloadOf = (sent: Sent): ProbaraEvent =>
  JSON.parse(new TextDecoder().decode(sent.envelope.items[0]?.payload)) as ProbaraEvent;

const originalFetch = globalThis.fetch;
let sent: Sent[] = [];
let appRequests: { url: string; headers: Headers }[] = [];
let appResponseHeaders: (url: string) => Record<string, string> = () => ({});
let appResponseBody: (url: string) => BodyInit = () => '{}';
const others: SharedCapture[] = [];

beforeEach(() => {
  sent = [];
  appRequests = [];
  appResponseHeaders = () => ({});
  appResponseBody = () => '{}';
  globalThis.fetch = (input: RequestInfo | URL, requestInit: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://ingest.probara.test/')) {
      const envelope = decode(requestInit.body as Uint8Array);
      sent.push({ url, init: requestInit, envelope });
      return Promise.resolve(Response.json({}));
    }
    appRequests.push({
      url,
      headers: new Headers(requestInit.headers ?? (input instanceof Request ? input.headers : {})),
    });
    const status = /\/status\/(\d+)$/.exec(url)?.[1];
    return Promise.resolve(
      new Response(appResponseBody(url), {
        status: Number(status ?? 200),
        headers: appResponseHeaders(url),
      }),
    );
  };
});

afterEach(async () => {
  await close();
  for (const other of others.splice(0)) other.release();
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
  vi.useRealTimers();
});

function start(options: Partial<BrowserOptions> = {}): void {
  init({ dsn: DSN, release: 'shop@2.0.0', environment: 'staging', ...options });
}

const events = (): ProbaraEvent[] =>
  sent.filter((s) => s.envelope.items[0]?.header['type'] === 'event').map(payloadOf);

describe('@probara/browser', () => {
  it('sends cron check-ins of withMonitor and captureCheckIn, with the release and environment of init', async () => {
    start({ autoSessionTracking: false });
    const value = await withMonitor('page-sync', () => Promise.resolve('synced'), {
      schedule: { type: 'interval', value: 10, unit: 'minute' },
    });
    const heartbeat = captureCheckIn({ monitorSlug: 'page-heartbeat', status: 'ok' });
    await flush();
    const checkIns = sent
      .filter((s) => s.envelope.items[0]?.header['type'] === 'check_in')
      .map((s) => JSON.parse(new TextDecoder().decode(s.envelope.items[0]?.payload)) as Json);
    expect(value).toBe('synced');
    expect(
      checkIns.map((c) => [c['monitor_slug'], c['status'], c['environment'], c['release']]),
    ).toEqual([
      ['page-sync', 'in_progress', 'staging', 'shop@2.0.0'],
      ['page-sync', 'ok', 'staging', 'shop@2.0.0'],
      ['page-heartbeat', 'ok', 'staging', 'shop@2.0.0'],
    ]);
    expect(checkIns[0]?.['monitor_config']).toEqual({
      schedule: { type: 'interval', value: 10, unit: 'minute' },
    });
    expect(checkIns[1]?.['check_in_id']).toBe(checkIns[0]?.['check_in_id']);
    expect(checkIns[2]?.['check_in_id']).toBe(heartbeat);
  });

  it('sends a captured error to the DSN endpoint as text/plain, with the page, browser and session', async () => {
    start({ autoSessionTracking: false });
    const id = captureException(new TypeError('cart is undefined'));
    await flush();
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.url).toBe(ENDPOINT);
    expect(new Headers(request?.init.headers).get('content-type')).toBe('text/plain;charset=UTF-8');
    expect(request?.init.keepalive).toBe(true);
    const event = payloadOf(request as Sent);
    expect(event).toMatchObject({
      event_id: id,
      platform: 'browser',
      release: 'shop@2.0.0',
      environment: 'staging',
      sdk: { name: 'probara.javascript.browser', version: VERSION },
      request: { url: redactString(location.href) },
    });
    expect(event.exception?.values.at(-1)).toMatchObject({
      type: 'TypeError',
      value: 'cart is undefined',
      mechanism: { type: 'generic', handled: true },
    });
    expect(event.contexts?.['browser']?.['name']).toBe('Chrome');
    expect(event.contexts?.['session']?.['id']).toMatch(/^[0-9a-f]{32}$/);
    expect(event.user).toBeUndefined();
  });

  it('sends the device, culture and app contexts of the page', async () => {
    start();
    captureMessage('with contexts');
    await flush();
    const contexts = events()[0]?.contexts ?? {};
    expect(contexts['culture']).toEqual({
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      calendar: Intl.DateTimeFormat().resolvedOptions().calendar,
    });
    expect(contexts['device']).toMatchObject({
      processor_count: navigator.hardwareConcurrency,
      screen_resolution: `${String(screen.width)}x${String(screen.height)}`,
      screen_density: devicePixelRatio,
      orientation: screen.width >= screen.height ? 'landscape' : 'portrait',
    });
    expect(contexts['app']).toEqual({
      app_start_time: new Date(performance.timeOrigin).toISOString(),
    });
  });

  it('keeps one session id per tab session', async () => {
    start();
    captureMessage('first');
    await close();
    start();
    captureMessage('second');
    await flush();
    const [first, second] = events();
    expect(first?.contexts?.['session']?.['id']).toBe(second?.contexts?.['session']?.['id']);
  });

  it("reports the window's uncaught errors and unhandled rejections as unhandled", async () => {
    start();
    const error = new Error('thrown in a handler');
    window.dispatchEvent(
      new ErrorEvent('error', { error, message: error.message, cancelable: true }),
    );
    window.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        promise: Promise.resolve(),
        reason: new RangeError('rejected'),
        cancelable: true,
      }),
    );
    await flush();
    expect(events().map((event) => event.exception?.values.at(-1)?.mechanism)).toEqual([
      { type: 'onerror', handled: false },
      { type: 'onunhandledrejection', handled: false },
    ]);
  });

  it('never sends console.error or console.warn as events, but as breadcrumbs of the next one', async () => {
    start({ autoSessionTracking: false });
    console.error('payment widget failed');
    console.warn('slow response');
    await flush();
    expect(sent).toEqual([]);
    captureMessage('after the console');
    await flush();
    expect(
      events()[0]?.breadcrumbs?.values.map((crumb) => [crumb.category, crumb.level, crumb.message]),
    ).toEqual([
      ['console', 'error', 'payment widget failed'],
      ['console', 'warning', 'slow response'],
    ]);
  });

  it('keeps an HTTP 5xx as a breadcrumb, and sends it as an event only for the URLs asked for', async () => {
    start({ httpErrors: { targets: [/\/api\/payments\//] } });
    await fetch('/api/cart/status/503');
    await fetch('/api/payments/status/500');
    await fetch('/api/payments/status/404');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flush();
    const [httpEvent, ...rest] = events();
    expect(rest).toEqual([]);
    expect(httpEvent?.exception?.values.at(-1)).toMatchObject({
      type: 'Error',
      value: 'GET /api/payments/status/{id} → 500',
      mechanism: { type: 'http.client', handled: false },
    });
    expect(httpEvent?.transaction).toBe('GET /api/payments/status/{id}');
    expect(httpEvent?.fingerprint).toEqual([
      '{{ default }}',
      'GET',
      '/api/payments/status/{id}',
      '500',
    ]);
    expect(httpEvent?.contexts?.['response']).toEqual({ status_code: 500 });
    expect(
      httpEvent?.breadcrumbs?.values.map((crumb) => [
        crumb.category,
        crumb.data?.['status_code'],
        crumb.level,
      ]),
    ).toEqual([
      ['fetch', 503, 'error'],
      ['fetch', 500, 'error'],
    ]);
  });

  it('never sends 400, 401 or 404 as events, whatever the statuses asked for', async () => {
    start({ httpErrors: { targets: [location.origin], statuses: [[400, 599]] } });
    for (const status of [400, 401, 404, 422]) await fetch(`/api/status/${String(status)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flush();
    expect(events().map((event) => event.contexts?.['response']?.['status_code'])).toEqual([422]);
  });

  it('sends a failed request a framework reports as an event, its URL redacted, never 400, 401 or 404', async () => {
    start();
    const url = 'https://api.shop.test/orders/12345/pm_upload_bulk?access_token=abc123';
    expect(captureHttpError({ url, method: 'POST', status: 404 }, 'angular.http')).toBe('');
    const id = captureHttpError({ url, method: 'post', status: 502 }, 'angular.http');
    captureHttpError(
      {
        url,
        method: 'POST',
        status: 500,
        responseBody: '{"error":"token=abc123 rejected"}',
        trace: `${'a'.repeat(32)}-${'b'.repeat(16)}`,
      },
      'angular.http',
    );
    await flush();
    const [event, withBody, ...rest] = events();
    expect(rest).toEqual([]);
    expect(event?.event_id).toBe(id);
    expect(event?.exception?.values.at(-1)).toMatchObject({
      type: 'Error',
      value: 'POST /orders/{id}/pm_upload_bulk → 502',
      mechanism: { type: 'angular.http', handled: false },
    });
    expect(event?.transaction).toBe('POST /orders/{id}/pm_upload_bulk');
    expect(event?.fingerprint).toEqual([
      '{{ default }}',
      'POST',
      '/orders/{id}/pm_upload_bulk',
      '502',
    ]);
    expect(event?.request).toEqual({ url: redactString(url), method: 'POST' });
    expect(event?.request?.url).not.toContain('abc123');
    expect(event?.contexts?.['response']).toEqual({ status_code: 502 });
    expect(withBody?.contexts?.['response']).toEqual({
      status_code: 500,
      data: redactString('{"error":"token=abc123 rejected"}'),
    });
    expect(JSON.stringify(withBody?.contexts)).not.toContain('abc123');
    expect(withBody?.contexts?.['trace']).toEqual({
      trace_id: 'a'.repeat(32),
      span_id: 'b'.repeat(16),
    });
  });

  it('sends the attachments of addAttachment and of captureException after the event, without keepalive past 60 KB', async () => {
    start({ autoSessionTracking: false });
    addAttachment({ filename: 'state.json', data: '{"step":3}', contentType: 'application/json' });
    captureException(new Error('checkout failed'), {
      attachments: [
        { filename: 'screen.png', data: new Uint8Array(70_000), contentType: 'image/png' },
      ],
    });
    await flush();
    const [request] = sent;
    expect(
      request?.envelope.items.map((item) => [
        item.header['type'],
        item.header['filename'],
        item.header['length'],
      ]),
    ).toEqual([
      ['event', undefined, expect.any(Number)],
      ['attachment', 'state.json', 10],
      ['attachment', 'screen.png', 70_000],
    ]);
    expect(request?.init.keepalive).toBe(false);
  });

  it('adds clicks and navigations as breadcrumbs', async () => {
    start();
    const button = document.createElement('button');
    button.id = 'checkout';
    button.textContent = 'Checkout';
    document.body.append(button);
    try {
      button.click();
      const before = location.href;
      history.pushState({}, '', '#step-2');
      captureMessage('after the click');
      await flush();
      history.replaceState({}, '', before);
    } finally {
      button.remove();
    }
    const crumbs = events()[0]?.breadcrumbs?.values ?? [];
    expect(crumbs.find((crumb) => crumb.category === 'ui.click')).toMatchObject({
      message: 'button "Checkout"',
      data: { selector: '#checkout', label: 'Checkout' },
    });
    expect(String(crumbs.find((crumb) => crumb.category === 'navigation')?.data?.['to'])).toContain(
      '#step-2',
    );
  });

  it('names clicks by the component the build annotated, and says which one was typed in', async () => {
    start();
    const root = document.createElement('div');
    root.innerHTML =
      '<section><p><b><u data-sentry-element="Toolbar" data-sentry-source-file="page.tsx"><i></i></u></b></p></section>' +
      '<form data-sentry-component="PayForm" data-sentry-source-file="pay-form.tsx">' +
      '<button type="button" class="pay">Pay</button><input id="card"></form>' +
      '<div data-sentry-component="" class="empty">empty</div>';
    document.body.append(root);
    try {
      root.querySelector('i')?.click();
      root.querySelector<HTMLElement>('.empty')?.click();
      root.querySelector<HTMLElement>('.pay')?.click();
      const card = root.querySelector('input');
      if (card !== null) card.value = '4';
      card?.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 700));
      captureMessage('after the clicks');
      await flush();
    } finally {
      root.remove();
    }
    const crumbs = events()[0]?.breadcrumbs?.values ?? [];
    const named = (category: string) =>
      crumbs
        .filter((crumb) => crumb.category === category)
        .map(({ message, data }) => [message, data?.['ui.component_name']]);
    expect(named('ui.click')).toEqual([
      ['Toolbar', 'Toolbar'],
      ['div "empty"', undefined],
      ['PayForm "Pay"', 'PayForm'],
    ]);
    expect(named('ui.input')).toEqual([['#card', 'PayForm']]);
  });

  it('names an unlabelled click by its selector, and a file choice by its input, count and types', async () => {
    start();
    const root = document.createElement('div');
    root.innerHTML =
      '<div id="toolbar"><i></i></div><input id="bulk" name="upload" type="file" multiple><input name="photo" type="file">';
    document.body.append(root);
    try {
      (root.querySelector('#toolbar i') as HTMLElement).click();
      const transfer = new DataTransfer();
      transfer.items.add(new File(['a'], 'private-orders.csv', { type: 'text/csv' }));
      transfer.items.add(new File(['b'], 'private-lines.csv', { type: 'text/csv' }));
      const bulk = root.querySelector('#bulk') as HTMLInputElement;
      bulk.files = transfer.files;
      bulk.dispatchEvent(new Event('change', { bubbles: true }));
      const single = new DataTransfer();
      single.items.add(new File(['c'], 'private.png', { type: 'image/png' }));
      const photo = root.querySelector('[name=photo]') as HTMLInputElement;
      photo.files = single.files;
      photo.dispatchEvent(new Event('change', { bubbles: true }));
      captureMessage('after the upload');
      await flush();
    } finally {
      root.remove();
    }
    const crumbs = events()[0]?.breadcrumbs?.values ?? [];
    expect(crumbs.find((crumb) => crumb.category === 'ui.click')).toMatchObject({
      message: '#toolbar > i',
      data: { selector: '#toolbar > i' },
    });
    expect(crumbs.filter((crumb) => crumb.category === 'ui.input')).toEqual([
      expect.objectContaining({
        type: 'default',
        message: 'file input #bulk: 2 files',
        data: { selector: '#bulk', id: 'bulk', name: 'upload', files: 2, types: ['text/csv'] },
      }),
      expect.objectContaining({
        message: 'file input [name=photo]: 1 file',
        data: expect.objectContaining({
          id: null,
          name: 'photo',
          files: 1,
          types: ['image/png'],
        }) as unknown,
      }),
    ]);
    expect(JSON.stringify(crumbs)).not.toContain('private');
  });

  it('adds one ui.input breadcrumb per pause in typing, naming the field and never its value', async () => {
    start();
    const root = document.createElement('div');
    root.innerHTML = '<input id="email" name="email"><textarea name="note"></textarea>';
    document.body.append(root);
    try {
      const email = root.querySelector('#email') as HTMLInputElement;
      for (const value of ['p', 'pe', 'person@example.test']) {
        email.value = value;
        email.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
      const note = root.querySelector('textarea') as HTMLTextAreaElement;
      note.value = 'my private note';
      note.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 700));
      captureMessage('after typing');
      await flush();
    } finally {
      root.remove();
    }
    const crumbs = events()[0]?.breadcrumbs?.values ?? [];
    expect(crumbs.filter((crumb) => crumb.category === 'ui.input')).toEqual([
      expect.objectContaining({ type: 'default', message: '#email', data: { selector: '#email' } }),
      expect.objectContaining({
        type: 'default',
        message: 'body > div > textarea',
        data: { selector: 'body > div > textarea' },
      }),
    ]);
    expect(JSON.stringify(crumbs)).not.toContain('person@example.test');
    expect(JSON.stringify(crumbs)).not.toContain('private note');
  });

  it('keeps only an opaque user, and adds tags, contexts, extra and manual breadcrumbs', async () => {
    start();
    setUser({
      id: 'u-42',
      username: 'alias',
      email: 'person@example.test',
      ip_address: '10.0.0.1',
    });
    setTag('tenant', 'ucsf');
    setContext('cart', { items: 3 });
    setExtra('attempt', 2);
    addBreadcrumb({ category: 'auth', message: 'signed in' });
    withScope((scope) => {
      scope.setTag('step', 'payment');
      captureMessage('in scope');
    });
    await flush();
    const [event] = events();
    expect(event?.user).toEqual({ id: 'u-42', username: 'alias' });
    expect(event).toMatchObject({
      tags: { tenant: 'ucsf', step: 'payment' },
      contexts: { cart: { items: 3 } },
      extra: { attempt: 2 },
    });
    expect(event?.breadcrumbs?.values.map((crumb) => crumb.message)).toContain('signed in');
  });

  it('redacts secrets from the page URL and messages it sends', async () => {
    const before = location.href;
    history.replaceState({}, '', '?token=abc123secret&page=2');
    try {
      start();
      captureMessage('login failed for password=hunter2');
      await flush();
    } finally {
      history.replaceState({}, '', before);
    }
    const json = JSON.stringify(events()[0]);
    expect(json).not.toContain('abc123secret');
    expect(json).not.toContain('hunter2');
  });

  it('reads the console from the capture Probara Vis already runs', async () => {
    others.push(attachSharedCapture({ replay: replayEntry }));
    const patched = console.error;
    start();
    expect(console.error).toBe(patched);
    console.error('seen once');
    captureException(new Error('with the shared capture'));
    await flush();
    const [event] = events();
    expect(
      event?.breadcrumbs?.values.filter((crumb) => crumb.message === 'seen once'),
    ).toHaveLength(1);
  });

  it('keeps error-sized buffers without bodies on its own, and grows to Vis limits keeping them when Vis attaches', async () => {
    start();
    const cap = ERROR_CAPTURE_LIMITS.console.maxEntries;
    for (let index = 0; index < cap + 20; index += 1) console.info(`line ${String(index)}`);
    await fetch('https://api.shop.test/orders', { method: 'POST', body: '{"sku":"A-1"}' });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const vis = attachSharedCapture({ replay: replayEntry });
    others.push(vis);
    const before = vis.snapshot();
    const lines = before?.console.map((entry) => entry.args[0]) ?? [];
    expect(lines).toHaveLength(cap);
    expect(lines[0]).toBe('line 20');
    const order = before?.network.find((entry) => 'url' in entry && entry.url.endsWith('/orders'));
    expect(order).toMatchObject({ method: 'POST', requestBody: null, responseBody: null });

    for (let index = 0; index < 20; index += 1) console.info(`after ${String(index)}`);
    await fetch('https://api.shop.test/payments', { method: 'POST', body: '{"card":"visa"}' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = vis.snapshot();
    const kept = after?.console.map((entry) => entry.args[0]) ?? [];
    expect(kept).toHaveLength(cap + 20);
    expect(kept[0]).toBe('line 20');
    const payment = after?.network.find(
      (entry) => 'url' in entry && entry.url.endsWith('/payments'),
    );
    expect(payment).toMatchObject({ requestBody: { text: '{"card":"visa"}' } });
  });

  it('sends with sendBeacon once the page is being hidden', async () => {
    const beacons: { url: string; body: Blob }[] = [];
    const original = Object.getOwnPropertyDescriptor(navigator, 'sendBeacon');
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: (url: string, body: Blob) => {
        beacons.push({ url, body });
        return true;
      },
    });
    try {
      start({ autoSessionTracking: false });
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      captureMessage('while leaving');
      await flush();
      window.dispatchEvent(new PageTransitionEvent('pageshow'));
    } finally {
      if (original === undefined)
        delete (navigator as unknown as Record<string, unknown>)['sendBeacon'];
      else Object.defineProperty(navigator, 'sendBeacon', original);
    }
    expect(sent).toEqual([]);
    expect(beacons.map((beacon) => [beacon.url, beacon.body.type])).toEqual([
      [ENDPOINT, 'text/plain;charset=utf-8'],
    ]);
  });

  it('attaches the test a Probara reporter set on the page, read when each event is built', async () => {
    const ulid = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    start({ autoSessionTracking: false });
    captureMessage('before the test');
    Object.assign(globalThis, {
      __PROBARA_TEST_CONTEXT__: { runUlid: ulid, automationKey: 'cart.spec.ts > adds an item' },
    });
    try {
      captureMessage('during the test');
      Object.assign(globalThis, {
        __PROBARA_TEST_CONTEXT__: { runUlid: 'nope', automationKey: 'x' },
      });
      captureMessage('with a malformed context');
    } finally {
      Reflect.deleteProperty(globalThis, '__PROBARA_TEST_CONTEXT__');
    }
    await flush();
    expect(events().map((event) => [event.message, event.contexts?.['probara_test']])).toEqual([
      ['before the test', undefined],
      ['during the test', { run_ulid: ulid, automation_key: 'cart.spec.ts > adds an item' }],
      ['with a malformed context', undefined],
    ]);
  });

  it('stays off without throwing for a DSN it cannot read', async () => {
    expect(() => {
      init({ dsn: 'not a dsn' });
    }).not.toThrow();
    captureMessage('nowhere');
    await flush();
    expect(sent).toEqual([]);
  });
});

describe('the response body of a failed request', () => {
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flush();
  };

  it('is left out unless captureResponseBody is on', async () => {
    appResponseHeaders = () => ({ 'content-type': 'application/json' });
    appResponseBody = () => '{"error":"checklist missing"}';
    start({ httpErrors: { targets: [/\/api\//] } });
    await fetch('/api/pm_upload_bulk/status/500');
    await settle();
    expect(events().map((event) => event.contexts?.['response'])).toEqual([{ status_code: 500 }]);
  });

  it('adds a redacted excerpt of JSON, XML and text bodies, cut at 4096 characters, and the page reads the whole body', async () => {
    appResponseHeaders = (url) => ({
      'content-type': url.includes('/xml/') ? 'application/problem+xml' : 'application/json',
    });
    appResponseBody = (url) =>
      url.includes('/long/')
        ? `{"error":"${'x'.repeat(5000)}"}`
        : url.includes('/xml/')
          ? '<error>no checklist</error>'
          : '{"error":"checklist missing","token":"tok_live_abcdef1234567890"}';
    start({ httpErrors: { targets: [/\/api\//], captureResponseBody: true } });
    const page = await (await fetch('/api/json/status/500')).text();
    expect(page).toContain('tok_live_abcdef1234567890');
    await fetch('/api/xml/status/502');
    await fetch('/api/long/status/503');
    await settle();
    const responses = events().map((event) => event.contexts?.['response']);
    expect(responses[0]).toEqual({ status_code: 500, data: redactString(page) });
    expect(responses[1]).toEqual({ status_code: 502, data: '<error>no checklist</error>' });
    expect(String(responses[2]?.['data'])).toHaveLength(4096);
    expect(responses[2]?.['data_truncated']).toBe(true);
  });

  it('skips binary bodies', async () => {
    appResponseHeaders = () => ({ 'content-type': 'application/octet-stream' });
    appResponseBody = () => new Uint8Array([1, 2, 3]);
    start({ httpErrors: { targets: [/\/api\//], captureResponseBody: true } });
    await fetch('/api/file/status/500');
    await settle();
    expect(events().map((event) => event.contexts?.['response'])).toEqual([{ status_code: 500 }]);
  });
});

describe('the trace of the page', () => {
  const TRACE = /^([0-9a-f]{32})-([0-9a-f]{16})$/;
  const traces = (): (string | null)[] =>
    appRequests.map((request) => request.headers.get('sentry-trace'));
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flush();
  };

  it('sends sentry-trace to same-origin requests with a new span each, without the replay, and links the events', async () => {
    start({ httpErrors: { targets: [/\/api\//] } });
    await fetch('/api/orders');
    await fetch('/api/orders/status/500');
    await fetch('https://backend.test/orders');
    await fetch('/api/own', { headers: { 'sentry-trace': 'mine' } });
    captureMessage('later');
    await settle();
    const [first, second, crossOrigin, own] = traces();
    const [, traceId, firstSpan] = TRACE.exec(first ?? '') ?? [];
    const [, secondTrace, secondSpan] = TRACE.exec(second ?? '') ?? [];
    expect(traceId).toBeDefined();
    expect(secondTrace).toBe(traceId);
    expect(secondSpan).not.toBe(firstSpan);
    expect([crossOrigin, own]).toEqual([null, 'mine']);
    const httpEvent = events().find((event) => event.exception !== undefined);
    const message = events().find((event) => event.message === 'later');
    expect(httpEvent?.contexts?.['trace']).toEqual({ trace_id: traceId, span_id: secondSpan });
    expect(message?.contexts?.['trace']).toEqual({
      trace_id: traceId,
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
  });

  it('sends it cross-origin only to tracePropagationTargets', async () => {
    start({ tracePropagationTargets: ['https://backend.test/', /\/\/api\.shop\.test\//] });
    await fetch('https://backend.test/orders');
    await fetch('https://api.shop.test/cart');
    await fetch('https://cdn.shop.test/app.js');
    const [backend, api, cdn] = traces();
    expect(backend).toMatch(TRACE);
    expect(api).toMatch(TRACE);
    expect(cdn).toBeNull();
  });

  it('starts a new trace on each client-side navigation', async () => {
    start();
    captureMessage('before');
    const before = location.href;
    history.pushState({}, '', '#next-page');
    captureMessage('after');
    await fetch('/api/after');
    await flush();
    history.replaceState({}, '', before);
    const [first, second] = events().map((event) => event.contexts?.['trace']?.['trace_id']);
    expect(first).not.toBe(second);
    expect(traces()[0]?.startsWith(String(second))).toBe(true);
  });
});

describe('release health sessions', () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const sessions = (): Json[] =>
    sent.flatMap((s) =>
      s.envelope.items
        .filter((item) => item.header['type'] === 'session')
        .map((item) => JSON.parse(new TextDecoder().decode(item.payload)) as Json),
    );

  it('sends one session per page load, counted once by init, with the user and release', async () => {
    start({ initialScope: { user: { id: 'u-7' } } });
    await flush();
    const [session, ...rest] = sessions();
    expect(rest).toEqual([]);
    expect(session).toMatchObject({
      init: true,
      status: 'ok',
      errors: 0,
      did: 'u-7',
      attrs: { release: 'shop@2.0.0', environment: 'staging' },
    });
    expect(String(session?.['sid'])).toMatch(UUID_V4);
    expect(Date.parse(String(session?.['started']))).not.toBeNaN();
  });

  it('sends one errored update for the first handled error only', async () => {
    start();
    captureException(new Error('first'));
    captureException(new Error('second'));
    await flush();
    expect(sessions().map((s) => [s['init'], s['status'], s['errors']])).toEqual([
      [true, 'ok', 0],
      [false, 'ok', 1],
    ]);
  });

  it('sends a crashed update for an unhandled error', async () => {
    start();
    const error = new Error('uncaught');
    window.dispatchEvent(
      new ErrorEvent('error', { error, message: error.message, cancelable: true }),
    );
    await flush();
    expect(sessions().map((s) => [s['init'], s['status'], s['errors']])).toEqual([
      [true, 'ok', 0],
      [false, 'crashed', 1],
    ]);
    expect(sessions()[1]?.['sid']).toBe(sessions()[0]?.['sid']);
  });

  it('starts a new session with a new sid on a history navigation', async () => {
    start();
    const before = location.href;
    history.pushState({}, '', '#session-step-2');
    await flush();
    history.replaceState({}, '', before);
    await flush();
    const started = sessions().filter((s) => s['init'] === true);
    expect(started.length).toBeGreaterThanOrEqual(2);
    expect(new Set(started.map((s) => s['sid'])).size).toBe(started.length);
  });

  it('sends no sessions when autoSessionTracking is false', async () => {
    start({ autoSessionTracking: false });
    captureException(new Error('still an event'));
    await flush();
    expect(sessions()).toEqual([]);
    expect(events()).toHaveLength(1);
  });

  it('sends no sessions without a release', async () => {
    init({ dsn: DSN });
    captureException(new Error('no release'));
    await flush();
    expect(sessions()).toEqual([]);
    expect(events()).toHaveLength(1);
  });
});

describe('where sentry-trace is never sent', () => {
  const TRACE = /^[0-9a-f]{32}-[0-9a-f]{16}$/;
  const traces = (): (string | null)[] =>
    appRequests.map((request) => request.headers.get('sentry-trace'));

  it('skips cross-origin httpErrors targets, Request objects and userinfo look-alikes, keeping same-origin', async () => {
    start({ httpErrors: { targets: ['https://backend.test/', /\/api\//] } });
    await fetch('https://backend.test/orders');
    await fetch(`${location.protocol}//${location.host}@evil.test/x`);
    await fetch(new Request('https://backend.test/req'));
    await fetch('/api/same');
    const [backend, lookalike, request, same] = traces();
    expect([backend, lookalike, request]).toEqual([null, null, null]);
    expect(same).toMatch(TRACE);
  });

  it('skips cross-origin XHR without a target, and sets it once on same-origin XHR', async () => {
    const seen: { url: string; name: string }[] = [];
    const proto = XMLHttpRequest.prototype;
    const open = Reflect.get(proto, 'open') as (...args: unknown[]) => void;
    const setRequestHeader = Reflect.get(proto, 'setRequestHeader') as (...args: unknown[]) => void;
    const urls = new WeakMap<XMLHttpRequest, string>();
    Reflect.set(proto, 'open', function (this: XMLHttpRequest, ...args: unknown[]) {
      urls.set(this, String(args[1]));
      open.apply(this, args);
    });
    Reflect.set(proto, 'setRequestHeader', function (this: XMLHttpRequest, ...args: unknown[]) {
      seen.push({ url: urls.get(this) ?? '', name: String(args[0]).toLowerCase() });
      setRequestHeader.apply(this, args);
    });
    try {
      start();
      const cross = new XMLHttpRequest();
      cross.open('GET', 'https://backend.test/x');
      cross.send();
      const same = new XMLHttpRequest();
      same.open('GET', '/same-origin-xhr');
      same.send();
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      Reflect.set(proto, 'open', open);
      Reflect.set(proto, 'setRequestHeader', setRequestHeader);
    }
    expect(seen.filter((entry) => entry.name === 'sentry-trace').map((entry) => entry.url)).toEqual(
      ['/same-origin-xhr'],
    );
  });
});

describe('the event of a failed request', () => {
  it('templates every id segment of the path, without query or fragment', async () => {
    start();
    captureHttpError({
      url: 'https://api.test/orders/12345/items/550e8400-e29b-41d4-a716-446655440000/f00dfeed/ab12cd34ef56gh78ij?token=abc#frag',
      method: 'post',
      status: 500,
    });
    await flush();
    const [event] = events();
    const path = '/orders/{id}/items/{id}/{id}/{id}';
    expect(event?.exception?.values[0]?.value).toBe(`POST ${path} → 500`);
    expect(event?.transaction).toBe(`POST ${path}`);
    expect(event?.fingerprint).toEqual(['{{ default }}', 'POST', path, '500']);
    expect(event?.contexts?.['response']).toEqual({ status_code: 500 });
  });

  it('never sends a 401 or 404 with captureResponseBody on, whatever the statuses asked for', async () => {
    appResponseHeaders = () => ({ 'content-type': 'application/json' });
    appResponseBody = () => '{"error":"nope"}';
    start({
      httpErrors: { targets: [/\/api\//], statuses: [[400, 599]], captureResponseBody: true },
    });
    await fetch('/api/x/status/404');
    await fetch('/api/x/status/401');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flush();
    expect(events()).toEqual([]);
  });
});
