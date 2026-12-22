import { attempt } from '../lifecycle.js';
import { observe, type Answer, type ModelSpan } from './model-call.js';
import { methodOf, objectOf } from './values.js';

export interface AnswerReader {
  add(chunk: unknown): void;
  answer(): Answer;
}

export class StreamWatch {
  readonly #read = (): Answer => this.reader.answer();
  #signal: AbortSignal | undefined;

  constructor(
    readonly call: ModelSpan,
    readonly reader: AnswerReader,
  ) {}

  value(chunk: unknown): void {
    if (!this.call.isOpen) return;
    this.call.chunk();
    attempt(() => {
      this.reader.add(chunk);
    });
  }

  stopWith(signal: AbortSignal): void {
    this.#signal = signal;
    const stop = (): void => {
      this.stopped();
    };
    signal.addEventListener('abort', stop, { once: true });
  }

  done(): void {
    if (this.#signal?.aborted === true) this.stopped();
    else this.call.finish(this.#read);
  }

  stopped(): void {
    if ((attempt(this.#read)?.finishReasons ?? []).length > 0) this.call.finish(this.#read);
    else this.call.cancel(this.#read);
  }

  failed(error: unknown): void {
    this.call.fail(error, this.#read);
  }
}

type Method = (...args: unknown[]) => unknown;

function follow(
  target: object,
  name: PropertyKey,
  change: (original: Method, args: unknown[]) => unknown,
): void {
  const original = (target as Record<PropertyKey, unknown>)[name];
  if (typeof original !== 'function') return;
  Object.defineProperty(target, name, {
    configurable: true,
    writable: true,
    value: (...args: unknown[]) =>
      change((...given) => Reflect.apply(original, target, given) as unknown, args),
  });
}

function followReads(
  target: object,
  name: string,
  watch: StreamWatch,
  within: (run: () => unknown) => unknown,
): void {
  follow(target, name, (original, args) =>
    observe(
      within(() => original(...args)),
      (result) => {
        const { done, value } = objectOf(result);
        if (done === true) watch.done();
        else watch.value(value);
      },
      (error) => {
        watch.failed(error);
      },
    ),
  );
}

export function followIterator(
  iterator: object,
  watch: StreamWatch,
  within: (run: () => unknown) => unknown = (run) => run(),
): void {
  followReads(iterator, 'next', watch, within);
  for (const name of ['return', 'throw']) {
    follow(iterator, name, (original, args) => {
      if (name === 'throw') watch.failed(args[0]);
      const result = within(() => original(...args));
      watch.stopped();
      return result;
    });
  }
}

export function followReadable(
  stream: object,
  watch: StreamWatch,
  within: (run: () => unknown) => unknown = (run) => run(),
): void {
  follow(stream, 'getReader', (original, args) => {
    const reader = original(...args) as object;
    followReads(reader, 'read', watch, within);
    follow(reader, 'cancel', (cancel, given) => {
      watch.stopped();
      return cancel(...given);
    });
    return reader;
  });
  for (const name of [Symbol.asyncIterator, 'values']) {
    follow(stream, name, (original, args) => {
      const iterator = original(...args) as object;
      if (iterator !== stream) followIterator(iterator, watch, within);
      return iterator;
    });
  }
  follow(stream, 'cancel', (original, args) => {
    watch.stopped();
    return original(...args);
  });
  for (const name of ['tee', 'pipeTo', 'pipeThrough']) {
    follow(stream, name, (original, args) => {
      watch.done();
      return original(...args);
    });
  }
}

export function watchedReadable(
  stream: ReadableStream<unknown>,
  watch: StreamWatch,
): ReadableStream<unknown> {
  const reader = stream.getReader();
  return new ReadableStream<unknown>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            watch.done();
            controller.close();
          } else {
            watch.value(value);
            controller.enqueue(value);
          }
        } catch (error) {
          watch.failed(error);
          controller.error(error);
        }
      },
      cancel(reason) {
        watch.stopped();
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

export function followStream(value: unknown, watch: StreamWatch): boolean {
  if (typeof value !== 'object' || value === null) return false;
  if (methodOf(value, 'iterator') !== undefined) {
    const { signal } = objectOf(objectOf(value)['controller']);
    if (signal instanceof AbortSignal) watch.stopWith(signal);
    const starts = Object.hasOwn(value, Symbol.asyncIterator) ? Symbol.asyncIterator : 'iterator';
    follow(value, starts, (original, args) => {
      const iterator = original(...args) as object;
      followIterator(iterator, watch);
      return iterator;
    });
    return true;
  }
  if (methodOf(value, 'getReader') !== undefined) {
    followReadable(value, watch);
    return true;
  }
  if (methodOf(value, 'next') !== undefined && Symbol.asyncIterator in value) {
    followIterator(value, watch);
    return true;
  }
  return false;
}
