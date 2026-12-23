import { matches } from '@probara/error-core';
import type { NetworkBody, NetworkEntry } from '@probara/vis-capture';
import type { NetworkDetail } from './options.js';
import type { ReplaySpan } from './spans.js';

const MAX_BODY_LENGTH = 150_000;

export function allowsDetail(url: string, { allows, denies }: NetworkDetail): boolean {
  return matches(url, allows) && !matches(url, denies);
}

function pick(headers: Record<string, string>, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers)
      .map(([name, value]): [string, string] => [name.toLowerCase(), value])
      .filter(([name]) => names.includes(name)),
  );
}

function bodyOf(body: NetworkBody | null): Record<string, unknown> {
  if (body === null) return {};
  const { text, truncated } = body;
  if (text === null) return { _meta: { warnings: ['UNPARSEABLE_BODY_TYPE'] } };
  if (truncated || text.length > MAX_BODY_LENGTH) {
    return { body: text.slice(0, MAX_BODY_LENGTH), _meta: { warnings: ['TEXT_TRUNCATED'] } };
  }
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    return { body: text };
  }
}

function sideOf(
  headers: Record<string, string>,
  body: NetworkBody | null,
  detail: { names: readonly string[]; bodies: boolean } | undefined,
): Record<string, unknown> {
  const size = body?.size ?? Number(headers['content-length'] ?? Number.NaN);
  return {
    headers: detail === undefined ? {} : pick(headers, detail.names),
    ...(Number.isFinite(size) ? { size } : {}),
    ...(detail === undefined ? { _meta: { warnings: ['URL_SKIPPED'] } } : {}),
    ...(detail?.bodies === true ? bodyOf(body) : {}),
  };
}

export function requestSpan(entry: NetworkEntry, detail: NetworkDetail): ReplaySpan {
  const { kind, url, method, status, ts, durationMs } = entry;
  const allowed = allowsDetail(url, detail);
  const side = (
    names: readonly string[],
  ): { names: readonly string[]; bodies: boolean } | undefined =>
    allowed ? { names, bodies: detail.bodies } : undefined;
  return {
    op: `resource.${kind}`,
    description: url,
    start: ts / 1000,
    end: (ts + (durationMs ?? 0)) / 1000,
    data: {
      method,
      statusCode: status ?? 0,
      request: sideOf(entry.requestHeaders, entry.requestBody, side(detail.requestHeaders)),
      response: sideOf(entry.responseHeaders, entry.responseBody, side(detail.responseHeaders)),
    },
  };
}
