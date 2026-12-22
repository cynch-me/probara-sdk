/** Fastify 4 and 5, through the channel it publishes its instances on: spans for hooks and handlers. */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { Attributes, Client, Integration } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import {
  captureFrameworkError,
  isOwnHandler,
  recordingClient,
  traceStep,
  type FrameworkErrorOptions,
} from './framework.js';
import { attempt, instrumentation } from './lifecycle.js';
import type { AnyFunction } from './load.js';
import { insideRequest, nameRoute, stateOf } from './request.js';

export interface FastifyIntegrationOptions extends FrameworkErrorOptions {
  /** Whether the hooks of the app get spans, or the names of those that do: all unless given. */
  instrumentHooks?: boolean | readonly string[];
}

interface FastifyRequest {
  method: string;
  raw: object;
  body?: unknown;
  routeOptions?: { url?: string | undefined };
  /** The route before Fastify 4.10. */
  routerPath?: string;
}

interface FastifyInstance {
  pluginName?: string;
  addHook: (name: string, hook: AnyFunction) => unknown;
}

type RouteOptions = Record<string, unknown> & { url?: string; handler?: unknown };

/** The hooks that run while a request is served. */
const REQUEST_HOOKS = new Set([
  'onRequest',
  'preParsing',
  'preValidation',
  'preHandler',
  'preSerialization',
  'onSend',
  'onResponse',
  'onError',
  'onTimeout',
  'onRequestAbort',
]);

function inScope<T>(request: FastifyRequest, run: () => T): T {
  const state = stateOf(request.raw);
  return state === undefined ? run() : insideRequest(state, run);
}

function pluginOf(instance: FastifyInstance): string {
  return attempt(() => instance.pluginName) ?? 'fastify';
}

/** `hook`, recorded while the SDK runs; Fastify still sees whether it is asynchronous. */
function tracedHook(
  client: Client,
  name: string,
  type: 'hook' | 'route-hook',
  hook: AnyFunction,
): AnyFunction {
  if (isOwnHandler(hook)) return hook;
  const attributes: Attributes = {
    'sentry.origin': 'auto.http.fastify',
    'fastify.type': type,
    'hook.name': name,
    'hook.callback.name': hook.name === '' ? undefined : hook.name,
  };
  const run = (self: unknown, args: unknown[]): unknown => {
    if (recordingClient() !== client) return Reflect.apply(hook, self, args);
    const done = args.at(-1);
    const outside = client.scope;
    if (typeof done !== 'function') {
      return traceStep(client, { name, op: 'middleware', attributes }, (): unknown =>
        Reflect.apply(hook, self, args),
      );
    }
    let finish: (value?: unknown) => void = () => undefined;
    const finished = new Promise((resolve) => {
      finish = resolve;
    });
    stateOf((args[0] as FastifyRequest).raw)?.closing.add(finish);
    const then = (...given: unknown[]): unknown => {
      finish();
      return client.telemetry.scopes.run(outside, (): unknown =>
        Reflect.apply(done as AnyFunction, undefined, given),
      );
    };
    let returned: unknown;
    void traceStep(client, { name, op: 'middleware', attributes }, () => {
      returned = Reflect.apply(hook, self, [...args.slice(0, -1), then]);
      return returned instanceof Promise ? returned : finished;
    }).catch(() => undefined);
    return returned;
  };
  const traced =
    hook.constructor.name === 'AsyncFunction'
      ? async function (this: unknown, ...args: unknown[]): Promise<unknown> {
          return await run(this, args);
        }
      : function (this: unknown, ...args: unknown[]): unknown {
          return run(this, args);
        };
  return Object.defineProperties(traced, {
    name: { value: hook.name },
    length: { value: hook.length },
  });
}

function tracedHandler(client: Client, url: string, handler: AnyFunction): AnyFunction {
  const attributes: Attributes = {
    'sentry.origin': 'auto.http.fastify',
    'fastify.type': 'request-handler',
    'http.route': url,
  };
  return function (this: unknown, ...args) {
    const run = (): unknown => Reflect.apply(handler, this, args);
    return inScope(args[0] as FastifyRequest, () =>
      recordingClient() === client
        ? traceStep(client, { name: url, op: 'handler', attributes }, run)
        : run(),
    );
  };
}

function instrument(
  client: Client,
  options: FastifyIntegrationOptions,
  fastify: FastifyInstance,
): void {
  const { instrumentHooks = true } = options;
  const addHook = fastify.addHook;
  const own = (name: string, hook: AnyFunction): void => {
    Reflect.apply(addHook, fastify, [name, hook]);
  };
  const isTraced = (name: string): boolean =>
    REQUEST_HOOKS.has(name) &&
    (typeof instrumentHooks === 'boolean' ? instrumentHooks : instrumentHooks.includes(name));

  fastify.addHook = function (this: FastifyInstance, name, hook) {
    const traced =
      isTraced(name) && typeof hook === 'function'
        ? tracedHook(client, `${pluginOf(this)} - ${name}`, 'hook', hook)
        : hook;
    return Reflect.apply(addHook, this, [name, traced]);
  };
  own('onRequest', (request, _reply, done) => {
    if (currentClient() === client) {
      const { method, routeOptions } = request as FastifyRequest;
      attempt(() => {
        nameRoute(
          client,
          method,
          routeOptions === undefined ? (request as FastifyRequest).routerPath : routeOptions.url,
        );
      });
    }
    (done as () => void)();
  });
  own('onRoute', function (this: unknown, given) {
    const route = given as RouteOptions;
    const { url = '', handler } = route;
    if (typeof handler === 'function') {
      route.handler = tracedHandler(client, url, handler as AnyFunction);
    }
    const plugin = pluginOf(this as FastifyInstance);
    for (const name of REQUEST_HOOKS) {
      const hooks = route[name];
      if (!isTraced(name) || hooks === undefined || hooks === null) continue;
      const trace = (hook: unknown): unknown =>
        typeof hook === 'function'
          ? tracedHook(client, `${plugin} - ${name}`, 'route-hook', hook as AnyFunction)
          : hook;
      route[name] = Array.isArray(hooks) ? hooks.map(trace) : trace(hooks);
    }
  });
  own('onError', (request, _reply, error, done) => {
    if (currentClient() === client) {
      const { body } = request as FastifyRequest;
      inScope(request as FastifyRequest, () => {
        captureFrameworkError(client, 'fastify', error, {
          ...options,
          mechanism: 'auto.function.fastify',
          body,
        });
      });
    }
    (done as () => void)();
  });
}

/**
 * Names requests by their Fastify route, records a span for each hook and handler and sends the
 * errors they throw. On by default; add it to configure it.
 */
export function fastifyIntegration(options: FastifyIntegrationOptions = {}): Integration {
  return instrumentation('Fastify', (client) => {
    const onInstance = (message: unknown): void => {
      attempt(() => {
        if (currentClient() !== client) return;
        instrument(client, options, (message as { fastify: FastifyInstance }).fastify);
      });
    };
    subscribe('fastify.initialization', onInstance);
    return () => {
      unsubscribe('fastify.initialization', onInstance);
    };
  });
}
