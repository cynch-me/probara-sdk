import { describe, expect, it, vi } from 'vitest';
import { describeError, matchesUrl, propagateHeader, replaceProperty } from './network.js';

describe('matchesUrl', () => {
  it('matches a string as a prefix and a RegExp anywhere, a global one included each time', () => {
    const patterns = ['https://api.probara.net/', /\/upload\//g];
    expect(matchesUrl('https://api.probara.net/v1/vises', patterns)).toBe(true);
    expect(matchesUrl('https://cdn.test/upload/1', patterns)).toBe(true);
    expect(matchesUrl('https://cdn.test/upload/2', patterns)).toBe(true);
    expect(matchesUrl('https://shop.test/api.probara.net/', patterns)).toBe(false);
  });
});

describe('replaceProperty', () => {
  it('puts back an own property, or removes the one it added over an inherited one', () => {
    const proto = { send: () => 'proto' };
    const object = Object.create(proto) as { send: () => string; own?: () => string };
    const own = () => 'own';
    object.own = own;
    const restoreSend = replaceProperty(object, 'send', () => 'wrapped');
    const restoreOwn = replaceProperty(object, 'own', () => 'wrapped');
    expect([object.send(), object.own()]).toEqual(['wrapped', 'wrapped']);
    restoreSend();
    restoreOwn();
    expect(Object.prototype.hasOwnProperty.call(object, 'send')).toBe(false);
    expect(object.send()).toBe('proto');
    expect(object.own).toBe(own);
  });

  it('leaves a value someone set after it in place', () => {
    const object: Record<string, unknown> = { fetch: 'original' };
    const restore = replaceProperty(object, 'fetch', 'ours');
    object['fetch'] = 'theirs';
    restore();
    expect(object['fetch']).toBe('theirs');
  });
});

describe('describeError', () => {
  it('gives the name and message of an error, and the text of anything else', () => {
    expect(describeError(new TypeError('Failed to fetch'))).toBe('TypeError: Failed to fetch');
    expect(describeError({ name: 'AbortError', message: '' })).toBe('AbortError');
    expect(describeError('offline')).toBe('offline');
    expect(
      describeError({
        toString() {
          throw new Error('hostile');
        },
      }),
    ).toBe('Error');
  });
});

describe('propagateHeader', () => {
  const LINKED = 'e'.repeat(32);

  function fakePage() {
    const sent: { url: string; headers: Record<string, string> }[] = [];
    class FakeXhr {
      url = '';
      headers: Record<string, string> = {};
      listeners: (() => void)[] = [];
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader(name: string, value: string) {
        const before = this.headers[name.toLowerCase()];
        this.headers[name.toLowerCase()] = before === undefined ? value : `${before}, ${value}`;
      }
      addEventListener(type: string, listener: () => void) {
        if (type === 'loadend') this.listeners.push(listener);
      }
      /** What a cross-origin response exposes: `/hidden` URLs do not expose the replay header. */
      getAllResponseHeaders() {
        const linked = this.url.includes('/hidden') ? '' : `probara-replay-event: ${LINKED}\r\n`;
        return `content-type: text/plain\r\n${linked}`;
      }
      /** As Chromium does, logs every read of a header the response does not expose. */
      getResponseHeader(name: string) {
        const value = this.getAllResponseHeaders()
          .split('\r\n')
          .find((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`));
        if (value !== undefined) return value.slice(value.indexOf(':') + 1).trim();
        console.error(`Refused to get unsafe header "${name}"`);
        return null;
      }
      send() {
        sent.push({ url: this.url, headers: { ...this.headers } });
        queueMicrotask(() => {
          for (const listener of this.listeners) listener.call(this);
        });
      }
    }
    const originalFetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        input instanceof Request
          ? new Request(input, init)
          : new Request(new URL(String(input), 'https://app.test/page'), init);
      sent.push({ url: request.url, headers: Object.fromEntries(request.headers) });
      return Promise.resolve(new Response('', { headers: { 'probara-replay-event': LINKED } }));
    };
    const target = {
      fetch: originalFetch,
      XMLHttpRequest: FakeXhr as unknown as typeof XMLHttpRequest,
      location: { href: 'https://app.test/page' } as Location,
    };
    const xhr = (url: string, headers: Record<string, string> = {}) => {
      const request = new target.XMLHttpRequest();
      request.open('GET', url);
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      request.send();
    };
    return { sent, target, originalFetch, FakeXhr, xhr };
  }

  it('adds the header to fetch and XHR requests to the targets only, never overwriting one the page set', async () => {
    const page = fakePage();
    let value: string | undefined = 'tab-1';
    const stop = propagateHeader({
      header: 'probara-replay-id',
      value: () => value,
      targets: ['https://api.test/', /\/relative\//],
      ignoreUrls: ['https://api.test/ingest'],
      target: page.target,
    });
    await page.target.fetch('https://api.test/orders', { headers: { accept: 'application/json' } });
    await page.target.fetch(new Request('https://api.test/req', { headers: { 'x-a': '1' } }));
    await page.target.fetch('/relative/path');
    await page.target.fetch('https://other.test/orders');
    await page.target.fetch('https://api.test/ingest?key=k');
    await page.target.fetch('https://api.test/own', { headers: { 'Probara-Replay-Id': 'mine' } });
    page.xhr('https://api.test/xhr');
    page.xhr('https://api.test/xhr-own', { 'probara-replay-id': 'mine' });
    page.xhr('https://other.test/xhr');
    value = undefined;
    await page.target.fetch('https://api.test/off');
    page.xhr('https://api.test/xhr-off');
    stop();
    expect(page.sent.map((request) => [request.url, request.headers['probara-replay-id']])).toEqual(
      [
        ['https://api.test/orders', 'tab-1'],
        ['https://api.test/req', 'tab-1'],
        ['https://app.test/relative/path', 'tab-1'],
        ['https://other.test/orders', undefined],
        ['https://api.test/ingest?key=k', undefined],
        ['https://api.test/own', 'mine'],
        ['https://api.test/xhr', 'tab-1'],
        ['https://api.test/xhr-own', 'mine'],
        ['https://other.test/xhr', undefined],
        ['https://api.test/off', undefined],
        ['https://api.test/xhr-off', undefined],
      ],
    );
    expect(page.sent[0]?.headers['accept']).toBe('application/json');
    expect(page.sent[1]?.headers['x-a']).toBe('1');
  });

  it('appends the headers a function decides from the URL and those of the request', async () => {
    const page = fakePage();
    const seen: [string, string | undefined][] = [];
    const stop = propagateHeader({
      headers: (url, current) => {
        seen.push([url, current('X-Trace')]);
        if (url.includes('/none')) return {};
        if (url.includes('/throws')) throw new Error('callback');
        return current('x-trace') === undefined ? { 'x-trace': 't', baggage: 'b=2' } : {};
      },
      ignoreUrls: ['https://api.test/ingest'],
      target: page.target,
    });
    await page.target.fetch('/plain');
    await page.target.fetch(new Request('https://api.test/req', { headers: { baggage: 'a=1' } }));
    await page.target.fetch('https://api.test/own', { headers: { 'x-trace': 'mine' } });
    await page.target.fetch('https://api.test/none');
    await page.target.fetch('https://api.test/throws');
    await page.target.fetch('https://api.test/ingest');
    page.xhr('https://api.test/xhr', { Baggage: 'a=1' });
    page.xhr('https://api.test/xhr-own', { 'X-Trace': 'mine' });
    stop();
    expect(
      page.sent.map(({ url, headers }) => [url, headers['x-trace'], headers['baggage']]),
    ).toEqual([
      ['https://app.test/plain', 't', 'b=2'],
      ['https://api.test/req', 't', 'a=1, b=2'],
      ['https://api.test/own', 'mine', undefined],
      ['https://api.test/none', undefined, undefined],
      ['https://api.test/throws', undefined, undefined],
      ['https://api.test/ingest', undefined, undefined],
      ['https://api.test/xhr', 't', 'a=1, b=2'],
      ['https://api.test/xhr-own', 'mine', undefined],
    ]);
    expect(seen).toEqual([
      ['https://app.test/plain', undefined],
      ['https://api.test/req', undefined],
      ['https://api.test/own', 'mine'],
      ['https://api.test/none', undefined],
      ['https://api.test/throws', undefined],
      ['https://api.test/xhr', undefined],
      ['https://api.test/xhr-own', 'mine'],
    ]);
  });

  it('hands over the response header of the requests it added the header to', async () => {
    const page = fakePage();
    const answers: [string, string][] = [];
    const stop = propagateHeader({
      header: 'probara-replay-id',
      value: () => 'tab-1',
      targets: ['https://api.test/'],
      responseHeader: 'probara-replay-event',
      onResponseHeader: (answer, url) => answers.push([answer, url]),
      target: page.target,
    });
    await page.target.fetch('https://api.test/fetch');
    await page.target.fetch('https://other.test/fetch');
    page.xhr('https://api.test/xhr');
    page.xhr('https://other.test/xhr');
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop();
    expect(answers).toEqual([
      [LINKED, 'https://api.test/fetch'],
      [LINKED, 'https://api.test/xhr'],
    ]);
  });

  it('reads an XHR response header only when the response exposes it, so the browser logs no refused read', async () => {
    const page = fakePage();
    const refused = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const answers: [string, string][] = [];
    const stop = propagateHeader({
      header: 'probara-replay-id',
      value: () => 'tab-1',
      targets: ['https://api.test/'],
      responseHeader: 'Probara-Replay-Event',
      onResponseHeader: (answer, url) => answers.push([answer, url]),
      target: page.target,
    });
    page.xhr('https://api.test/exposed');
    page.xhr('https://api.test/hidden');
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop();
    const logged = [...refused.mock.calls];
    refused.mockRestore();
    expect(answers).toEqual([[LINKED, 'https://api.test/exposed']]);
    expect(logged).toEqual([]);
  });

  it('leaves the promise of a request it adds nothing to as fetch returned it', async () => {
    const page = fakePage();
    const answer = Promise.resolve(new Response(''));
    page.target.fetch = () => answer;
    const stop = propagateHeader({ headers: () => ({}), target: page.target });
    expect(page.target.fetch('/plain')).toBe(answer);
    stop();
    await answer;
  });

  it('tells how each request it saw start ended, once, whatever the callback does', async () => {
    const page = fakePage();
    const started: unknown[] = [];
    const ends: unknown[][] = [];
    class EndingXhr extends EventTarget {
      status = 0;
      url = '';
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {
        return;
      }
      send() {
        if (this.url.includes('/refused')) throw new TypeError('refused');
        if (this.url.includes('/pending')) return;
        const failure = /error|abort|timeout/.exec(this.url)?.[0];
        this.status = failure === undefined ? 201 : 0;
        if (failure !== undefined) this.dispatchEvent(new Event(failure));
        this.dispatchEvent(new Event('loadend'));
        this.dispatchEvent(new Event('loadend'));
      }
    }
    page.target.XMLHttpRequest = EndingXhr as unknown as typeof XMLHttpRequest;
    const stop = propagateHeader({
      headers: (_url, _current, request) => {
        started.push(request);
        return {};
      },
      onEnd: (request, end) => {
        ends.push([started.indexOf(request), request.kind, request.method, request.url, end]);
        throw new Error('callback');
      },
      ignoreUrls: ['https://api.test/ingest'],
      target: page.target,
    });
    const send = (method: string, ...urls: string[]): void => {
      const xhr = new page.target.XMLHttpRequest();
      for (const url of urls) {
        xhr.open(method, url);
        xhr.send();
      }
    };
    await page.target.fetch('/plain', { method: 'post' });
    await page.target.fetch('https://api.test/ingest');
    send('get', 'https://api.test/ok');
    send('GET', 'https://api.test/error');
    send('GET', 'https://api.test/abort');
    send('GET', 'https://api.test/timeout');
    send('GET', 'https://api.test/pending', 'https://api.test/again');
    expect(() => {
      send('GET', 'https://api.test/refused');
    }).toThrow('refused');
    stop();
    expect(ends).toEqual([
      [0, 'fetch', 'POST', 'https://app.test/plain', { status: 200, error: null }],
      [1, 'xhr', 'GET', 'https://api.test/ok', { status: 201, error: null }],
      [2, 'xhr', 'GET', 'https://api.test/error', { status: null, error: 'Network error' }],
      [3, 'xhr', 'GET', 'https://api.test/abort', { status: null, error: 'Aborted' }],
      [4, 'xhr', 'GET', 'https://api.test/timeout', { status: null, error: 'Timeout' }],
      [5, 'xhr', 'GET', 'https://api.test/pending', { status: null, error: 'Aborted' }],
      [6, 'xhr', 'GET', 'https://api.test/again', { status: 201, error: null }],
      [7, 'xhr', 'GET', 'https://api.test/refused', { status: null, error: 'TypeError: refused' }],
    ]);
  });

  it('returns what a fetch the page replaced returns, whatever it is', async () => {
    const page = fakePage();
    const ends: unknown[] = [];
    const answers = [undefined, Promise.resolve(undefined)];
    page.target.fetch = () => answers.shift() as unknown as Promise<Response>;
    const stop = propagateHeader({
      headers: () => ({}),
      onEnd: (_request, end) => ends.push(end),
      target: page.target,
    });
    expect(page.target.fetch('/nothing')).toBeUndefined();
    await expect(page.target.fetch('/empty')).resolves.toBeUndefined();
    stop();
    expect(ends).toEqual(Array(2).fill({ status: null, error: null }));
  });

  it('puts fetch and XHR back when stopped', () => {
    const page = fakePage();
    const proto = page.FakeXhr.prototype as unknown as Record<string, unknown>;
    const methods = ['open', 'setRequestHeader', 'send'].map((name) => proto[name]);
    const stop = propagateHeader({
      header: 'probara-replay-id',
      value: () => 'tab-1',
      targets: ['https://api.test/'],
      target: page.target,
    });
    expect(page.target.fetch).not.toBe(page.originalFetch);
    stop();
    expect(page.target.fetch).toBe(page.originalFetch);
    expect(['open', 'setRequestHeader', 'send'].map((name) => proto[name])).toEqual(methods);
  });
});
