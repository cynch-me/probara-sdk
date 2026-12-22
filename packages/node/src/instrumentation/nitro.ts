/** What Nitro is made of tells through its tracing channels: h3, srvx and unstorage. */
import { tracingChannel } from 'node:diagnostics_channel';
import {
  type Attributes,
  type Client,
  type Integration,
  type RecordingSpan,
} from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { objectOf, stringOf } from './ai/values.js';
import { callSpan, stopAll } from './calls.js';
import { followChannel, type Outcome } from './channel.js';
import { captureFrameworkError, type FrameworkErrorOptions } from './framework.js';
import { attempt, instrumentation, serverSpan } from './lifecycle.js';
import { nameRoute } from './request.js';

export interface NitroIntegrationOptions extends FrameworkErrorOptions {
  /** Records the middleware: on unless false. */
  middleware?: boolean;
  /** Records what the storage reads and writes: on unless false. */
  storage?: boolean;
}

const HTTP_ORIGIN = 'auto.http.nitro';

interface H3Work {
  type?: 'middleware' | 'route';
  event?: {
    req?: { method?: string };
    context?: { matchedRoute?: { route?: string }; params?: unknown };
  };
}

interface SrvxWork {
  middleware?: { handler?: { name?: string } };
}

/** The route of the request; that of the pages, `/**`, says nothing of it. */
function routeOf({ event }: H3Work): string | undefined {
  const route = event?.context?.matchedRoute?.route;
  return route === '' || route === '/**' ? undefined : route;
}

function open(
  client: Client,
  name: string,
  op: string,
  attributes: Attributes,
): RecordingSpan | undefined {
  return callSpan(client, () => ({ name, op, attributes }));
}

function fail(span: RecordingSpan, outcome: Outcome): void {
  if ('error' in outcome) span.setStatus({ code: 2, message: 'internal_error' });
}

/** Names the request once h3 found its route, which it does after its own middleware started. */
function nameRequest(client: Client, work: H3Work): void {
  const route = routeOf(work);
  if (route === undefined) return;
  nameRoute(client, work.event?.req?.method, route);
  for (const [name, value] of Object.entries(objectOf(work.event?.context?.params))) {
    serverSpan()?.setAttribute(`url.path.parameter.${name}`, String(value));
  }
}

function followRequests(client: Client, options: NitroIntegrationOptions): () => void {
  const stop = followChannel(
    client,
    'h3.request',
    (context) => {
      const work = context as H3Work;
      if (work.type !== 'middleware') {
        const route = routeOf(work);
        const method = work.event?.req?.method ?? 'GET';
        const name = route === undefined ? method : `${method} ${route}`;
        return open(client, name, 'http.server.handler', {
          'sentry.origin': HTTP_ORIGIN,
          'http.route': route,
        });
      }
      if (options.middleware === false) return undefined;
      return open(client, 'middleware', 'middleware', {
        'sentry.origin': 'auto.middleware.nitro',
      });
    },
    fail,
  );
  const channel = tracingChannel<object, object>('h3.request');
  const onStart = (context: object): void => {
    if (currentClient() !== client || (context as H3Work).type === 'middleware') return;
    attempt(() => {
      nameRequest(client, context);
    });
  };
  const onError = (context: object): void => {
    if (currentClient() !== client) return;
    const { error }: Outcome = context;
    captureFrameworkError(client, 'nitro', thrownBy(error), {
      ...options,
      mechanism: HTTP_ORIGIN,
    });
  };
  channel.start.subscribe(onStart as (message: unknown) => void);
  channel.error.subscribe(onError as (message: unknown) => void);
  return () => {
    stop();
    channel.start.unsubscribe(onStart as (message: unknown) => void);
    channel.error.unsubscribe(onError as (message: unknown) => void);
  };
}

/** What the app threw: h3 wraps what is not an error of its own in one that says so. */
function thrownBy(error: unknown): unknown {
  const { unhandled, cause } = objectOf(error);
  return unhandled === true && cause !== undefined ? cause : error;
}

const STORAGE_OPS = {
  hasItem: 'cache.get',
  getItem: 'cache.get',
  getItemRaw: 'cache.get',
  getItems: 'cache.get',
  getKeys: 'cache.get',
  setItem: 'cache.put',
  setItemRaw: 'cache.put',
  setItems: 'cache.put',
  removeItem: 'cache.remove',
  clear: 'cache.remove',
} as const;

interface StorageWork {
  keys?: readonly string[];
  base?: string;
  driver?: { name?: string };
}

const isPresent = (value: unknown): boolean => value !== null && value !== undefined;

/** Whether what Nitro cached of a function or a handler can still be answered with. */
function isFresh(stored: unknown): boolean {
  const entry = typeof stored === 'string' ? (JSON.parse(stored) as unknown) : stored;
  const { value, expires } = objectOf(entry);
  const { status } = objectOf(value);
  if (!isPresent(value) || (typeof status === 'number' && status >= 400)) return false;
  return typeof expires !== 'number' || expires > Date.now();
}

function isHit(operation: string, key: string | undefined, result: unknown): boolean | undefined {
  if (operation === 'getKeys') return undefined;
  if (operation === 'hasItem') return result === true;
  if (Array.isArray(result)) return result.some((item) => isPresent(objectOf(item)['value']));
  if (!isPresent(result)) return false;
  if (key === undefined || !/^nitro:(?:functions|handlers):/i.test(key)) return true;
  return attempt(() => isFresh(result)) ?? false;
}

function followStorage(client: Client): (() => void)[] {
  return Object.entries(STORAGE_OPS).map(([operation, op]) =>
    followChannel(
      client,
      `unstorage.${operation}`,
      (context) => {
        const { keys = [], base, driver } = context as StorageWork;
        const sendsKeys = client.telemetry.dataCollection.databaseQueryData;
        return open(client, operation, op, {
          'sentry.origin': 'auto.cache.nitro',
          'db.operation.name': operation,
          'db.collection.name': stringOf(base?.replace(/:$/, '')),
          'db.system.name': driver?.name,
          'cache.key': sendsKeys && keys.length > 0 ? [...keys] : undefined,
        });
      },
      (span, outcome) => {
        fail(span, outcome);
        if (op !== 'cache.get' || 'error' in outcome) return;
        const [key] = (outcome as StorageWork).keys ?? [];
        span.setAttribute('cache.hit', isHit(operation, key, outcome.result));
      },
    ),
  );
}

/**
 * Names requests by the route of h3 2 that answers them, records its handlers and middleware, the
 * middleware of srvx and the storage, and sends the errors they throw. On by default; add it to
 * configure it. They publish what they do only with `tracingChannel: true` in the configuration of
 * Nitro, or the `tracing` plugin of each library.
 */
export function nitroIntegration(options: NitroIntegrationOptions = {}): Integration {
  return instrumentation('Nitro', (client) =>
    stopAll([
      followRequests(client, options),
      ...(options.middleware === false
        ? []
        : [
            followChannel(
              client,
              'srvx.middleware',
              (context) => {
                const name = (context as SrvxWork).middleware?.handler?.name;
                return open(client, stringOf(name) ?? 'middleware', 'middleware', {
                  'sentry.origin': 'auto.middleware.nitro',
                });
              },
              fail,
            ),
          ]),
      ...(options.storage === false ? [] : followStorage(client)),
    ]),
  );
}
