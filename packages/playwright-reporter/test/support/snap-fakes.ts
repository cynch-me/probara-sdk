/** A page as `probaraSnap` uses it, without a browser: its functions run here, on a page side that settles at once. */
import type { Page, TestInfo } from '@playwright/test';
import type { SnapPage } from '@probara/core';
import { createSnapHelpers } from '../../src/snap.js';

export type Attachment = TestInfo['attachments'][number];

export function png(seed: number): Buffer {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]);
}

export interface FakePageOptions {
  image?: Buffer;
  dark?: boolean;
  url?: string;
  browser?: { name: string; version?: string } | null;
  userAgent?: string;
  viewport?: { width: number; height: number } | null;
  /** The size of its window, as the page reads it. */
  window?: { width: number; height: number };
}

export function fakePage({
  image = png(7),
  dark = false,
  url = 'about:blank',
  browser = { name: 'webkit' },
  userAgent = '',
  viewport = { width: 1280, height: 720 },
  window = { width: 1, height: 1 },
}: FakePageOptions = {}) {
  const calls: { method: string; argument?: unknown }[] = [];
  const record = (method: string, argument?: unknown) => {
    calls.push({ method, ...(argument === undefined ? {} : { argument }) });
  };
  const held: SnapPage = {
    hold: (context) => {
      record('hold', context);
    },
    pending: () => [],
    fix: () => {
      record('fix');
    },
    conceal: () => undefined,
    cover: () => undefined,
    frame: () => undefined,
    look: () => 'itself',
    facts: () => ({
      viewport: { width: 1, height: 1 },
      document: { width: 1280, height: 2000 },
      colorMode: dark ? 'dark' : 'light',
      mediaType: 'screen',
      url,
      userAgent,
    }),
    restore: () => {
      record('restore');
    },
  };
  const page = {
    evaluate: (run: unknown) => Promise.resolve(String(run).includes('innerWidth') && window),
    evaluateHandle: () =>
      Promise.resolve({
        evaluate: (run: (page: SnapPage, argument: unknown) => unknown, argument: unknown) =>
          Promise.resolve(run(held, argument)),
        dispose: () => Promise.resolve(),
      }),
    locator: (selector: string) => ({ selector }),
    screenshot: (options: unknown) => {
      record('screenshot', options);
      return Promise.resolve(image);
    },
    viewportSize: () => viewport,
    url: () => url,
    context: () => ({
      browser: () =>
        browser === null
          ? null
          : { browserType: () => ({ name: () => browser.name }), version: () => browser.version },
    }),
  };
  const of = (method: string) => calls.filter((call) => call.method === method);
  return { page: page as unknown as Page, calls, of };
}

/** The attachments `probaraSnap` leaves on an attempt that takes each screenshot from a page of its own. */
export async function snapped(
  ...shots: [name: string, page: number | FakePageOptions][]
): Promise<Attachment[]> {
  const info = { attachments: [] as Attachment[] };
  const { probaraSnap } = createSnapHelpers(() => info);
  for (const [name, options] of shots) {
    const taken =
      typeof options === 'number'
        ? { image: png(options), browser: { name: 'chromium' } }
        : options;
    await probaraSnap(fakePage(taken).page, name);
  }
  return info.attachments;
}
