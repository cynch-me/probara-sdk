/** What is read and written with the client of Firestore, and the runs of the functions of Firebase. */
import { startSpan, type Attributes, type Client, type Integration } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { stopAll, traceCalls } from './calls.js';
import { onFailure } from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';

const FIRESTORE_METHODS = ['addDoc', 'setDoc', 'updateDoc', 'deleteDoc', 'getDoc', 'getDocs'];

interface Reference {
  path?: unknown;
  firestore?: { app?: { options?: { projectId?: string } } };
}

/** The collections of a path, without the names of the documents between them. */
function collectionsOf({ path }: Reference): string | undefined {
  if (typeof path !== 'string') return undefined;
  return path
    .split('/')
    .filter((_name, index) => index % 2 === 0)
    .join('/');
}

function traceFirestore(client: Client): (() => void)[] {
  return FIRESTORE_METHODS.map((method) =>
    traceCalls(client, `firestore.${method}`, (_self, [given]) => {
      const reference = given as Reference;
      const collection = collectionsOf(reference);
      return {
        name: collection === undefined ? method : `${method} ${collection}`,
        op: 'db',
        attributes: {
          'sentry.origin': 'auto.db.firestore',
          'sentry.kind': 'client',
          'db.system.name': 'gcp.firestore',
          'db.namespace': reference.firestore?.app?.options?.projectId,
          'db.operation.name': method,
          'db.collection.name': collection,
        },
      };
    }),
  );
}

const FUNCTION_ORIGIN = 'auto.function.firebase';
const SERVICE = /pubsub|firestore|storage|database|dataconnect|remoteconfig|testlab|alerts|auth/;
const DATA_SOURCES = ['firestore', 'storage', 'database', 'dataconnect'];

/** What started a run: a request, or the service an event comes from. */
function describeRun([first, second]: readonly unknown[]): {
  name: string;
  attributes: Attributes;
} {
  const isRequest =
    typeof (second as { setHeader?: unknown } | undefined)?.setHeader === 'function';
  const type =
    (first as { type?: unknown } | undefined)?.type ??
    (second as { eventType?: unknown } | undefined)?.eventType;
  const service = isRequest ? 'https' : (SERVICE.exec(String(type).toLowerCase())?.[0] ?? 'event');
  const trigger = isRequest ? 'http' : DATA_SOURCES.includes(service) ? 'datasource' : service;
  return {
    name: `firebase.function.${service}`,
    attributes: {
      'sentry.origin': FUNCTION_ORIGIN,
      'faas.trigger': ['http', 'datasource', 'pubsub'].includes(trigger) ? trigger : 'other',
      'faas.name': process.env['FUNCTION_TARGET'] ?? process.env['K_SERVICE'],
      'cloud.provider': 'gcp',
      'cloud.account.id': process.env['GCLOUD_PROJECT'],
    },
  };
}

/** An error a callable function answers with on purpose says so with a status under 500. */
function isUnexpected(error: unknown): boolean {
  const { httpErrorCode } = (error ?? {}) as { httpErrorCode?: { status?: number } };
  return (httpErrorCode?.status ?? 500) >= 500;
}

function traceFunctions(client: Client): (() => void)[] {
  const capturing = (run: () => unknown): unknown =>
    onFailure(run, (error) => {
      if (currentClient() !== client || !isUnexpected(error)) return;
      client.captureException(error, { mechanism: { type: FUNCTION_ORIGIN, handled: false } });
    });
  /** Firebase answers the errors of these handlers itself: they go no further. */
  const watched = (handler: unknown): unknown => {
    if (typeof handler !== 'function') return handler;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      return capturing(() => Reflect.apply(handler, this, args));
    };
    return Object.defineProperty(wrapped, 'length', { value: handler.length });
  };
  const watch = (point: string): (() => void) =>
    onCall(point, (original, self, args) => Reflect.apply(original, self, args.map(watched)));
  return [
    onCall('firebase.run', (original, self, args) => {
      const run = Reflect.apply(original, self, args) as AnyFunction;
      return (...given: unknown[]) => {
        const start = (): unknown => run(...given);
        const described =
          currentClient() === client ? attempt(() => describeRun(given)) : undefined;
        if (described === undefined) return start();
        return startSpan({ ...described, op: 'function' }, () => capturing(start));
      };
    }),
    watch('firebase.answered'),
  ];
}

/**
 * Records what is read and written with the client of Firestore, never the documents, and the runs
 * of the functions of Firebase with the errors it answers. On by default while tracing is.
 */
export function firebaseIntegration(): Integration {
  return instrumentation('Firebase', (client) =>
    stopAll([...traceFirestore(client), ...traceFunctions(client)]),
  );
}
