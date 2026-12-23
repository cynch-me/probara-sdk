/**
 * The script-tag build through the loader the README documents: calls made and errors thrown
 * before the script arrives are queued, and sent once it loads, which then sets `window.Probara`.
 */
import { SHARED_CAPTURE_KEY } from '@probara/vis-capture';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import type { IntegrationsOption, ProbaraEvent } from './index.js';

type ProbaraGlobal = Record<string, (...args: unknown[]) => unknown>;

const page = globalThis as unknown as { Probara?: ProbaraGlobal };

afterEach(async () => {
  await page.Probara?.['close']?.();
  Reflect.deleteProperty(globalThis, 'Probara');
  Reflect.deleteProperty(globalThis, SHARED_CAPTURE_KEY);
  vi.restoreAllMocks();
});

/** The loader of the README, its script tag kept out of the page and its DSN left out. */
async function runLoader(): Promise<HTMLScriptElement[]> {
  const readme = await commands.readFile('README.md');
  const block = /<!-- loader -->\s*```html\n<script>\n([\s\S]*?)<\/script>\n```/.exec(readme)?.[1];
  if (block === undefined) throw new Error('the README has no loader');
  const appended: HTMLScriptElement[] = [];
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    if (node instanceof HTMLScriptElement) appended.push(node);
    return node;
  });
  const loader = block.replace(/^\s*Probara\.init\(.*\);\s*$/m, '');
  const inline = document.createElement('script');
  inline.textContent = loader;
  document.body.append(inline);
  inline.remove();
  return appended;
}

describe('the script-tag build', () => {
  it('sends the calls, attachments and errors queued by the loader once it loads, then answers on window.Probara', async () => {
    const appended = await runLoader();
    expect(appended.map((script) => script.src)).toEqual([
      'https://cdn.jsdelivr.net/npm/@probara/browser@0/dist/probara.browser.min.js',
    ]);
    const sent: ProbaraEvent[] = [];
    const queued = page.Probara;
    const bodies: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      bodies.push(new TextDecoder().decode(init?.body as Uint8Array));
      return Promise.resolve(Response.json({ replay: 'skip' }));
    });
    queued?.['addAttachment']?.({ filename: 'state.json', data: '{"step":3}' });
    queued?.['captureMessage']?.('queued before init');
    queued?.['init']?.({
      dsn: 'https://pek_script@ingest.probara.test/',
      autoSessionTracking: false,
      beforeSend: (event: ProbaraEvent) => {
        sent.push(event);
        return event;
      },
    });
    const early = new Error('thrown before the script');
    window.dispatchEvent(
      new ErrorEvent('error', { error: early, message: early.message, cancelable: true }),
    );

    await import('./script.js');

    expect(page.Probara).not.toBe(queued);
    page.Probara?.['captureMessage']?.('after load');
    await page.Probara?.['flush']?.();
    expect(sent.map((event) => event.message ?? event.exception?.values.at(-1)?.value)).toEqual([
      'queued before init',
      'thrown before the script',
      'after load',
    ]);
    expect(sent[1]?.exception?.values.at(-1)?.mechanism).toEqual({
      type: 'onerror',
      handled: false,
    });
    const attachments = bodies
      .flatMap((body) => body.split('\n'))
      .filter((line) => line.includes('"type":"attachment"'));
    expect(attachments).toEqual(Array(3).fill(expect.stringContaining('"filename":"state.json"')));
  });

  it('records a replay for the sample rates alone, with the recorder of its own script', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(Response.json({})));
    const recorder = await import('@probara/vis-capture/replay');
    Object.assign(globalThis, { ProbaraVisCaptureReplay: recorder });
    const script = await import('./script.js');
    const options = { dsn: 'https://pek_script@ingest.probara.test/', autoSessionTracking: false };
    const kept: IntegrationsOption = (defaults) => [...defaults];
    for (const integrations of [undefined, kept]) {
      script.init({
        ...options,
        replaysOnErrorSampleRate: 1,
        ...(integrations === undefined ? {} : { integrations }),
      });
      expect(script.getReplay()?.getRecordingMode()).toBe('buffer');
    }
    script.init(options);
    expect(script.getReplay()).toBeUndefined();
    await script.close();
    Reflect.deleteProperty(globalThis, 'ProbaraVisCaptureReplay');
    sessionStorage.clear();
  });

  it('carries tracing, logs and metrics in its telemetry build alone', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(Response.json({})));
    const errors = await import('./script.js');
    expect(errors).not.toHaveProperty('startSpan');
    await import('./script-telemetry.js');
    const spans: unknown[] = [];
    page.Probara?.['init']?.({
      dsn: 'https://pek_script@ingest.probara.test/',
      autoSessionTracking: false,
      tracesSampleRate: 1,
      integrations: (defaults: unknown[]) =>
        defaults.concat(page.Probara?.['browserTracingIntegration']?.()),
      beforeSendSpan: (span: { name: string }) => {
        spans.push(span.name);
        return span;
      },
    });
    page.Probara?.['startSpan']?.({ name: 'from a script tag' }, () => undefined);
    await page.Probara?.['close']?.();
    expect(spans).toEqual(expect.arrayContaining(['from a script tag', 'Pageload']));
  });
});
