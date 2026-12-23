/** What an app waits for before its queries: a resource of generic-pool, a batch of dataloader. */
import type { Client, Integration, SpanLink } from '@probara/error-core';
import {
  callSpan,
  failCall,
  followPromise,
  inThisScope,
  isPromiseLike,
  traceCalls,
  withLastCallback,
} from './calls.js';
import { instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';
import { observe } from './promises.js';

/** Records how long the resources of generic-pool are waited for. On by default while tracing is. */
export function genericPoolIntegration(): Integration {
  return instrumentation('GenericPool', (client) =>
    traceCalls(client, 'generic-pool.acquire', () => ({
      name: 'generic-pool.acquire',
      op: 'db',
      attributes: { 'sentry.origin': 'auto.db.generic_pool' },
    })),
  );
}

interface Loader {
  name?: unknown;
  /** The batch that waits to be loaded; one that is being loaded once `hasDispatched`. */
  _batch?: { keys: object } | null;
  _batchLoadFn: AnyFunction;
}

function traceLoads(client: Client): () => void {
  const known = new WeakSet();
  /** The loads that wait for each batch, by the keys its function is called with. */
  const waiting = new WeakMap<object, SpanLink[]>();
  const describe = (loader: Loader, kind: string, links: readonly SpanLink[] = []) => ({
    name: ['dataloader.', kind, typeof loader.name === 'string' ? ` ${loader.name}` : ''].join(''),
    op: 'function',
    attributes: { 'sentry.origin': 'auto.db.dataloader' },
    links,
  });
  const followBatches = (loader: Loader): void => {
    const { _batchLoadFn: loadBatch } = loader;
    loader._batchLoadFn = function (this: unknown, ...args) {
      const run = (): unknown => Reflect.apply(loadBatch, this, args);
      const links = waiting.get(args[0] as object);
      const span = callSpan(client, () => describe(loader, 'batch', links));
      return span === undefined ? run() : followPromise(client, span, run);
    };
  };
  return onCall('dataloader.load', (original, self, args) => {
    const loader = self as Loader;
    if (!known.has(loader)) {
      known.add(loader);
      followBatches(loader);
    }
    const span = callSpan(client, () => describe(loader, 'load'));
    const loaded = Reflect.apply(original, self, args);
    if (span === undefined) return loaded;
    const keys = loader._batch?.keys;
    if (keys !== undefined) {
      const links = waiting.get(keys) ?? [];
      waiting.set(keys, links);
      links.push({ context: span.spanContext() });
    }
    if (!isPromiseLike(loaded)) {
      span.end();
      return loaded;
    }
    return observe(
      loaded,
      () => {
        span.end();
      },
      (error) => {
        failCall(span, error);
      },
    );
  });
}

/** Records the loads and batches of dataloader, linked. On by default while tracing is. */
export function dataloaderIntegration(): Integration {
  return instrumentation('Dataloader', traceLoads);
}

/**
 * Keeps the scope of who asks a function of lru-memoizer, whose callbacks run in that of whoever
 * asked first. It records no span. On by default while tracing is.
 */
export function lruMemoizerIntegration(): Integration {
  return instrumentation('LruMemoizer', (client) =>
    onCall('lru-memoizer.call', (original, self, given) => {
      const { args } = withLastCallback(given, (callback) => inThisScope(client, callback));
      return Reflect.apply(original, self, args);
    }),
  );
}
