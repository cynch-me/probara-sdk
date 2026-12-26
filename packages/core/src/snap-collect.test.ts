import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { keepLastTaken, snapsOf } from './snap-collect.js';
import {
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_NAME,
  SNAP_TEXT_CONTENT_TYPE,
} from './snap-transport.js';
import type { TestResultInput } from './result.js';

const scratch = mkdtempSync(join(tmpdir(), 'probara-core-snap-collect-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function staged(name: string, content: string): string {
  const path = join(scratch, name);
  writeFileSync(path, content);
  return path;
}

const base: TestResultInput = {
  identity: { file: 'tests/cart.test.ts', titlePath: ['cart', 'renders'] },
  status: 'passed',
  caseDisplayId: 'SHOP-7',
};

describe('snapsOf', () => {
  it('takes the screenshots out of the attachments of a result, each with its test, and leaves the other files', () => {
    const description = staged(
      'a.json',
      JSON.stringify({
        name: 'cart',
        viewport: { width: 414, height: 896 },
        colorMode: 'dark',
        diff: 'tolerant',
      }),
    );
    const image = staged('a.png', 'png');
    const note = { name: 'note', path: staged('note.txt', 'kept'), contentType: 'text/plain' };

    const { input, screenshots } = snapsOf(
      {
        ...base,
        attachments: [
          note,
          { name: SNAP_NAME, path: description, contentType: SNAP_CONTENT_TYPE },
          { name: SNAP_NAME, path: image, contentType: SNAP_IMAGE_CONTENT_TYPE },
        ],
      },
      { retry: 1, rootDir: '/work/shop', browser: 'chromium' },
    );

    expect(input.attachments).toEqual([note]);
    expect(screenshots).toEqual([
      {
        name: 'cart',
        path: image,
        browser: 'chromium',
        viewport: { width: 414, height: 896 },
        colorMode: 'dark',
        diff: 'tolerant',
        test: {
          automationKey: 'tests/cart.test.ts > cart > renders',
          caseDisplayIds: ['SHOP-7'],
          titlePath: ['cart', 'renders'],
          file: 'tests/cart.test.ts',
          retry: 1,
          captureIndex: 0,
        },
      },
    ]);
  });

  it('gives each screenshot the page, browser version, automation library and test facts its description and execution know', () => {
    const description = staged(
      'c.json',
      JSON.stringify({
        name: 'cart',
        url: 'http://localhost:5173/cart',
        browserVersion: '132.0',
        automationLibrary: { name: 'cypress', version: '14.0.0' },
        retries: 2,
      }),
    );
    const image = staged('c.png', 'png');
    const plain = staged('d.json', JSON.stringify({ name: 'home' }));
    const plainImage = staged('d.png', 'png');

    const { screenshots } = snapsOf(
      {
        ...base,
        attachments: [
          { name: SNAP_NAME, path: description, contentType: SNAP_CONTENT_TYPE },
          { name: SNAP_NAME, path: image, contentType: SNAP_IMAGE_CONTENT_TYPE },
          { name: SNAP_NAME, path: plain, contentType: SNAP_CONTENT_TYPE },
          { name: SNAP_NAME, path: plainImage, contentType: SNAP_IMAGE_CONTENT_TYPE },
        ],
      },
      {
        retry: 0,
        browser: 'firefox',
        browserVersion: '131.0',
        automationLibrary: { name: 'vitest', version: '4.1.0' },
        line: 8,
        column: 5,
        retries: 1,
        annotations: [{ type: 'issue', description: 'SHOP-9' }],
        tags: ['smoke'],
      },
    );

    const test = {
      automationKey: 'tests/cart.test.ts > cart > renders',
      caseDisplayIds: ['SHOP-7'],
      titlePath: ['cart', 'renders'],
      file: 'tests/cart.test.ts',
      line: 8,
      column: 5,
      retry: 0,
      annotations: [{ type: 'issue', description: 'SHOP-9' }],
      tags: ['smoke'],
    };
    expect(screenshots).toEqual([
      {
        name: 'cart',
        path: image,
        browser: 'firefox',
        browserVersion: '132.0',
        url: 'http://localhost:5173/cart',
        automationLibrary: { name: 'cypress', version: '14.0.0' },
        test: { ...test, retries: 2, captureIndex: 0 },
      },
      {
        name: 'home',
        path: plainImage,
        browser: 'firefox',
        browserVersion: '131.0',
        automationLibrary: { name: 'vitest', version: '4.1.0' },
        test: { ...test, retries: 1, captureIndex: 1 },
      },
    ]);
  });

  it('keeps what a capture says of itself, and orders the captures of a test by the call that took them', () => {
    const facts = {
      tags: ['smoke'],
      description: 'The cart',
      locale: 'es-CO',
      mediaType: 'print',
      document: { width: 414, height: 1400 },
      baseName: ['cart-old'],
      diff: 'relaxed',
      story: { id: 'cart--full', title: 'Cart', name: 'Full', mode: 'dark', play: true },
      sdk: { name: '@probara/storybook', version: '1.0.0' },
    };
    const files = (description: object, type: string, body: string) => [
      { name: SNAP_NAME, body: JSON.stringify(description), contentType: SNAP_CONTENT_TYPE },
      { name: SNAP_NAME, body, contentType: type },
    ];

    const { input, screenshots } = snapsOf(
      {
        ...base,
        attachments: [
          ...files({ name: 'cart', captureIndex: 0, ...facts }, SNAP_IMAGE_CONTENT_TYPE, 'small'),
          ...files({ name: 'cart', captureIndex: 0 }, SNAP_IMAGE_CONTENT_TYPE, 'large'),
          ...files(
            { name: 'cart', captureIndex: 0, kind: 'aria' },
            SNAP_TEXT_CONTENT_TYPE,
            '- main',
          ),
          ...files(
            { name: 'json', captureIndex: 1, kind: 'text', extension: 'json' },
            SNAP_TEXT_CONTENT_TYPE,
            '{}',
          ),
        ],
      },
      { retry: 0 },
    );

    expect(input).not.toHaveProperty('attachments');
    expect(screenshots[0]).toMatchObject(facts);
    expect(
      screenshots.map(({ name, kind, extension, body, test }) => [
        name,
        kind,
        extension,
        Buffer.from(body ?? []).toString(),
        test?.captureIndex,
      ]),
    ).toEqual([
      ['cart', undefined, undefined, 'small', 0],
      ['cart', undefined, undefined, 'large', 0],
      ['cart', 'aria', undefined, '- main', 0],
      ['json', 'text', 'json', '{}', 1],
    ]);
  });

  it('leaves a result without screenshots as it is, and drops a description without its PNG', () => {
    expect(snapsOf(base, { retry: 0 })).toEqual({ input: base, screenshots: [] });

    const lonely = snapsOf(
      {
        ...base,
        attachments: [
          {
            name: SNAP_NAME,
            path: staged('b.json', JSON.stringify({ name: 'cart' })),
            contentType: SNAP_CONTENT_TYPE,
          },
        ],
      },
      { retry: 0 },
    );
    expect(lonely.screenshots).toEqual([]);
    expect(lonely.input).not.toHaveProperty('attachments');
  });
});

describe('the annotations of an execution', () => {
  it('say where each one is declared, with its file relative to the root as the one of the test', () => {
    const { screenshots } = snapsOf(
      {
        ...base,
        attachments: [
          { name: SNAP_NAME, body: '{"name":"cart"}', contentType: SNAP_CONTENT_TYPE },
          { name: SNAP_NAME, body: 'png', contentType: SNAP_IMAGE_CONTENT_TYPE },
        ],
      },
      {
        retry: 0,
        rootDir: '/repo',
        annotations: [
          { type: 'issue', description: 'SHOP-9', file: '/repo/tests/cart.test.ts', line: 14 },
          { type: 'slow' },
        ],
      },
    );

    expect(screenshots[0]?.test?.annotations).toEqual([
      { type: 'issue', description: 'SHOP-9', file: 'tests/cart.test.ts', line: 14 },
      { type: 'slow' },
    ]);
  });
});

describe('the project of an execution', () => {
  const taken = (project?: string) =>
    snapsOf(
      {
        ...base,
        attachments: [
          { name: SNAP_NAME, body: '{"name":"cart"}', contentType: SNAP_CONTENT_TYPE },
          { name: SNAP_NAME, body: 'png', contentType: SNAP_IMAGE_CONTENT_TYPE },
        ],
      },
      { retry: 0, project },
    ).screenshots[0]?.test;

  it('is part of the test of each screenshot, unless it has no name', () => {
    expect(taken('spanish')).toMatchObject({ project: 'spanish' });
    expect(taken(' ')).not.toHaveProperty('project');
    expect(taken()).not.toHaveProperty('project');
  });
});

describe('keepLastTaken', () => {
  const test = (retry: number) => ({ automationKey: 'cart', retry });

  it('keeps of each screenshot the one of the last attempt that took it', () => {
    const small = { width: 390, height: 844 };
    const first = [
      { name: 'cart', test: test(0) },
      { name: 'cart', viewport: small, test: test(0) },
      { name: 'cart', kind: 'aria' as const, parentName: 'cart', test: test(0) },
      { name: 'only-first', test: test(0) },
    ];
    const second = [{ name: 'cart', test: test(1) }];

    expect(keepLastTaken(first, second)).toEqual([
      { name: 'cart', viewport: small, test: test(0) },
      { name: 'cart', kind: 'aria', parentName: 'cart', test: test(0) },
      { name: 'only-first', test: test(0) },
      { name: 'cart', test: test(1) },
    ]);
  });

  it('keeps the screenshot of the failure of every attempt', () => {
    const failure = (retry: number) => ({
      name: 'cart (failed)',
      kind: 'failure' as const,
      test: test(retry),
    });

    expect(keepLastTaken([failure(0)], [failure(1)])).toEqual([failure(0), failure(1)]);
  });
});
