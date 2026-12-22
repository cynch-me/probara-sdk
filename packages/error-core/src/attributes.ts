import { normalize } from './normalize.js';

export type AttributeValue =
  string | number | boolean | readonly string[] | readonly number[] | readonly boolean[];

/** A value with its unit, such as `{ value: 120, unit: 'millisecond' }`. */
export interface AttributeWithUnit {
  value: AttributeValue;
  unit?: string;
}

export type Attributes = Record<string, AttributeValue | AttributeWithUnit | undefined>;

export interface TypedAttribute {
  value: AttributeValue;
  type: 'string' | 'integer' | 'double' | 'boolean' | 'array';
  unit?: string;
}

export type TypedAttributes = Record<string, TypedAttribute>;

const NUMBER_BYTES = 8;
const LOOSE_DEPTH = 10;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** `text` with each lone surrogate, which UTF-8 cannot carry, replaced by U+FFFD. */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, '\uFFFD');
}

function isWithUnit(value: object): value is { value: unknown; unit?: string } {
  if (!('value' in value) || Array.isArray(value)) return false;
  const unit = (value as { unit?: unknown }).unit;
  return (
    (unit === undefined || typeof unit === 'string') &&
    Object.keys(value).every((key) => key === 'value' || key === 'unit')
  );
}

function sameTypeArray(value: readonly unknown[]): value is AttributeValue & readonly unknown[] {
  const [first] = value;
  const type = value.length === 0 ? 'string' : typeof first;
  if (type !== 'string' && type !== 'number' && type !== 'boolean') return false;
  return value.every(
    (item) => typeof item === type && (type !== 'number' || Number.isFinite(item)),
  );
}

function typedValue(value: unknown, clean: (text: string) => string): TypedAttribute | undefined {
  if (typeof value === 'string') return { value: clean(value), type: 'string' };
  if (typeof value === 'boolean') return { value, type: 'boolean' };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { value, type: Number.isSafeInteger(value) ? 'integer' : 'double' };
  }
  if (Array.isArray(value) && sameTypeArray(value)) {
    const items = value.map((item: unknown) => (typeof item === 'string' ? clean(item) : item));
    return { value: items as unknown as AttributeValue, type: 'array' };
  }
  return undefined;
}

function described(value: unknown): string {
  const plain = normalize(value, LOOSE_DEPTH);
  return typeof plain === 'string' ? plain : JSON.stringify(plain);
}

/**
 * The wire form of `attributes`. A value that has none (an object, NaN, an array of mixed types) is
 * left out, or sent as JSON text with `describe`.
 */
export function typedAttributes(
  attributes: Readonly<Record<string, unknown>>,
  clean: (text: string) => string,
  describe = false,
): TypedAttributes {
  const out: TypedAttributes = {};
  for (const [key, given] of Object.entries(attributes)) {
    if (given === undefined) continue;
    const held = typeof given === 'object' && given !== null && isWithUnit(given);
    const value = held ? given.value : given;
    const unit = held ? given.unit : undefined;
    if (value === undefined) continue;
    const typed =
      typedValue(value, clean) ??
      (describe ? { value: clean(described(value)), type: 'string' as const } : undefined);
    if (typed !== undefined) out[key] = unit === undefined ? typed : { ...typed, unit };
  }
  return out;
}

const CONTEXTS = ['browser', 'os', 'device', 'culture'];

/** The `browser`, `os`, `device` and `culture` contexts of events, as attributes. */
export function contextAttributes(
  contexts: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>,
): Attributes {
  return Object.fromEntries(
    CONTEXTS.flatMap((name) =>
      Object.entries(contexts[name] ?? {}).map(([key, value]) => [`${name}.${key}`, value]),
    ),
  ) as Attributes;
}

function bytesOf(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (typeof value === 'boolean') return 1;
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + bytesOf(item), 0);
  return NUMBER_BYTES;
}

/** The size Probara counts for `attributes`: the length of each key and of its value. */
export function attributesSize(attributes: TypedAttributes): number {
  let size = 0;
  for (const [key, attribute] of Object.entries(attributes)) {
    size += key.length + bytesOf(attribute.value);
  }
  return size;
}
