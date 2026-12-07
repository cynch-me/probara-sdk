import { afterEach, describe, expect, it } from 'vitest';
import {
  createClient,
  extraErrorDataIntegration,
  openFeatureHook,
  rewriteFramesIntegration,
  thirdPartyErrorFilterIntegration,
  zodErrorsIntegration,
  type ClientOptions,
  type ProbaraEvent,
} from './index.js';

function setUp(options: Partial<ClientOptions> = {}) {
  const sent: ProbaraEvent[] = [];
  const client = createClient({
    dsn: 'https://pek_test@ingest.probara.test/',
    platform: 'node',
    sdk: { name: 'probara.javascript.test', version: '1.0.0' },
    send: (body) => {
      const text = new TextDecoder().decode(body);
      const [, header, payload] = text.split('\n');
      if ((JSON.parse(header ?? '{}') as { type?: string }).type === 'event') {
        sent.push(JSON.parse(payload ?? '{}') as ProbaraEvent);
      }
      return Promise.resolve({ status: 200 });
    },
    ...options,
  });
  if (client === null) throw new Error('no client');
  return { client, sent };
}

function errorAt(message: string, files: string[], name = 'Error'): Error {
  const error = new Error(message);
  error.name = name;
  error.stack = [`${name}: ${message}`, ...files.map((file) => `    at fn (${file}:10:5)`)].join(
    '\n',
  );
  return error;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, '_probaraModuleMetadata');
});

describe('the optional integrations', () => {
  it('extraErrorData adds the own properties of an error and its cause to contexts under its name', async () => {
    const { client, sent } = setUp({ integrations: [extraErrorDataIntegration()] });
    const error = Object.assign(
      new Error('charge declined', { cause: new TypeError('card expired') }),
      {
        code: 'card_declined',
        status: 402,
        details: { gateway: { attempt: { id: 'a-1', deep: { deeper: true } } } },
      },
    );
    client.captureException(error);
    client.captureException(new Error('plain'));
    await client.flush();
    expect(sent[0]?.contexts?.['Error']).toEqual({
      code: 'card_declined',
      status: 402,
      details: { gateway: '[Object]' },
      cause: 'TypeError: card expired',
    });
    expect(sent[1]?.contexts?.['Error']).toBeUndefined();
  });

  it('rewriteFrames names frame files from the root given, or by their base name', async () => {
    const files = ['/srv/app/dist/server.js', '/opt/other/lib.js'];
    const rooted = setUp({ integrations: [rewriteFramesIntegration({ root: '/srv/app' })] });
    rooted.client.captureException(errorAt('rooted', files));
    await rooted.client.flush();
    const bare = setUp({ integrations: [rewriteFramesIntegration({ prefix: '~/' })] });
    bare.client.captureException(errorAt('bare', files));
    await bare.client.flush();
    const names = (event: ProbaraEvent | undefined) =>
      event?.exception?.values.at(-1)?.stacktrace?.frames.map((frame) => frame.filename);
    expect(names(rooted.sent[0])).toEqual(['/opt/other/lib.js', 'app:///dist/server.js']);
    expect(names(bare.sent[0])).toEqual(['~/lib.js', '~/server.js']);
  });

  it('zodErrors titles a validation error by the keys that failed and lists its issues', async () => {
    const { client, sent } = setUp({ integrations: [zodErrorsIntegration({ limit: 2 })] });
    const error = Object.assign(new Error('[...]'), {
      name: 'ZodError',
      issues: [
        { code: 'invalid_type', path: ['email'], message: 'Required' },
        { code: 'too_small', path: ['items', 0, 'qty'], message: 'Too small' },
        { code: 'custom', path: [], message: 'Ignored past the limit' },
      ],
    });
    client.captureException(error);
    await client.flush();
    expect(sent[0]?.exception?.values.at(-1)?.value).toBe(
      'Failed to validate keys: email, items.0.qty',
    );
    expect(sent[0]?.extra?.['zoderror_issues']).toEqual([
      { path: 'email', code: 'invalid_type', message: 'Required' },
      { path: 'items.0.qty', code: 'too_small', message: 'Too small' },
    ]);
  });

  it('thirdPartyErrorFilter drops or tags errors by the application key of their frames', async () => {
    const own = 'https://shop.test/assets/app.js';
    const vendor = 'https://cdn.vendor.test/widget.js';
    (globalThis as { _probaraModuleMetadata?: unknown })._probaraModuleMetadata = {
      [`Error\n    at x (${own}:1:1)`]: { applicationKey: 'shop' },
    };
    const drop = setUp({
      integrations: [
        thirdPartyErrorFilterIntegration({
          filterKeys: ['shop'],
          behaviour: 'drop-error-if-exclusively-contains-third-party-frames',
        }),
      ],
    });
    drop.client.captureException(errorAt('vendor only', [vendor]));
    drop.client.captureException(errorAt('mixed', [vendor, own]));
    await drop.client.flush();
    const tag = setUp({
      integrations: [
        thirdPartyErrorFilterIntegration({
          filterKeys: ['shop'],
          behaviour: 'apply-tag-if-contains-third-party-frames',
        }),
      ],
    });
    tag.client.captureException(errorAt('mixed', [vendor, own]));
    tag.client.captureException(errorAt('own', [own]));
    await tag.client.flush();
    expect(drop.sent.map((event) => event.exception?.values.at(-1)?.value)).toEqual(['mixed']);
    expect(tag.sent.map((event) => event.tags?.['third_party_code'])).toEqual(['true', undefined]);
  });

  it('keeps the last 100 feature flags evaluated in contexts.flags, a flag evaluated again moved last', async () => {
    const { client, sent } = setUp();
    for (let index = 0; index < 101; index += 1)
      client.scope.addFeatureFlag(`flag-${String(index)}`, index % 2 === 0);
    client.scope.addFeatureFlag('flag-1', true);
    const hook = openFeatureHook((name, result) => client.scope.addFeatureFlag(name, result));
    hook.after({ flagKey: 'checkout-v2' }, { flagKey: 'checkout-v2', value: true });
    hook.after({ flagKey: 'theme' }, { flagKey: 'theme', value: 'dark' });
    hook.error({ flagKey: 'pricing', defaultValue: false });
    client.captureMessage('with flags');
    await client.flush();
    const values = (sent[0]?.contexts?.['flags'] as { values: { flag: string; result: boolean }[] })
      .values;
    expect(values).toHaveLength(100);
    expect(values[0]).toEqual({ flag: 'flag-4', result: true });
    expect(values.slice(-4)).toEqual([
      { flag: 'flag-100', result: true },
      { flag: 'flag-1', result: true },
      { flag: 'checkout-v2', result: true },
      { flag: 'pricing', result: false },
    ]);
  });
});
