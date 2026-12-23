/** What an application gives the SDK never breaks it, and nothing private leaves without being asked for. */
import express, { type NextFunction, type Request, type Response } from 'express';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../test/fixture.js';
import { attribute, eventsSent, fetchRaw, getRaw, segmentsSent, spansOf } from '../test/spans.js';
import * as Probara from './index.js';

const sdk = sdkFixture();

describe('a value that cannot be written as JSON', () => {
  const circular: Record<string, unknown> = {};
  circular['self'] = circular;

  it.each([
    ['a BigInt', 10n],
    ['a circular object', circular],
  ])('from beforeSendSpan as %s loses only its span', async (_name, value) => {
    sdk.init({
      beforeSendSpan: (span) =>
        span.name === 'broken' ? ({ ...span, attributes: { value } } as never) : span,
    });
    Probara.startSpan({ name: 'broken' }, () => undefined);
    Probara.startSpan({ name: 'kept' }, () => undefined);
    expect(await Probara.flush(2000)).toBe(true);
    expect(spansOf(sdk.ingest).map((span) => span.name)).toContain('kept');
  });

  it('from beforeSendLog or beforeSendMetric loses only its item', async () => {
    sdk.init({
      beforeSendLog: (log) => ({ ...log, severityNumber: 10n }) as never,
      beforeSendMetric: (metric) => ({ ...metric, unit: 10n }) as never,
    });
    Probara.logger.info('broken');
    Probara.metrics.count('broken');
    expect(await Probara.flush(2000)).toBe(true);
  });
});

describe('a span whose name is not text', () => {
  it.each([undefined, null, 5])('%s keeps the result of its callback', async (name) => {
    sdk.init();
    expect(Probara.startSpan({ name: name as never }, () => 'result')).toBe('result');
    await expect(
      Probara.startSpan({ name: name as never }, () => Promise.resolve('later')),
    ).resolves.toBe('later');
  });

  it('is not renamed into one that throws', () => {
    sdk.init();
    const rename = () =>
      Probara.startSpan({ name: 'named' }, (span) => {
        span.updateName(undefined as never);
        return 'result';
      });
    expect(rename()).toBe('result');
  });
});

describe('what leaves about a request without being asked for', () => {
  const failing = () => {
    const app = express();
    app.use(express.json());
    app.post('/notes', () => {
      throw new Error('not saved');
    });
    app.use((_error: Error, _request: Request, response: Response, next: NextFunction) => {
      if (response.headersSent) next();
      else response.status(500).end();
    });
    return app;
  };
  const post = async () => {
    const origin = await sdk.serve(failing());
    await fetchRaw(`${origin}/notes`, {
      method: 'POST',
      body: JSON.stringify({ note: 'private note' }),
      headers: { 'content-type': 'application/json' },
    });
    const [event] = await eventsSent(sdk.ingest);
    return event?.request?.data;
  };

  it('has no body', async () => {
    sdk.init();
    expect(await post()).toBeUndefined();
  });

  it('has the body once it is asked for', async () => {
    sdk.init({ maxRequestBodySize: 'medium' });
    expect(await post()).toEqual({ note: 'private note' });
  });

  it('has no secret of the URLs in its headers', async () => {
    sdk.init();
    const app = express();
    app.get('/login', (_request, response) => {
      response.redirect('/callback?token=location-token');
    });
    const origin = await sdk.serve(app);
    await getRaw(`${origin}/login`, {
      headers: { referer: 'https://app.example/reset?token=referer-token&page=2' },
    });
    const segment = (await segmentsSent(sdk.ingest)).find((span) => span.is_segment);
    expect(JSON.stringify(segment)).not.toMatch(/referer-token|location-token/);
    expect(attribute(segment, 'http.request.header.referer')).toEqual([
      'https://app.example/reset?token=%5BFiltered%5D&page=2',
    ]);
  });
});
