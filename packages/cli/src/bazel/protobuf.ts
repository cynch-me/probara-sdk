/** Reads the fields of a protocol buffer message: enough for the build events, without a library. */

/** The values of a message by field number: a varint, or the bytes of anything longer. */
export type ProtoFields = ReadonlyMap<number, readonly (bigint | Uint8Array)[]>;

const VARINT = 0;
const FIXED64 = 1;
const LENGTH_DELIMITED = 2;
const FIXED32 = 5;
const MAX_VARINT_BYTES = 10;

class ProtoError extends Error {
  override readonly name = 'ProtoError';
}

function readVarint(bytes: Uint8Array, start: number): { value: bigint; next: number } {
  let value = 0n;
  for (let index = 0; index < MAX_VARINT_BYTES; index += 1) {
    const byte = bytes[start + index];
    if (byte === undefined) throw new ProtoError('the message ends inside a number');
    value |= BigInt(byte & 0x7f) << BigInt(7 * index);
    if ((byte & 0x80) === 0) return { value, next: start + index + 1 };
  }
  throw new ProtoError('a number is too long');
}

function readBytes(bytes: Uint8Array, start: number, length: number): Uint8Array {
  const end = start + length;
  if (end > bytes.length) throw new ProtoError('the message ends inside a value');
  return bytes.subarray(start, end);
}

export function readFields(bytes: Uint8Array): ProtoFields {
  const fields = new Map<number, (bigint | Uint8Array)[]>();
  let position = 0;
  while (position < bytes.length) {
    const tag = readVarint(bytes, position);
    const field = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    position = tag.next;
    let value: bigint | Uint8Array;
    if (wireType === VARINT) {
      ({ value, next: position } = readVarint(bytes, position));
    } else if (wireType === LENGTH_DELIMITED) {
      const length = readVarint(bytes, position);
      value = readBytes(bytes, length.next, Number(length.value));
      position = length.next + value.length;
    } else if (wireType === FIXED64 || wireType === FIXED32) {
      value = readBytes(bytes, position, wireType === FIXED64 ? 8 : 4);
      position += value.length;
    } else {
      throw new ProtoError(`unknown wire type ${wireType}`);
    }
    const values = fields.get(field);
    if (values === undefined) fields.set(field, [value]);
    else values.push(value);
  }
  return fields;
}

/** The messages of a stream that writes the length of each before it; `cut` when the last is not whole. */
export function readDelimited(bytes: Uint8Array): { messages: Uint8Array[]; cut: boolean } {
  const messages: Uint8Array[] = [];
  let position = 0;
  while (position < bytes.length) {
    try {
      const length = readVarint(bytes, position);
      const message = readBytes(bytes, length.next, Number(length.value));
      messages.push(message);
      position = length.next + message.length;
    } catch {
      return { messages, cut: true };
    }
  }
  return { messages, cut: false };
}

export function numberField(fields: ProtoFields | undefined, field: number): number | undefined {
  const value = fields?.get(field)?.at(-1);
  return typeof value === 'bigint' ? Number(BigInt.asIntN(64, value)) : undefined;
}

export function textField(fields: ProtoFields | undefined, field: number): string | undefined {
  const value = fields?.get(field)?.at(-1);
  return value instanceof Uint8Array ? new TextDecoder().decode(value) : undefined;
}

export function messageFields(fields: ProtoFields | undefined, field: number): ProtoFields[] {
  return (fields?.get(field) ?? [])
    .filter((value) => value instanceof Uint8Array)
    .map((value) => readFields(value));
}

export function messageField(
  fields: ProtoFields | undefined,
  field: number,
): ProtoFields | undefined {
  return messageFields(fields, field).at(-1);
}
