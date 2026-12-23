import { attempt } from '../lifecycle.js';
import { methodOf, objectOf, stringOf, type Json } from './values.js';

export const MAX_CONTENT_LENGTH = 100_000;
export const MAX_TEXT_LENGTH = 20_000;
const MAX_DEPTH = 16;
const MIN_BARE_MEDIA_LENGTH = 1000;
const MEDIA_KEYS: ReadonlySet<string> = new Set([
  'data',
  'blob',
  'image',
  'audio',
  'b64_json',
  'file_data',
  'imageBytes',
  'videoBytes',
]);
const TYPE_KEYS = ['media_type', 'mediaType', 'mimeType', 'mime_type', 'format', 'filename'];
const DATA_URL = /^data:([^;,]{0,100})[^,]{0,200};base64,/;
const BASE64 = /^[\w+/-]+={0,2}$/;

export function shorten(text: string, max = MAX_TEXT_LENGTH): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}[truncated ${String(text.length - max)} characters]`;
}

function mediaMarker(type: string | undefined, bytes: number): string {
  return `[media ${type ?? 'of unknown type'}, ${String(bytes)} bytes]`;
}

function textOrMarker(text: string, key: string, holder: Json): string {
  const url = DATA_URL.exec(text);
  if (url !== null) {
    return mediaMarker(url[1] || undefined, Math.floor(((text.length - url[0].length) * 3) / 4));
  }
  const type = TYPE_KEYS.map((name) => stringOf(holder[name])).find((name) => name !== undefined);
  const isMedia = MEDIA_KEYS.has(key) && type !== undefined;
  return (isMedia || text.length >= MIN_BARE_MEDIA_LENGTH) && BASE64.test(text)
    ? mediaMarker(type, Math.floor((text.length * 3) / 4))
    : shorten(text);
}

function clean(value: unknown, key: string, holder: Json, depth: number): unknown {
  if (typeof value === 'string') return textOrMarker(value, key, holder);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object' || value === null) return value;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return mediaMarker(stringOf(holder['mediaType']), value.byteLength);
  }
  if (depth >= MAX_DEPTH) return '[nested too deep]';
  if (Array.isArray(value)) return value.map((entry) => clean(entry, key, holder, depth + 1));
  const plain: unknown = methodOf(value, 'toJSON')?.call(value) ?? value;
  if (typeof plain !== 'object' || plain === null) return plain;
  if (Array.isArray(plain)) return clean(plain, key, holder, depth + 1);
  return Object.fromEntries(
    Object.entries(plain).map(([name, entry]) => [
      name,
      clean(entry, name, plain as Json, depth + 1),
    ]),
  );
}

export function encodeContent(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = attempt(() => clean(value, '', {}, 0)) ?? '[unreadable]';
  const text = typeof cleaned === 'string' ? cleaned : JSON.stringify(cleaned);
  return shorten(text, MAX_CONTENT_LENGTH);
}

export function encodeMessages(messages: readonly unknown[]): string | undefined {
  const kept: string[] = [];
  let left = MAX_CONTENT_LENGTH;
  for (const message of messages.toReversed()) {
    const encoded = attempt(() => JSON.stringify(clean(message, '', {}, 0)));
    let entry = encoded ?? '"[unreadable]"';
    if (kept.length === 0 && entry.length > left) {
      const content = shorten(entry);
      entry = JSON.stringify({ ...objectOf(message), parts: [{ type: 'text', content }] });
    }
    if (entry.length > left) break;
    left -= entry.length;
    kept.unshift(entry);
  }
  const omitted = messages.length - kept.length;
  if (omitted > 0) {
    const content = `[${String(omitted)} earlier messages omitted]`;
    kept.unshift(JSON.stringify({ role: 'system', parts: [{ type: 'text', content }] }));
  }
  return kept.length === 0 ? undefined : `[${kept.join()}]`;
}
