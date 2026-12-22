import { SHARED_CAPTURE_KEY, attachSharedCapture, redactString } from '@probara/vis-capture';
import * as replayEntry from '@probara/vis-capture/replay';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addBreadcrumb,
  browserTracingIntegration,
  captureException,
  captureFeedback,
  captureMessage,
  close,
  flush,
  getReplay,
  init,
  logger,
  openFeedback,
  replayCanvasIntegration,
  replayIntegration,
  setTag,
  setUser,
  startSpan,
  type BrowserOptions,
  type ProbaraEvent,
  type ReplayOptions,
} from '../index.js';
import { replayWorkerSource } from './compression.js';

type Json = Record<string, unknown>;
interface Segment {
  header: Json;
  event: Json;
  itemHeader: Json;
  line: string;
  firstByte: number;
  events: RecordedEvent[];
  keepalive: boolean;
}
interface RecordedEvent {
  type: number;
  timestamp: number;
  data: Json;
}

const originalFetch = globalThis.fetch;
const originalUrl = location.href;
const shownUrl = redactString(originalUrl);
let segments: Segment[] = [];
let sentEvents: ProbaraEvent[] = [];
let feedbacks: ProbaraEvent[] = [];
let logs: Json[] = [];
let reading: Promise<void>[] = [];
let ingest: (types: string[]) => Response = () => Response.json({});
let answer: (url: string) => Response = () => new Response('{}');

async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Response(stream).text();
}

const text = new TextDecoder();

async function receive(body: Uint8Array<ArrayBuffer>, keepalive: boolean): Promise<void> {
  const lineAt = (offset: number): [string, number] => {
    const end = body.indexOf(10, offset);
    const to = end === -1 ? body.length : end;
    return [text.decode(body.subarray(offset, to)), to + 1];
  };
  const [first, start] = lineAt(0);
  const header = JSON.parse(first) as Json;
  const items: { head: Json; payload: Uint8Array<ArrayBuffer> }[] = [];
  for (let offset = start; offset < body.length;) {
    const [line, from] = lineAt(offset);
    const head = JSON.parse(line) as Json;
    const length = head['length'] as number;
    items.push({ head, payload: body.slice(from, from + length) });
    offset = from + length + 1;
  }
  const json = (type: string): Json[] =>
    items
      .filter(({ head }) => head['type'] === type)
      .map(({ payload }) => JSON.parse(text.decode(payload)) as Json);
  sentEvents.push(...(json('event') as ProbaraEvent[]));
  feedbacks.push(...(json('feedback') as ProbaraEvent[]));
  logs.push(...json('log').flatMap((item) => item['items'] as Json[]));
  const [event] = json('replay_event');
  const recording = items.find(({ head }) => head['type'] === 'replay_recording');
  if (event === undefined || recording === undefined) return;
  const { payload } = recording;
  const end = payload.indexOf(10);
  const rest = payload.slice(end + 1);
  const segment: Segment = {
    header,
    event,
    itemHeader: recording.head,
    line: text.decode(payload.subarray(0, end)),
    firstByte: rest[0] ?? 0,
    events: [],
    keepalive,
  };
  segments.push(segment);
  const plain = segment.firstByte === 0x5b ? text.decode(rest) : await inflate(rest);
  segment.events = JSON.parse(plain) as RecordedEvent[];
}

beforeEach(() => {
  segments = [];
  sentEvents = [];
  feedbacks = [];
  logs = [];
  reading = [];
  ingest = () => Response.json({});
  answer = () => new Response('{}');
  globalThis.fetch = (input: RequestInfo | URL, given: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href).href;
    if (!url.startsWith('https://ingest.probara.test/')) return Promise.resolve(answer(url));
    const body = given.body as Uint8Array<ArrayBuffer>;
    reading.push(receive(body, given.keepalive === true));
    const types = [...text.decode(body).matchAll(/"type":"(replay_event|event)"/g)];
    return Promise.resolve(ingest(types.map(([, type]) => type ?? '')));
  };
});

afterEach(async () => {
  vi.useRealTimers();
  await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, '', originalUrl);
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
  document.body.replaceChildren();
});

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function start(
  replay: ReplayOptions = {},
  options: Partial<BrowserOptions> & { more?: ReturnType<typeof browserTracingIntegration>[] } = {},
): Promise<void> {
  const { more = [], ...rest } = options;
  init({
    dsn: 'https://pek_browser@ingest.probara.test/',
    autoSessionTracking: false,
    release: 'shop@2.0.0',
    environment: 'staging',
    dist: '7',
    replaysSessionSampleRate: 1,
    integrations: [
      replayIntegration({ minReplayDuration: 0, flushMinDelay: 60_000, ...replay }),
      ...more,
    ],
    ...rest,
  });
  await flush();
}

async function sendNow(): Promise<Segment> {
  await getReplay()?.flush();
  return last();
}

async function last(): Promise<Segment> {
  await flush();
  await Promise.all(reading);
  const segment = segments.at(-1);
  if (segment === undefined) throw new Error('no segment was sent');
  return segment;
}

async function until(done: () => boolean, ms = 4000): Promise<void> {
  const end = performance.now() + ms;
  while (!done()) {
    if (performance.now() > end) throw new Error('it never happened');
    await wait(10);
  }
}

function put(html: string): HTMLElement {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  document.body.append(holder);
  return holder;
}

const custom = (segment: Segment, tag: string): Json[] =>
  segment.events
    .filter(({ type, data }) => type === 5 && data['tag'] === tag)
    .map(({ data }) => data['payload'] as Json);
const crumbs = (segment: Segment, category: string): Json[] =>
  custom(segment, 'breadcrumb').filter((crumb) => crumb['category'] === category);
const spans = (segment: Segment, op: string): Json[] =>
  custom(segment, 'performanceSpan').filter((span) => span['op'] === op);
const dataOf = (entry: Json | undefined): Json => entry?.['data'] as Json;
const types = (segment: Segment | undefined): number[] =>
  segment?.events.map(({ type }) => type) ?? [];
const taggedReplay = (event: ProbaraEvent | undefined): unknown => event?.contexts?.['replay'];

describe('the envelope of a segment', () => {
  it('sends the event and the zlib recording under the id of the replay, from a full snapshot', async () => {
    await start();
    setUser({ id: 'user-7' });
    setTag('plan', 'pro');
    const segment = await sendNow();
    const id = getReplay()?.getReplayId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(segment.header['event_id']).toBe(id);
    expect(segment.line).toBe('{"segment_id":0}');
    expect(segment.firstByte).toBe(0x78);
    expect(segment.itemHeader).toMatchObject({ type: 'replay_recording' });
    expect(segment.event).toMatchObject({
      type: 'replay_event',
      replay_id: id,
      event_id: id,
      segment_id: 0,
      replay_type: 'session',
      error_ids: [],
      trace_ids: [],
      release: 'shop@2.0.0',
      environment: 'staging',
      dist: '7',
      platform: 'javascript',
      user: { id: 'user-7' },
      tags: { plan: 'pro' },
      request: { url: shownUrl, headers: { 'User-Agent': navigator.userAgent } },
    });
    expect(segment.event['urls']).toEqual([shownUrl]);
    const started = segment.event['replay_start_timestamp'] as number;
    expect(started).toBeLessThanOrEqual(segment.event['timestamp'] as number);
    expect(types(segment)).toEqual(expect.arrayContaining([4, 2, 5]));
    expect(custom(segment, 'options')).toEqual([
      expect.objectContaining({
        sessionSampleRate: 1,
        errorSampleRate: 0,
        maskAllText: true,
        maskAllInputs: true,
        blockAllMedia: true,
        useCompression: true,
        shouldRecordCanvas: false,
        networkDetailHasUrls: false,
        networkCaptureBodies: true,
      }),
    ]);
    const [memory] = spans(segment, 'memory');
    expect(dataOf(memory)['memory']).toHaveProperty('usedJSHeapSize');
  });

  it('sends a next segment some seconds after what it recorded, without another snapshot nor options', async () => {
    await start({ flushMinDelay: 100 });
    await until(() => segments.length === 1);
    put('<p>more</p>');
    await until(() => segments.length === 2);
    const segment = await last();
    expect(segment.line).toBe('{"segment_id":1}');
    expect(types(segment)).not.toContain(2);
    expect(types(segment)).toContain(3);
    expect(custom(segment, 'options')).toEqual([]);
  });

  it('waits for the least duration of a replay before sending it', async () => {
    await start({ flushMinDelay: 30, minReplayDuration: 50_000 }, {});
    sessionStorage.clear();
    await wait(200);
    expect(segments).toEqual([]);
  });

  it('sends the array as it is, without compression or when the worker cannot run', async () => {
    await start({ useCompression: false });
    expect((await sendNow()).firstByte).toBe(0x5b);
    await close();
    vi.spyOn(globalThis, 'Worker').mockImplementation(() => {
      throw new Error('refused by the policy of the page');
    });
    await start();
    const segment = await sendNow();
    expect(segment.firstByte).toBe(0x5b);
    expect(types(segment)).toContain(2);
  });

  it('compresses in the worker of workerUrl', async () => {
    const workerUrl = URL.createObjectURL(
      new Blob([replayWorkerSource()], { type: 'text/javascript' }),
    );
    const Original = globalThis.Worker;
    const urls: string[] = [];
    vi.spyOn(globalThis, 'Worker').mockImplementation(function (url) {
      urls.push(String(url));
      return new Original(url);
    });
    await start({ workerUrl });
    expect((await sendNow()).firstByte).toBe(0x78);
    expect(urls).toEqual([workerUrl]);
  });

  it('sends what it holds as the page is hidden, at once and uncompressed', async () => {
    await start();
    await sendNow();
    put('<p>before leaving</p>');
    await wait(20);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(segments).toHaveLength(2);
    const segment = await last();
    expect(segment.firstByte).toBe(0x5b);
    expect(segment.keepalive).toBe(true);
    expect(types(segment)).toContain(3);
  });

  it('stops for good once the server refuses a segment', async () => {
    await start();
    ingest = (sent) => new Response('{}', { status: sent.includes('replay_event') ? 429 : 200 });
    await sendNow();
    expect(getReplay()?.getRecordingMode()).toBeUndefined();
    put('<p>after</p>');
    await wait(20);
    captureMessage('later');
    await flush();
    expect(segments).toHaveLength(1);
    expect(taggedReplay(sentEvents.at(-1))).toBeUndefined();
  });
});

describe('when a page is recorded', () => {
  it('records nothing without a rate, saying so', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    init({
      dsn: 'https://pek_browser@ingest.probara.test/',
      debug: true,
      integrations: [replayIntegration()],
    });
    await flush();
    expect(getReplay()?.getRecordingMode()).toBeUndefined();
    expect(warned.mock.calls.flat().join(' ')).toContain('replaysSessionSampleRate');
  });

  it('holds what led to an error, sends it with the error, then goes on as one replay', async () => {
    await start({}, { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 1 });
    expect(getReplay()?.getRecordingMode()).toBe('buffer');
    expect(getReplay()?.getReplayId(true)).toBeUndefined();
    const id = getReplay()?.getReplayId();
    put('<p>before the error</p>');
    await wait(20);
    logger.info('while buffering');
    captureMessage('not an error');
    await flush();
    expect(segments).toEqual([]);
    expect(taggedReplay(sentEvents[0])).toBeUndefined();

    const eventId = captureException(new Error('checkout failed'));
    await flush();
    const segment = await last();
    expect(taggedReplay(sentEvents[1])).toEqual({ replay_id: id });
    expect(segment.event).toMatchObject({
      replay_id: id,
      replay_type: 'buffer',
      segment_id: 0,
      error_ids: [eventId],
    });
    expect(types(segment)).toEqual(expect.arrayContaining([2, 3]));
    expect(getReplay()?.getRecordingMode()).toBe('session');

    put('<p>after the error</p>');
    await wait(20);
    const next = await sendNow();
    expect(next.event).toMatchObject({ replay_id: id, replay_type: 'buffer', segment_id: 1 });
    expect(
      logs.map((log) => (log['attributes'] as Record<string, Json>)['sentry.replay_id']?.['value']),
    ).toEqual([id]);
  });

  it('leaves an error out of the buffer when beforeErrorSampling or the rate says so', async () => {
    await start(
      { beforeErrorSampling: (event) => event.exception?.values[0]?.value !== 'noise' },
      { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 1 },
    );
    captureException(new Error('noise'));
    await flush();
    expect(taggedReplay(sentEvents[0])).toBeUndefined();
    expect(segments).toEqual([]);
    await close();
    sessionStorage.clear();
    vi.spyOn(Math, 'random').mockReturnValue(0.4);
    await start({}, { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 0.5 });
    vi.mocked(Math.random).mockReturnValue(0.6);
    captureException(new Error('not drawn'));
    await flush();
    expect(taggedReplay(sentEvents[1])).toBeUndefined();
    expect(segments).toEqual([]);
  });

  it('goes on with the replay of the tab after a reload, unless it is not sticky', async () => {
    await start();
    const id = getReplay()?.getReplayId();
    await sendNow();
    await close();
    const before = segments.length;
    await start();
    expect(getReplay()?.getReplayId()).toBe(id);
    const segment = await sendNow();
    expect(segment.event['segment_id']).toBe(before);
    expect(types(segment)).toContain(2);
    await close();
    await start({ stickySession: false });
    expect(getReplay()?.getReplayId()).not.toBe(id);
  });

  it('keeps the choice not to record for the rest of the session', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.9);
    await start({}, { replaysSessionSampleRate: 0.5 });
    expect(getReplay()?.getRecordingMode()).toBeUndefined();
    await close();
    random.mockReturnValue(0.1);
    await start({}, { replaysSessionSampleRate: 0.5 });
    expect(getReplay()?.getRecordingMode()).toBeUndefined();
  });

  it('pauses after five idle minutes, goes on with the visitor, and starts over after fifteen', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
    await start();
    const button = put('<button>Go</button>').querySelector('button');
    const id = getReplay()?.getReplayId();
    await sendNow();
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1000);
    vi.advanceTimersByTime(2000);
    await last();
    const paused = segments.length;
    put('<p>nobody sees this</p>');
    await wait(20);
    await sendNow();
    expect(segments).toHaveLength(paused);
    button?.click();
    await wait(20);
    const resumed = await sendNow();
    expect(resumed.event['replay_id']).toBe(id);
    expect(types(resumed)).toContain(2);

    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000);
    vi.advanceTimersByTime(2000);
    button?.click();
    await wait(20);
    const fresh = await sendNow();
    expect(fresh.event['replay_id']).not.toBe(id);
    expect(fresh.event['segment_id']).toBe(0);
  });

  it('starts another replay once one reached its longest duration', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
    await start({ maxReplayDuration: 120_000 });
    const id = getReplay()?.getReplayId();
    await sendNow();
    vi.setSystemTime(Date.now() + 121_000);
    vi.advanceTimersByTime(2000);
    await wait(20);
    const next = await sendNow();
    expect(next.event['replay_id']).not.toBe(id);
    expect(next.event['segment_id']).toBe(0);
    expect(types(next)).toContain(2);
  });

  it('starts, sends and stops by code, whatever the rates', async () => {
    await start({}, { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 0 });
    const replay = getReplay();
    expect(replay?.getRecordingMode()).toBeUndefined();
    replay?.startBuffering();
    await flush();
    expect(replay?.getRecordingMode()).toBe('buffer');
    await replay?.flush();
    expect((await last()).event['replay_type']).toBe('buffer');
    expect(replay?.getRecordingMode()).toBe('session');
    const first = replay?.getReplayId();
    put('<p>the end</p>');
    await wait(20);
    await replay?.stop();
    expect((await last()).event).toMatchObject({ replay_id: first, segment_id: 1 });
    expect(replay?.getReplayId()).toBeUndefined();
    replay?.start();
    await flush();
    expect(replay?.getRecordingMode()).toBe('session');
    expect(replay?.getReplayId()).not.toBe(first);
    await replay?.stop({ flush: false });
    await flush();
    expect(segments).toHaveLength(2);
  });

  it('keeps waiting for errors after a flush that does not continue', async () => {
    await start({}, { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 1 });
    const first = getReplay()?.getReplayId();
    await getReplay()?.flush({ continueRecording: false });
    expect((await last()).event).toMatchObject({ replay_id: first, segment_id: 0 });
    expect(getReplay()?.getRecordingMode()).toBe('buffer');
    expect(getReplay()?.getReplayId()).not.toBe(first);
  });
});

describe('what a replay links', () => {
  it('names the errors and traces of each segment, and every error names the replay', async () => {
    await start({}, { tracesSampleRate: 1 });
    const id = getReplay()?.getReplayId();
    let trace = '';
    startSpan({ name: 'checkout' }, (span) => {
      trace = span.spanContext().traceId;
    });
    const eventId = captureException(new Error('declined'));
    await flush();
    const segment = await sendNow();
    expect(taggedReplay(sentEvents[0])).toEqual({ replay_id: id });
    expect(segment.event).toMatchObject({
      error_ids: [eventId],
      trace_ids: [trace],
      segment_names: ['checkout'],
    });
    put('<p>next</p>');
    await wait(20);
    expect((await sendNow()).event).toMatchObject({ error_ids: [], trace_ids: [] });
  });

  it('sends the buffer with a feedback, which names the replay', async () => {
    await start({}, { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 1 });
    const id = getReplay()?.getReplayId();
    const feedbackId = captureFeedback({ message: 'The page froze' });
    const segment = await last();
    expect(feedbacks[0]?.contexts?.['feedback']).toMatchObject({ replay_id: id });
    expect(segment.event['replay_id']).toBe(id);
    expect(dataOf(crumbs(segment, 'sentry.feedback')[0])).toEqual({ feedbackId });
  });

  it('marks when the visitor opened the feedback form', async () => {
    await start();
    openFeedback();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-probara-feedback]')).not.toBeNull();
    });
    expect(crumbs(await sendNow(), 'sentry.feedback.open')).toHaveLength(1);
  });

  it('marks where hydration failed', async () => {
    await start();
    captureException(new Error('Hydration failed because the server HTML did not match'));
    captureException(new Error('Minified React error #418; visit https://react.dev/errors/418'));
    captureException(new Error('anything else'));
    const marks = crumbs(await sendNow(), 'replay.hydrate-error');
    expect(marks.map(dataOf)).toEqual([{ url: shownUrl }, { url: shownUrl }]);
  });

  it('tells onError what failed inside the replay', async () => {
    const onError = vi.fn();
    await start({ mask: ['..'], onError });
    expect(onError).toHaveBeenCalledWith(expect.any(TypeError));
    expect(getReplay()?.getRecordingMode()).toBeUndefined();
  });
});

describe('what never leaves the page', () => {
  const PAGE = `<h1>Ana Torres</h1><p class="public">Welcome</p>
    <input id="name" value="secret name" title="full name"><input type="password" value="hunter22">
    <img alt="face" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><div class="card">4111 1111</div>`;

  it('masks every text and input and blocks media unless told otherwise', async () => {
    put(PAGE);
    await start();
    const json = JSON.stringify((await sendNow()).events);
    for (const secret of [
      'Ana Torres',
      'Welcome',
      'secret name',
      'hunter22',
      'R0lGOD',
      '4111 1111',
    ])
      expect(json).not.toContain(secret);
    expect(json).toContain('*** ******');
  });

  it('shows what the application allows, never a password', async () => {
    put(PAGE);
    await start({
      maskAllText: false,
      maskAllInputs: false,
      blockAllMedia: false,
      mask: ['h1'],
      block: ['.card'],
    });
    const json = JSON.stringify((await sendNow()).events);
    for (const shown of ['Welcome', 'secret name', 'R0lGOD']) expect(json).toContain(shown);
    for (const secret of ['Ana Torres', 'hunter22', '4111 1111'])
      expect(json).not.toContain(secret);
  });

  it('leaves the recording of Probara Vis on the same page as it was', async () => {
    put(PAGE);
    const vis = attachSharedCapture({ replay: replayEntry });
    try {
      await start();
      const json = JSON.stringify((await sendNow()).events);
      expect(json).not.toContain('Welcome');
      expect(JSON.stringify(vis.snapshot()?.events)).toContain('Welcome');
      await getReplay()?.stop();
      put('<p>only for Vis</p>');
      await wait(20);
      expect(JSON.stringify(vis.snapshot()?.events)).toContain('only for Vis');
    } finally {
      vis.release();
    }
  });
});

describe('the clicks of a replay', () => {
  it('tells a dead click and a rage click from one that did something', async () => {
    await start({ slowClickTimeout: 700 });
    const page = put(
      `<button id="add">Add</button><button id="pay" data-testid="pay">Pay now</button>
       <button class="apply">Apply</button><button class="quiet">Quiet</button><div id="plain">x</div>`,
    );
    const press = (selector: string): void => page.querySelector<HTMLElement>(selector)?.click();
    page.querySelector('#add')?.addEventListener('click', () => put('<p>added</p>'));
    await wait(20);
    press('#add');
    press('#add');
    await wait(50);
    press('#plain');
    press('#pay');
    for (let turn = 0; turn < 6; turn += 1) press('.apply');
    await wait(2100);
    const segment = await sendNow();
    expect(crumbs(segment, 'ui.click').map((crumb) => dataOf(crumb)['nodeId'])).toHaveLength(4);
    const slow = crumbs(segment, 'ui.slowClickDetected');
    expect(slow.map((crumb) => dataOf(crumb)['clickCount'])).toEqual([1, 6]);
    expect(slow[0]).toMatchObject({
      message: '#pay',
      data: {
        endReason: 'timeout',
        timeAfterClickMs: 700,
        url: shownUrl,
        node: { tagName: 'button', textContent: '*** ***', attributes: { testId: 'pay' } },
      },
    });
    const clicks = segment.events.filter(
      ({ data }) => (data['payload'] as Json | undefined)?.['category'] === 'ui.slowClickDetected',
    );
    expect(clicks[0]?.timestamp).toBe(
      Math.round(((slow[0]?.['timestamp'] as number | undefined) ?? 0) * 1000),
    );
    expect(crumbs(segment, 'ui.multiClick').map((crumb) => dataOf(crumb)['clickCount'])).toEqual([
      2,
    ]);
  });

  it('names the component of what was clicked, as the build annotated it', async () => {
    await start({ slowClickTimeout: 300 });
    const page = put(
      `<div data-sentry-component="Cart"><button id="pay">Pay</button>
       <button id="own" data-sentry-component="PayButton">Pay</button></div><button id="bare">x</button>`,
    );
    await wait(20);
    for (const id of ['pay', 'own', 'bare']) page.querySelector<HTMLElement>(`#${id}`)?.click();
    await wait(20);
    const attributes = crumbs(await sendNow(), 'ui.click').map(
      (crumb) => (dataOf(crumb)['node'] as { attributes: Json }).attributes,
    );
    expect(attributes).toEqual([
      { id: 'pay', 'data-sentry-component': 'Cart' },
      { id: 'own', 'data-sentry-component': 'PayButton' },
      { id: 'bare' },
    ]);
  });

  it('leaves out links that open elsewhere, and slowClickIgnoreSelectors', async () => {
    await start({ slowClickTimeout: 300, slowClickIgnoreSelectors: ['.print'] });
    const page = put(
      `<a download href="#a">1</a><a target="_blank" href="#b">2</a><button class="print">3</button>
       <input type="text"><input type="button" value="4">`,
    );
    page.addEventListener('click', (event) => {
      event.preventDefault();
    });
    await wait(20);
    for (const element of page.querySelectorAll<HTMLElement>('a, button, input')) element.click();
    await wait(1500);
    const slow = crumbs(await sendNow(), 'ui.slowClickDetected');
    expect(slow.map((crumb) => (dataOf(crumb)['node'] as Json)['tagName'])).toEqual(['input']);
  });
});

describe('what a replay tells of the page', () => {
  const measured = (kind: string, entries: readonly object[]): void => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        static supportedEntryTypes = [kind];
        constructor(private readonly notify: (list: { getEntries: () => object[] }) => void) {}
        observe(): void {
          for (const entry of entries) this.notify({ getEntries: () => [entry] });
        }
        takeRecords(): object[] {
          return [];
        }
        disconnect(): void {
          this.takeRecords();
        }
      },
    );
  };

  it('has the console, requests, navigations and breadcrumbs of the app', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await start({}, { tracesSampleRate: 0 });
    console.error('cart total mismatch', { total: 3 });
    console.log('ready');
    console.info('x'.repeat(6000));
    answer = () => new Response('{"error":"missing"}', { status: 404 });
    await fetch('/api/missing');
    await until(() => performance.getEntriesByType('resource').length >= 0);
    history.pushState({}, '', '/checkout?step=2');
    addBreadcrumb({ category: 'cart', message: 'coupon applied', data: { code: 'A' } });
    await wait(50);
    const segment = await sendNow();
    const lines = crumbs(segment, 'console');
    expect(lines.map((line) => line['level'])).toEqual(['error', 'log', 'info']);
    expect(lines[0]).toMatchObject({ type: 'default', data: { logger: 'console' } });
    expect(String(lines[0]?.['message'])).toContain('cart total mismatch');
    expect(String((dataOf(lines[2])['arguments'] as string[])[0]).length).toBeLessThan(5100);
    const [request] = spans(segment, 'resource.fetch');
    expect(request?.['description']).toBe(new URL('/api/missing', location.href).href);
    expect(dataOf(request)).toMatchObject({
      method: 'GET',
      statusCode: 404,
      request: { headers: {}, _meta: { warnings: ['URL_SKIPPED'] } },
      response: { headers: {}, _meta: { warnings: ['URL_SKIPPED'] } },
    });
    const url = new URL('/checkout?step=2', location.href).href;
    expect(dataOf(crumbs(segment, 'navigation')[0])).toMatchObject({ to: url });
    expect(spans(segment, 'navigation.push')[0]?.['description']).toBe(url);
    expect(segment.event['urls']).toEqual([shownUrl, url]);
    expect(crumbs(segment, 'cart')[0]).toMatchObject({
      message: 'coupon applied',
      data: { code: 'A' },
    });
  });

  it('has headers and bodies only of the URLs allowed', async () => {
    await start({
      networkDetailAllowUrls: ['/api/'],
      networkDetailDenyUrls: [/private/],
      networkRequestHeaders: ['X-Order'],
      networkResponseHeaders: ['X-Region'],
    });
    answer = () =>
      new Response('{"ok":true}', {
        status: 201,
        headers: { 'content-type': 'application/json', 'x-region': 'eu', 'x-other': '1' },
      });
    const call = (url: string): Promise<Response> =>
      fetch(url, {
        method: 'POST',
        body: '{"sku":"A-1"}',
        headers: { 'x-order': '9', 'x-b': '1' },
      });
    await call('/api/orders');
    await call('/api/private');
    await call('/other');
    await wait(100);
    const requests = spans(await sendNow(), 'resource.fetch');
    const [allowed, denied, other] = ['/api/orders', '/api/private', '/other'].map((path) =>
      dataOf(requests.find((span) => String(span['description']).endsWith(path))),
    );
    expect(allowed).toMatchObject({
      request: { headers: { 'x-order': '9' }, body: { sku: 'A-1' } },
      response: {
        headers: { 'content-type': 'application/json', 'x-region': 'eu' },
        body: { ok: true },
      },
    });
    expect(JSON.stringify(allowed)).not.toMatch(/x-b|x-other/);
    for (const skipped of [denied, other]) {
      expect(skipped).toMatchObject({ request: { headers: {} }, response: { headers: {} } });
      expect(JSON.stringify(skipped)).not.toMatch(/A-1|"ok"/);
    }
  });

  it('has how the page loaded and painted, and its web vitals once it is hidden', async () => {
    put('<h1>Painted</h1>');
    await wait(100);
    await start();
    await wait(50);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    const segment = await last();
    expect(spans(segment, 'navigation.navigate')).toHaveLength(1);
    expect(spans(segment, 'paint').map((span) => span['description'])).toContain(
      'first-contentful-paint',
    );
    expect(spans(segment, 'resource.script').length).toBeGreaterThan(0);
    const vitals = spans(segment, 'web-vital');
    expect(vitals.map((span) => span['description'])).toContain('cumulative-layout-shift');
    for (const vital of vitals) {
      expect(dataOf(vital)).toMatchObject({
        value: expect.any(Number) as number,
        rating: expect.stringMatching(/^(good|needs-improvement|poor)$/) as string,
        nodeIds: expect.any(Array) as number[],
      });
    }
  });

  it('tells how the page loaded once, though the SDK started before it had', async () => {
    const load = { name: originalUrl, type: 'navigate', startTime: 0, duration: 90 };
    measured('navigation', [
      { ...load, loadEventEnd: 0 },
      { ...load, loadEventEnd: 90 },
    ]);
    await start();
    const loads = spans(await sendNow(), 'navigation.navigate');
    expect(loads.map((span) => dataOf(span)['loadEventEnd'])).toEqual([90]);
  });

  it('leaves the load of its own worker out', async () => {
    const script = { initiatorType: 'other', startTime: 10, duration: 5 };
    measured('resource', [
      { ...script, name: new URL('/replay-worker.js', location.href).href },
      { ...script, name: new URL('/app-worker.js', location.href).href },
    ]);
    await start({ workerUrl: '/replay-worker.js' });
    const loads = spans(await sendNow(), 'resource.other');
    expect(loads.map(({ description }) => String(description))).toEqual([
      expect.stringMatching(/app-worker\.js$/),
    ]);
  });

  it('lets beforeAddRecordingEvent change or drop what the SDK adds, never the snapshots', async () => {
    const seen = new Set<number>();
    await start({
      beforeAddRecordingEvent(event) {
        seen.add(event.type);
        const payload = event.data.payload as Json;
        if (payload['category'] === 'drop') return null;
        if (payload['category'] === 'change') payload['message'] = 'changed';
        return event;
      },
    });
    addBreadcrumb({ category: 'drop', message: 'secret' });
    addBreadcrumb({ category: 'change', message: 'secret' });
    const segment = await sendNow();
    expect(crumbs(segment, 'drop')).toEqual([]);
    expect(crumbs(segment, 'change')[0]?.['message']).toBe('changed');
    expect([...seen]).toEqual([5]);
    expect(types(segment)).toContain(2);
  });

  it('stops adding events past 300 in 5 seconds, saying so once', async () => {
    await start();
    for (let index = 0; index < 400; index += 1) addBreadcrumb({ category: 'loop' });
    const segment = await sendNow();
    expect(crumbs(segment, 'loop').length).toBeLessThanOrEqual(300);
    expect(crumbs(segment, 'replay.throttled')).toHaveLength(1);
  });

  it('marks a large change of the page, and stops at one too large', async () => {
    await start({ mutationBreadcrumbLimit: 20, mutationLimit: 200 });
    const change = async (count: number): Promise<void> => {
      for (let index = 0; index < count; index += 1) document.body.append('x');
      await wait(30);
    };
    await change(30);
    const segment = await sendNow();
    expect(dataOf(crumbs(segment, 'replay.mutations')[0])).toEqual({ count: 30, limit: false });
    await change(250);
    const end = await last();
    expect(dataOf(crumbs(end, 'replay.mutations')[0])).toEqual({ count: 250, limit: true });
    expect(getReplay()?.getRecordingMode()).toBeUndefined();
  });
});

describe('the canvas of a replay', () => {
  const draw = (color: string): HTMLCanvasElement => {
    const canvas = document.querySelector('canvas') ?? document.createElement('canvas');
    canvas.width = 2000;
    canvas.height = 1000;
    document.body.append(canvas);
    const context = canvas.getContext('2d');
    if (context !== null) {
      context.fillStyle = color;
      context.fillRect(0, 0, 2000, 1000);
    }
    return canvas;
  };
  const frames = (segment: Segment): Json[] =>
    segment.events.filter(({ data }) => data['source'] === 9).map(({ data }) => data);

  it('samples each canvas that changed, as images no larger than the limit', async () => {
    draw('red');
    await start({}, { more: [replayCanvasIntegration({ quality: 'high' })] });
    await wait(900);
    draw('blue');
    await wait(500);
    const segment = await sendNow();
    expect(custom(segment, 'options')[0]?.['shouldRecordCanvas']).toBe(true);
    const drawn = frames(segment);
    expect(drawn).toHaveLength(2);
    const commands = drawn[0]?.['commands'] as { property: string; args: unknown[] }[];
    expect(commands.map(({ property }) => property)).toEqual(['clearRect', 'drawImage']);
    expect(commands[1]?.args.slice(1)).toEqual([0, 0, 2000, 1000]);
    expect(JSON.stringify(commands[1]?.args[0])).toContain('image/webp');
  });

  it('takes a canvas only when asked with enableManualSnapshot, and never a blocked one', async () => {
    const canvas = draw('red');
    const integration = replayCanvasIntegration({ enableManualSnapshot: true });
    await start({}, { more: [integration] });
    await wait(700);
    expect(frames(await sendNow())).toEqual([]);
    await integration.snapshot(canvas);
    expect(frames(await sendNow())).toHaveLength(1);
    await close();
    sessionStorage.clear();
    await start({ block: ['canvas'] }, { more: [integration] });
    await integration.snapshot(canvas);
    expect(frames(await sendNow())).toEqual([]);
  });
});
