/**
 * User feedback in a real Chromium page, through the public API: `captureFeedback`, the opt-in
 * feedback widget (its launcher, or any element of the page with `attachFeedbackTo`), the
 * crash-report dialog after an error, and the replay of the session linked to the feedback.
 */
import { SHARED_CAPTURE_KEY, redactString } from '@probara/vis-capture';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  attachFeedbackTo,
  captureException,
  captureFeedback,
  close,
  flush,
  init,
  openFeedback,
  showReportDialog,
  type BrowserOptions,
} from './index.js';

const DSN = 'https://pek_browser@ingest.probara.test/';
const HOST = '[data-probara-feedback]';

interface Item {
  header: Record<string, unknown>;
  payload: Uint8Array;
}

interface Envelope {
  header: Record<string, unknown>;
  items: Item[];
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
  const items: Item[] = [];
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

interface Feedback {
  event_id: string;
  platform: string;
  contexts: { feedback: Record<string, unknown> };
}

const originalFetch = globalThis.fetch;
const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'attachShadow');
const originalAttachShadow = descriptor?.value as (
  this: Element,
  init: ShadowRootInit,
) => ShadowRoot;
let sent: Envelope[] = [];

beforeAll(() => {
  Element.prototype.attachShadow = function attachOpen(init: ShadowRootInit) {
    return originalAttachShadow.call(this, { ...init, mode: 'open' });
  };
});

afterAll(() => {
  if (descriptor !== undefined)
    Object.defineProperty(Element.prototype, 'attachShadow', descriptor);
});

beforeEach(() => {
  sent = [];
  globalThis.fetch = (_input: RequestInfo | URL, requestInit: RequestInit = {}) => {
    const envelope = decode(requestInit.body as Uint8Array);
    sent.push(envelope);
    return Promise.resolve(Response.json({ id: envelope.header['event_id'], replay: 'skip' }));
  };
});

afterEach(async () => {
  await close();
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
  document.querySelectorAll('[data-test-button]').forEach((element) => {
    element.remove();
  });
});

function start(options: Partial<BrowserOptions> = {}): void {
  init({ dsn: DSN, release: 'shop@2.0.0', autoSessionTracking: false, ...options });
}

const feedbackItems = (): Feedback[] =>
  sent.flatMap((envelope) =>
    envelope.items
      .filter((item) => item.header['type'] === 'feedback')
      .map((item) => JSON.parse(new TextDecoder().decode(item.payload)) as Feedback),
  );

async function until<T>(read: () => T | null | undefined, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const roots = (): ShadowRoot[] =>
  [...document.querySelectorAll(HOST)].flatMap((host) =>
    host.shadowRoot === null ? [] : [host.shadowRoot],
  );

const form = () => until(() => roots().find((root) => root.querySelector('form') !== null));

function fill(root: ShadowRoot, values: { name?: string; email?: string; message?: string }): void {
  const set = (selector: string, value: string | undefined) => {
    const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (field === null || value === undefined) return;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  set('input[name="name"]', values.name);
  set('input[name="email"]', values.email);
  set('textarea[name="message"]', values.message);
}

const button = (root: ShadowRoot, label: string) =>
  [...root.querySelectorAll('button')].find((candidate) => candidate.textContent.trim() === label);

describe('user feedback in the browser', () => {
  it('sends captureFeedback with the page URL, source api', async () => {
    start();
    const id = captureFeedback({ message: 'Love the new cart', name: 'Ada' });
    await flush();
    expect(feedbackItems()).toEqual([
      expect.objectContaining({
        event_id: id,
        platform: 'javascript',
        contexts: {
          feedback: {
            message: 'Love the new cart',
            name: 'Ada',
            url: redactString(location.href),
            source: 'api',
          },
          trace: {
            trace_id: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown,
            span_id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
          },
        },
      }),
    ]);
  });

  it('shows no widget unless feedback is enabled', async () => {
    start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector(HOST)).toBeNull();
  });

  it('opens the form from the launcher and sends what the visitor typed, source widget', async () => {
    start({ feedback: { enabled: true, locale: 'en' } });
    const launcher = await until(() => roots().find((root) => button(root, 'Send feedback')));
    button(launcher, 'Send feedback')?.click();
    const root = await form();
    expect(root.querySelector('.heading')?.textContent).toBe('Send feedback');
    fill(root, { name: 'Ada', email: 'ada@example.com', message: 'The coupon field is hidden' });
    button(root, 'Send')?.click();
    await until(() => (root.textContent.includes('Thank you!') ? true : null));
    await flush();
    expect(feedbackItems()[0]?.contexts.feedback).toEqual({
      message: 'The coupon field is hidden',
      name: 'Ada',
      contact_email: 'ada@example.com',
      url: redactString(location.href),
      source: 'widget',
    });
  });

  it('keeps the form open and sends nothing while the message is empty', async () => {
    start({ feedback: { enabled: true, autoInject: false, locale: 'en' } });
    openFeedback();
    const root = await form();
    button(root, 'Send')?.click();
    await flush();
    expect(feedbackItems()).toEqual([]);
    expect(root.querySelector('textarea')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('puts the actions on one line and no helper text under the message field', async () => {
    start({ feedback: { enabled: true, autoInject: false, locale: 'en' } });
    openFeedback();
    const root = await form();
    const cancel = button(root, 'Cancel');
    const send = button(root, 'Send');
    expect(cancel?.getBoundingClientRect().top).toBe(send?.getBoundingClientRect().top);
    expect(root.querySelector('textarea')?.nextElementSibling).toBeNull();
    const fonts = getComputedStyle(root.querySelector('.card') as Element).fontFamily;
    expect(fonts).toContain('system-ui');
  });

  it('has no launcher with autoInject false, and opens the form from an element of the page', async () => {
    start({ feedback: { enabled: true, autoInject: false, locale: 'es' } });
    const trigger = document.createElement('button');
    trigger.setAttribute('data-test-button', '');
    document.body.append(trigger);
    const detach = attachFeedbackTo(trigger);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector(HOST)).toBeNull();
    trigger.click();
    const root = await form();
    expect(root.querySelector('.heading')?.textContent).toBe('Enviar comentarios');
    button(root, 'Cancelar')?.click();
    await until(() => (document.querySelector(HOST) === null ? true : null));
    detach();
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector(HOST)).toBeNull();
  });

  it('asks what happened after an error and links the answer to that error, source crash_report_dialog', async () => {
    start();
    const eventId = captureException(new Error('checkout crashed'));
    showReportDialog({ eventId, locale: 'en' });
    const root = await form();
    expect(root.querySelector('.heading')?.textContent).toBe('Something went wrong');
    expect(root.querySelector('label[for="probara-feedback-message"]')?.textContent).toBe(
      'What happened?',
    );
    fill(root, { message: 'I pressed Pay twice' });
    button(root, 'Send')?.click();
    await until(() => (root.textContent.includes('Thank you!') ? true : null));
    await flush();
    expect(feedbackItems()[0]?.contexts.feedback).toMatchObject({
      message: 'I pressed Pay twice',
      associated_event_id: eventId,
      source: 'crash_report_dialog',
    });
  });

  it('uploads the last minute of the replay with every feedback, in the same envelope, linked by replay_id', async () => {
    start({ replay: { enabled: true } });
    await flush();
    document.body.append(Object.assign(document.createElement('p'), { textContent: 'cart' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const ids = [
      captureFeedback({ message: 'The page froze' }),
      captureFeedback({ message: 'It froze again' }),
    ];
    await flush();
    for (const id of ids) {
      const envelope = sent.find((candidate) => candidate.header['event_id'] === id);
      expect(envelope?.items.map((item) => item.header['type'])).toEqual(['feedback', 'replay']);
    }
    const replayIds = feedbackItems().map((item) => item.contexts.feedback['replay_id']);
    expect(replayIds).toHaveLength(2);
    for (const replayId of replayIds) expect(replayId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('sends the files given to captureFeedback after the feedback item, in the same envelope', async () => {
    start();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const id = captureFeedback({
      message: 'See the screenshot',
      attachments: [{ filename: 'screenshot.png', data: png, contentType: 'image/png' }],
    });
    await flush();
    const envelope = sent.find((candidate) => candidate.header['event_id'] === id);
    expect(envelope?.items.map((item) => item.header['type'])).toEqual(['feedback', 'attachment']);
    expect(envelope?.items[1]?.header).toMatchObject({
      filename: 'screenshot.png',
      content_type: 'image/png',
    });
    expect(envelope?.items[1]?.payload).toEqual(png);
  });

  it('captures the visible page as a PNG screenshot from the widget and sends it with the feedback', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const context = canvas.getContext('2d');
    if (context !== null) {
      context.fillStyle = '#336699';
      context.fillRect(0, 0, 64, 48);
    }
    const requested: unknown[] = [];
    let shade = 0;
    const painting = setInterval(() => {
      shade = (shade + 1) % 2;
      context?.fillRect(shade, 0, 1, 1);
    }, 16);
    const restore = replaceDisplayMedia((options) => {
      requested.push(options);
      return Promise.resolve(canvas.captureStream(30));
    });
    try {
      start({ feedback: { enabled: true, autoInject: false, locale: 'en' } });
      openFeedback();
      const root = await form();
      button(root, 'Add a screenshot')?.click();
      await until(() => root.querySelector('img.shot'));
      expect(button(root, 'Remove screenshot')).toBeDefined();
      fill(root, { message: 'The total looks wrong' });
      button(root, 'Send')?.click();
      await until(() => (root.textContent.includes('Thank you!') ? true : null));
      await flush();
      const envelope = sent.find((candidate) =>
        candidate.items.some((item) => item.header['type'] === 'feedback'),
      );
      const shot = envelope?.items.find((item) => item.header['type'] === 'attachment');
      expect(shot?.header).toMatchObject({ filename: 'screenshot.png', content_type: 'image/png' });
      expect([...(shot?.payload.subarray(0, 4) ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47]);
      expect(requested).toHaveLength(1);
    } finally {
      clearInterval(painting);
      restore();
    }
  });

  it('lets the visitor pick an image when the browser cannot capture the page, and drop it again', async () => {
    const restore = replaceDisplayMedia(undefined);
    try {
      start({ feedback: { enabled: true, autoInject: false, locale: 'es' } });
      openFeedback();
      const root = await form();
      button(root, 'Agregar una captura de pantalla')?.click();
      const input = await until(() => root.querySelector<HTMLInputElement>('input[type="file"]'));
      const picked = new DataTransfer();
      picked.items.add(
        new File([new Uint8Array([0xff, 0xd8, 0xff])], 'cart.jpg', { type: 'image/jpeg' }),
      );
      input.files = picked.files;
      input.dispatchEvent(new Event('change'));
      await until(() => root.querySelector('img.shot'));
      button(root, 'Quitar la captura de pantalla')?.click();
      expect(root.querySelector('img.shot')).toBeNull();
      const again = new DataTransfer();
      again.items.add(
        new File([new Uint8Array([0xff, 0xd8, 0xff])], 'cart.jpg', { type: 'image/jpeg' }),
      );
      input.files = again.files;
      input.dispatchEvent(new Event('change'));
      await until(() => root.querySelector('img.shot'));
      fill(root, { message: 'El carrito no carga' });
      button(root, 'Enviar')?.click();
      await until(() => (root.textContent.includes('¡Gracias!') ? true : null));
      await flush();
      const shot = sent
        .flatMap((envelope) => envelope.items)
        .find((item) => item.header['type'] === 'attachment');
      expect(shot?.header).toMatchObject({ filename: 'cart.jpg', content_type: 'image/jpeg' });
      expect(shot?.payload).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    } finally {
      restore();
    }
  });

  it('offers no screenshot with enableScreenshot false', async () => {
    start({
      feedback: { enabled: true, autoInject: false, locale: 'en', enableScreenshot: false },
    });
    openFeedback();
    const root = await form();
    expect(button(root, 'Add a screenshot')).toBeUndefined();
    expect(root.querySelector('input[type="file"]')).toBeNull();
  });
});

function replaceDisplayMedia(
  value: ((options: unknown) => Promise<MediaStream>) | undefined,
): () => void {
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  const target = devices ?? ({} as MediaDevices);
  const own = Object.getOwnPropertyDescriptor(target, 'getDisplayMedia');
  Object.defineProperty(target, 'getDisplayMedia', { configurable: true, writable: true, value });
  return () => {
    if (own === undefined) Reflect.deleteProperty(target, 'getDisplayMedia');
    else Object.defineProperty(target, 'getDisplayMedia', own);
  };
}
