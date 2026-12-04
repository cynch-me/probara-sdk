import { describe, expect, it } from 'vitest';
import {
  RESPONSE_EXCERPT_MAX_LENGTH,
  httpClientErrorEvent,
  httpPathTemplate,
  isTextContentType,
  responseExcerpt,
} from './index.js';

describe('httpPathTemplate', () => {
  it('keeps the path only, without origin, query or fragment', () => {
    expect(httpPathTemplate('https://api.shop.test/pm_upload_bulk?token=x#top')).toBe(
      '/pm_upload_bulk',
    );
    expect(httpPathTemplate('/api/orders?page=2')).toBe('/api/orders');
    expect(httpPathTemplate('api/orders#x')).toBe('/api/orders');
    expect(httpPathTemplate('//cdn.shop.test/a/b')).toBe('/a/b');
    expect(httpPathTemplate('https://api.shop.test')).toBe('/');
  });

  it('turns digits, UUIDs, ULIDs, long hex and long letter-digit mixes into {id}', () => {
    expect(
      httpPathTemplate(
        'https://api.shop.test/orders/12345/items/3f2b8c1e-9a4d-4c3b-8e2f-1a2b3c4d5e6f/notes',
      ),
    ).toBe('/orders/{id}/items/{id}/notes');
    expect(httpPathTemplate('/runs/01HZX3J5K7M9N1P3Q5R7S9T1VW/deadbeef01')).toBe('/runs/{id}/{id}');
    expect(httpPathTemplate('/k/Ab3dEf7hIj9kLm1n/pm_upload_bulk')).toBe('/k/{id}/pm_upload_bulk');
  });

  it('keeps words, short hex-looking words and long words without digits', () => {
    expect(httpPathTemplate('/api/v2/cafe/pm_upload_bulk/administrators_settings')).toBe(
      '/api/v2/cafe/pm_upload_bulk/administrators_settings',
    );
  });
});

describe('isTextContentType', () => {
  it('accepts JSON, XML and text types only', () => {
    expect(
      [
        'application/json; charset=utf-8',
        'application/problem+json',
        'text/plain',
        'application/xml',
        'application/atom+xml',
        'image/png',
        'application/octet-stream',
        'application/javascript',
        '',
      ].map((type) => isTextContentType(type)),
    ).toEqual([true, true, true, true, true, false, false, false, false]);
    expect(isTextContentType(null)).toBe(false);
  });
});

describe('responseExcerpt', () => {
  it('scrubs the body and keeps it whole when short', () => {
    expect(
      responseExcerpt('{"error":"bad token abc"}', (text) => text.replace('abc', '[x]')),
    ).toEqual({ data: '{"error":"bad token [x]"}' });
  });

  it('cuts it at 4096 characters and marks it truncated', () => {
    const excerpt = responseExcerpt('e'.repeat(5000), (text) => text);
    expect(excerpt?.data).toHaveLength(RESPONSE_EXCERPT_MAX_LENGTH);
    expect(excerpt?.data_truncated).toBe(true);
  });

  it('gives nothing for an empty body', () => {
    expect(responseExcerpt('', (text) => text)).toBeUndefined();
  });
});

describe('httpClientErrorEvent', () => {
  it('names the method, the path template and the status, and groups by them', () => {
    const event = httpClientErrorEvent(
      { url: 'https://api.shop.test/pm_upload_bulk/42?x=1', method: 'post', status: 500 },
      'angular.http',
    );
    expect(event).toEqual({
      level: 'error',
      exception: {
        values: [
          {
            type: 'Error',
            value: 'POST /pm_upload_bulk/{id} → 500',
            mechanism: { type: 'angular.http', handled: false, synthetic: true },
          },
        ],
      },
      transaction: 'POST /pm_upload_bulk/{id}',
      fingerprint: ['{{ default }}', 'POST', '/pm_upload_bulk/{id}', '500'],
      request: { url: 'https://api.shop.test/pm_upload_bulk/42?x=1', method: 'POST' },
      contexts: { response: { status_code: 500 } },
    });
  });

  it('carries the response excerpt and the trace of the request when given', () => {
    const event = httpClientErrorEvent(
      {
        url: '/orders',
        method: 'GET',
        status: 503,
        response: { data: 'x', data_truncated: true },
        trace: { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16) },
      },
      'http.client',
    );
    expect(event.contexts).toEqual({
      response: { status_code: 503, data: 'x', data_truncated: true },
      trace: { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16) },
    });
  });
});
