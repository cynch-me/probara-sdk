/** Captured values turned into exception values: errors with their causes, and anything thrown. */
import { parseStackTrace } from './stack.js';
import type { ExceptionValue, Mechanism } from './types.js';

/** How many causes of an error are followed. */
export const MAX_EXCEPTION_CAUSES = 5;

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  stack?: unknown;
  cause?: unknown;
}

function isErrorLike(value: unknown): value is ErrorLike {
  if (value instanceof Error) return true;
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ErrorLike).message === 'string' &&
    (typeof (value as ErrorLike).stack === 'string' ||
      typeof (value as ErrorLike).name === 'string')
  );
}

function typeOf(error: ErrorLike): string {
  if (typeof error.name === 'string' && error.name !== '') return error.name;
  const constructor = (error as { constructor?: { name?: unknown } }).constructor;
  return typeof constructor?.name === 'string' && constructor.name !== ''
    ? constructor.name
    : 'Error';
}

function fromError(error: ErrorLike): ExceptionValue {
  const value: ExceptionValue = {
    type: typeOf(error),
    value: typeof error.message === 'string' ? error.message : '',
  };
  const frames = typeof error.stack === 'string' ? parseStackTrace(error.stack) : [];
  if (frames.length > 0) value.stacktrace = { frames };
  return value;
}

function describe(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null) {
    const keys = Object.keys(value).sort().slice(0, 10);
    return keys.length === 0
      ? 'Object captured as exception'
      : `Object captured as exception with keys: ${keys.join(', ')}`;
  }
  return `Non-Error exception captured: ${String(value)}`;
}

function linkedOf(error: ErrorLike): [source: string, linked: unknown][] {
  const links: [string, unknown][] = [];
  const errors = (error as { errors?: unknown }).errors;
  if (Array.isArray(errors)) {
    errors.forEach((linked: unknown, index) => {
      links.push([`errors[${String(index)}]`, linked]);
    });
  }
  if (error.cause !== undefined) links.push(['cause', error.cause]);
  return links;
}

/**
 * The exception values of `captured`: the errors it links to (its `cause`, and the `errors` of an
 * `AggregateError`, depth first) before it, at most `MAX_EXCEPTION_CAUSES` of them, and `captured`
 * itself last, which carries `mechanism`. When there are linked errors, each value's mechanism
 * carries its `exception_id` and, for a linked one, the `parent_id` of the error that links to it
 * and its `source`; an error with `errors` is marked `is_exception_group`. A value that is not an
 * error becomes a synthetic `Error` describing it.
 */
export function exceptionValues(
  captured: unknown,
  mechanism: Mechanism,
  followLinked = true,
): ExceptionValue[] {
  if (!isErrorLike(captured)) {
    return [
      { type: 'Error', value: describe(captured), mechanism: { ...mechanism, synthetic: true } },
    ];
  }
  const values: ExceptionValue[] = [{ ...fromError(captured), mechanism: { ...mechanism } }];
  const seen = new Set<unknown>([captured]);
  const visit = (error: ErrorLike, parentId: number): void => {
    for (const [source, linked] of linkedOf(error)) {
      if (values.length > MAX_EXCEPTION_CAUSES) return;
      if (!isErrorLike(linked) || seen.has(linked)) continue;
      seen.add(linked);
      const exceptionId = values.length;
      values.push({
        ...fromError(linked),
        mechanism: {
          type: 'chained',
          handled: true,
          source,
          exception_id: exceptionId,
          parent_id: parentId,
        },
      });
      visit(linked, exceptionId);
    }
  };
  if (followLinked) visit(captured, 0);
  if (values.length === 1) return values;
  const [own] = values;
  if (own?.mechanism !== undefined) {
    own.mechanism.exception_id = 0;
    if (Array.isArray((captured as { errors?: unknown }).errors)) {
      own.mechanism.is_exception_group = true;
    }
  }
  return values.reverse();
}
