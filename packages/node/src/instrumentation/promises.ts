/** Seeing how a promise of the app settles without answering for it. */
import { attempt } from './lifecycle.js';

type Method = (this: unknown, ...args: unknown[]) => unknown;

const ignore = (): undefined => undefined;

/** A promise as the platform makes them, without methods that a library or the app gave it. */
const isPlain = (value: object): boolean =>
  Object.getPrototypeOf(value) === Promise.prototype &&
  Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (own) => typeof own.value !== 'function' && own.get === undefined,
  );

/** The names of what `value` can be asked, but for what every object can. */
function methodsOf(value: object): PropertyKey[] {
  const names = new Set<PropertyKey>(['then', 'catch', 'finally']);
  let holder: object | null = value;
  while (holder !== null && holder !== Promise.prototype && holder !== Object.prototype) {
    for (const name of Reflect.ownKeys(holder)) {
      const member: unknown = Object.getOwnPropertyDescriptor(holder, name)?.value;
      if (typeof member === 'function' && name !== 'constructor') names.add(name);
    }
    holder = Object.getPrototypeOf(holder) as object | null;
  }
  return [...names];
}

/** Calls `asked` before the first method of `promise` the app calls. */
function whenAsked(promise: object, asked: () => void): void {
  for (const name of methodsOf(promise)) {
    const original = (promise as Record<PropertyKey, unknown>)[name] as Method;
    Object.defineProperty(promise, name, {
      configurable: true,
      writable: true,
      value(this: unknown, ...args: unknown[]) {
        asked();
        return Reflect.apply(original, this, args);
      },
    });
  }
}

/**
 * Tells how `promise` settles, and returns the one to give the app in its place. A handler of ours
 * would count as one of the app, and a failure that nobody awaits has to stay an unhandled
 * rejection: a promise of the platform is replaced by the next one of its chain, which fails too.
 * One of a class of its own is the same object, and the next one stands for it until it is asked.
 */
export function observe<T>(
  promise: T,
  succeeded: (value: unknown) => void,
  failed: (error: unknown) => void,
): T {
  const given = promise as object;
  const isPromise = given instanceof Promise;
  const next = (promise as PromiseLike<unknown>).then(
    (value) => {
      attempt(() => {
        succeeded(value);
      });
      return value;
    },
    (error: unknown) => {
      attempt(() => {
        failed(error);
      });
      if (isPromise) throw error;
    },
  );
  if (!isPromise) return promise;
  if (isPlain(given)) {
    return Object.defineProperties(next, Object.getOwnPropertyDescriptors(given)) as T;
  }
  const answered = (): void => {
    next.then(undefined, ignore);
  };
  const stands = attempt(() => {
    whenAsked(given, answered);
    return true;
  });
  if (stands !== true) answered();
  return promise;
}
