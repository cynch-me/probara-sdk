/** Nest 12: spans for its guards, interceptors, pipes, filters and route handlers. */
import {
  startInactiveSpan,
  startSpan,
  type Attributes,
  type Client,
  type Integration,
} from '@probara/error-core';
import { currentClient } from '../sdk.js';
import {
  captureFrameworkError,
  recordingClient,
  step,
  traceStep,
  type FrameworkErrorOptions,
} from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';
import { traceNestJobs } from './nest-jobs.js';
import { insideRequest, stateOf } from './request.js';

export type NestIntegrationOptions = FrameworkErrorOptions;

type EnhancerKind = 'guard' | 'pipe' | 'interceptor' | 'exception_filter';

function nameOf(instance: unknown): string {
  return attempt(() => (instance as object).constructor.name) || '<anonymous>';
}

function enhancer(kind: EnhancerKind, instance: unknown) {
  return {
    name: nameOf(instance),
    op: 'middleware',
    attributes: { 'sentry.origin': `auto.middleware.nestjs.${kind}`, 'nestjs.type': kind },
  };
}

/** Each of `instances` with `method` recorded, for one call: the instances stay as they are. */
function traceEach(
  client: Client,
  kind: EnhancerKind,
  instances: unknown,
  method: string,
): unknown {
  if (!Array.isArray(instances)) return instances;
  return instances.map((instance: Record<string, AnyFunction>) => ({
    [method]: (...args: unknown[]) =>
      traceStep(client, enhancer(kind, instance), () => instance[method]?.(...args)),
  }));
}

interface CallHandler {
  handle(): unknown;
}

interface Interceptor {
  intercept(context: unknown, next: CallHandler): unknown;
}

/** An interceptor whose span lasts until it hands over to what is next. */
function traceInterceptor(client: Client, instance: Interceptor, request: object): Interceptor {
  return {
    intercept: (context, next) =>
      step(client, enhancer('interceptor', instance), request, undefined, (current) => {
        const settle = (result: unknown): void => {
          if (!(result instanceof Promise)) {
            current.end();
            return;
          }
          result.then(
            () => {
              current.end();
            },
            () => {
              current.end('failed');
            },
          );
        };
        const result = instance.intercept(context, {
          handle: () => {
            current.end();
            return client.telemetry.scopes.run(current.outside, () => next.handle());
          },
        });
        settle(result);
        return result;
      }),
  };
}

interface Subscribable {
  subscribe(...args: unknown[]): { add(teardown: () => void): unknown };
}

function isSubscribable(value: unknown): value is Subscribable {
  return typeof (value as Partial<Subscribable> | undefined)?.subscribe === 'function';
}

/** Records what the interceptors do once the handler answered, when their result is read. */
function traceAfterRoute(client: Client, result: unknown, answeredAt: () => number | undefined) {
  if (!isSubscribable(result)) return result;
  const subscribe = result.subscribe.bind(result);
  const outside = client.scope;
  result.subscribe = (...args) => {
    const subscription = subscribe(...args);
    subscription.add(() => {
      attempt(() => {
        const startTime = answeredAt();
        if (startTime === undefined) return;
        client.telemetry.scopes.run(outside, () => {
          startInactiveSpan({
            ...enhancer('interceptor', undefined),
            name: 'Interceptors - After Route',
            startTime,
          }).end();
        });
      });
    });
    return subscription;
  };
  return result;
}

function interceptRoute(client: Client, original: AnyFunction, self: unknown, args: unknown[]) {
  const [interceptors, given, instance, callback, next, ...rest] = args as [
    Interceptor[] | undefined,
    [request: object],
    unknown,
    AnyFunction,
    () => Promise<unknown>,
    ...unknown[],
  ];
  let answered: number | undefined;
  const handler = async (): Promise<unknown> => {
    const attributes: Attributes = {
      'sentry.origin': 'auto.http.nestjs',
      'nestjs.type': 'handler',
      'nestjs.callback': callback.name,
    };
    try {
      return await traceStep(client, { name: callback.name, op: 'handler', attributes }, next);
    } finally {
      answered = client.telemetry.timestamp();
    }
  };
  const traced =
    interceptors?.map((interceptor) => traceInterceptor(client, interceptor, given[0])) ?? [];
  const result = Reflect.apply(original, self, [
    traced,
    given,
    instance,
    callback,
    handler,
    ...rest,
  ]);
  if (traced.length === 0) return result;
  const after = (value: unknown): unknown => traceAfterRoute(client, value, () => answered);
  return result instanceof Promise ? result.then(after) : after(result);
}

/** `filter` with `catch` recorded; it inherits all else, which Nest reads its metadata from. */
function traceFilter(client: Client, filter: unknown): unknown {
  if (typeof filter !== 'object' || filter === null) return filter;
  const { catch: original } = filter as { catch?: AnyFunction };
  if (typeof original !== 'function') return filter;
  return Object.create(filter, {
    catch: {
      value: (...args: unknown[]) =>
        recordingClient() === client
          ? traceStep(client, enhancer('exception_filter', filter), () =>
              Reflect.apply(original, filter, args),
            )
          : Reflect.apply(original, filter, args),
    },
  });
}

interface ArgumentsHost {
  getType?(): string;
  getArgByIndex(index: number): { raw?: object; body?: unknown } | undefined;
}

/**
 * Records the guards, interceptors, pipes, filters and handler each request runs through, the
 * scheduled methods, the listeners of events and the processors of BullMQ, and sends the errors no
 * filter of the app answers. On by default; add it to configure it. Since version 12
 * Nest is an ES module: start Node with `--import @probara/node/register`.
 */
export function nestIntegration(options: NestIntegrationOptions = {}): Integration {
  return instrumentation('Nest', (client) => {
    const isRecording = (): boolean => recordingClient() === client;
    const stops = [
      ...traceNestJobs(client, options),
      onCall('nest.create', (original, self, args) => {
        if (currentClient() !== client) return Reflect.apply(original, self, args);
        const attributes: Attributes = {
          'sentry.origin': 'auto.http.nestjs',
          'nestjs.type': 'app_creation',
          'nestjs.module': (args[0] as { name?: string } | undefined)?.name,
        };
        return startSpan({ name: 'Create Nest App', op: 'function', attributes }, () =>
          Reflect.apply(original, self, args),
        );
      }),
      onCall('nest.route', (original, self, args) => {
        const run = Reflect.apply(original, self, args) as AnyFunction;
        const [instance, callback] = args as [object, AnyFunction];
        const controller = nameOf(instance);
        const attributes: Attributes = {
          'sentry.origin': 'auto.http.nestjs',
          'nestjs.type': 'request_context',
          'nestjs.controller': controller,
          'nestjs.callback': callback.name,
          'code.function.name': `${controller}.${callback.name}`,
        };
        const description = { name: `${controller}.${callback.name}`, op: 'function', attributes };
        return (...given: unknown[]) =>
          isRecording() ? traceStep(client, description, () => run(...given)) : run(...given);
      }),
      onCall('nest.guards', (original, self, [guards, ...rest]) =>
        Reflect.apply(original, self, [
          isRecording() ? traceEach(client, 'guard', guards, 'canActivate') : guards,
          ...rest,
        ]),
      ),
      onCall('nest.pipes', (original, self, [value, metadata, pipes, ...rest]) =>
        Reflect.apply(original, self, [
          value,
          metadata,
          isRecording() ? traceEach(client, 'pipe', pipes, 'transform') : pipes,
          ...rest,
        ]),
      ),
      onCall('nest.interceptors', (original, self, args) =>
        isRecording()
          ? interceptRoute(client, original, self, args)
          : Reflect.apply(original, self, args),
      ),
      onCall('nest.filter', (original, self, args) =>
        traceFilter(client, Reflect.apply(original, self, args)),
      ),
      onCall('nest.error', (original, self, args) => {
        attempt(() => {
          const [error, host] = args as [unknown, ArgumentsHost];
          if (currentClient() !== client || (host.getType?.() ?? 'http') !== 'http') return;
          const request = host.getArgByIndex(0);
          const capture = (): void => {
            captureFrameworkError(client, 'nest', error, {
              ...options,
              mechanism: 'auto.http.nestjs.global_filter',
              body: request?.body,
            });
          };
          const state = stateOf(request?.raw ?? request);
          if (state === undefined) capture();
          else insideRequest(state, capture);
        });
        return Reflect.apply(original, self, args);
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  });
}
