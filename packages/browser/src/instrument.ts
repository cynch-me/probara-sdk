import {
  parseStackTrace,
  type Mechanism,
  type ProbaraEvent,
  type StackFrame,
} from '@probara/error-core';

export type InstrumentCapture = (error: unknown, mechanism: Mechanism) => void;

type Callback = (...args: unknown[]) => unknown;

let capture: InstrumentCapture | undefined;
let installed = false;
const listeners = new WeakMap<Callback, Callback>();

function nameOf(callback: Callback): string | undefined {
  return callback.name === '' ? undefined : callback.name;
}

function guarded(callback: Callback, data: Record<string, unknown>): Callback {
  return function (this: unknown, ...args: unknown[]): unknown {
    try {
      return callback.apply(this, args);
    } catch (error) {
      capture?.(error, { type: 'instrument', handled: false, data });
      throw error;
    }
  };
}

function handlerData(fn: string, callback: Callback): Record<string, unknown> {
  const handler = nameOf(callback);
  return handler === undefined ? { function: fn } : { function: fn, handler };
}

function wrapScheduler(name: 'setTimeout' | 'setInterval' | 'requestAnimationFrame'): void {
  const target = window as unknown as Record<string, unknown>;
  const original = target[name];
  if (typeof original !== 'function') return;
  const schedule = original as Callback;
  target[name] = function (this: unknown, callback: unknown, ...rest: unknown[]): unknown {
    const wrapped =
      typeof callback === 'function' ? guarded(callback as Callback, { function: name }) : callback;
    return schedule.call(this, wrapped, ...rest);
  };
}

function wrapEventTarget(): void {
  const prototype = EventTarget.prototype;
  type Listen = (this: EventTarget, type: string, listener: unknown, options?: unknown) => void;
  const add = Object.getOwnPropertyDescriptor(prototype, 'addEventListener')?.value as Listen;
  const remove = Object.getOwnPropertyDescriptor(prototype, 'removeEventListener')?.value as Listen;
  prototype.addEventListener = function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (typeof listener !== 'function') {
      add.call(this, type, listener, options);
      return;
    }
    const callback = listener as Callback;
    let wrapped = listeners.get(callback);
    if (wrapped === undefined) {
      wrapped = guarded(callback, handlerData('addEventListener', callback));
      listeners.set(callback, wrapped);
    }
    add.call(this, type, wrapped, options);
  };
  prototype.removeEventListener = function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    remove.call(this, type, listener, options);
    if (typeof listener !== 'function') return;
    const wrapped = listeners.get(listener as Callback);
    if (wrapped !== undefined) remove.call(this, type, wrapped, options);
  };
}

interface Location {
  filename: string;
  lineno: number;
  colno: number | undefined;
}

let wrapper: Location | null | undefined;

/**
 * Where the wrapper calls a callback, as the stacks of this runtime write it: read once from the
 * stack of a probe callback, whose caller is the wrapper. `null` when the stack does not say.
 */
function wrapperLocation(): Location | null {
  if (wrapper !== undefined) return wrapper;
  try {
    const probe = guarded(() => new Error().stack, {});
    const stack = probe();
    const frames = typeof stack === 'string' ? parseStackTrace(stack) : [];
    const caller = frames.at(-2);
    wrapper =
      caller?.filename === undefined || caller.lineno === undefined
        ? null
        : { filename: caller.filename, lineno: caller.lineno, colno: caller.colno };
  } catch {
    wrapper = null;
  }
  return wrapper;
}

function isWrapper(frame: StackFrame, location: Location): boolean {
  return (
    frame.filename === location.filename &&
    frame.lineno === location.lineno &&
    frame.colno === location.colno
  );
}

/** `event` without the frames of the SDK's callback wrapper, which are never the page's code. */
export function withoutWrapperFrames(event: ProbaraEvent): ProbaraEvent {
  if (!installed || event.exception === undefined) return event;
  const location = wrapperLocation();
  if (location === null) return event;
  const values = event.exception.values;
  if (!values.some((value) => value.stacktrace?.frames.some((frame) => isWrapper(frame, location))))
    return event;
  return {
    ...event,
    exception: {
      values: values.map((value) =>
        value.stacktrace === undefined
          ? value
          : {
              ...value,
              stacktrace: {
                frames: value.stacktrace.frames.filter((frame) => !isWrapper(frame, location)),
              },
            },
      ),
    },
  };
}

export function instrumentBrowserApis(onError: InstrumentCapture | undefined): void {
  capture = onError;
  if (installed || onError === undefined) return;
  installed = true;
  wrapScheduler('setTimeout');
  wrapScheduler('setInterval');
  wrapScheduler('requestAnimationFrame');
  wrapEventTarget();
}
