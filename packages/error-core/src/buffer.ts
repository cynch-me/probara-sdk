import type { Schedule } from './transport.js';

export interface BufferLimits {
  /** The most items sent together. */
  maxItems: number;
  /** The estimated size that sends them before. */
  maxBytes: number;
  /** The most items held while the connection is busy. */
  maxQueued: number;
}

/** How long the first item of a buffer waits for others. */
export const BUFFER_DELAY_MS = 5000;

export interface Buffered<T> {
  value: T;
  size: number;
}

export interface BufferOptions<T> extends BufferLimits {
  schedule: Schedule;
  isBusy: () => boolean;
  /** Calls back once the connection has room. */
  whenFree: (callback: () => void) => void;
  send: (items: readonly Buffered<T>[]) => void;
  overflow: (item: Buffered<T>) => void;
}

/** Items of one signal waiting to be sent together. */
export interface Buffer<T> {
  add(item: Buffered<T>): void;
  /** Sends what is held; while the connection is busy, once it has room. */
  drain(): void;
  /** Sends what is held in `ms`, however many times it is asked meanwhile. */
  drainWithin(ms: number): void;
  remove(matches: (value: T) => boolean): void;
  readonly size: number;
}

export function createBuffer<T>(options: BufferOptions<T>): Buffer<T> {
  let items: Buffered<T>[] = [];
  let bytes = 0;
  let cancel: (() => void) | undefined;
  let waiting = false;
  let soon = false;

  function wait(ms: number): void {
    cancel?.();
    cancel = options.schedule(() => {
      cancel = undefined;
      drain();
    }, ms);
  }

  function batch(): Buffered<T>[] {
    let count = 0;
    let size = 0;
    while (count < items.length && count < options.maxItems && size < options.maxBytes) {
      size += items[count]?.size ?? 0;
      count += 1;
    }
    bytes -= size;
    return items.splice(0, count);
  }

  function drain(): void {
    while (items.length > 0) {
      if (options.isBusy()) {
        if (waiting) return;
        waiting = true;
        options.whenFree(() => {
          waiting = false;
          drain();
        });
        return;
      }
      options.send(batch());
    }
    cancel?.();
    cancel = undefined;
    soon = false;
  }

  return {
    add(item) {
      if (items.length >= options.maxQueued) {
        options.overflow(item);
        return;
      }
      items.push(item);
      bytes += item.size;
      if (items.length >= options.maxItems || bytes >= options.maxBytes) drain();
      else if (cancel === undefined) wait(BUFFER_DELAY_MS);
    },
    drain,
    drainWithin(ms) {
      if (soon || items.length === 0) return;
      soon = true;
      wait(ms);
    },
    remove(matches) {
      items = items.filter((item) => !matches(item.value));
      bytes = items.reduce((sum, item) => sum + item.size, 0);
    },
    get size() {
      return items.length;
    },
  };
}
