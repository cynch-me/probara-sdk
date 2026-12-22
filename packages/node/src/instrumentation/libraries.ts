/**
 * Which files of which libraries are changed as they load, and how: each method or function named
 * here asks the running SDK first, through the interceptor of its point, and is itself when there is none.
 */
import { AI_LIBRARIES } from './ai-libraries.js';
import { DATA_LIBRARIES, prototypeOf } from './data-libraries.js';
import type { AnyFunction, Interceptable, Tools } from './load.js';

export interface LibraryFile {
  /** The name of its package. */
  library: string;
  /** The folder of the package the file is in, when it is another. */
  folder?: string;
  /** The integration that follows it. */
  integration: string;
  /** Matches the path of the file, with forward slashes, from its `node_modules` folder. */
  file: RegExp;
  /** What an ES module of it declares that `change` reads; its exports, for a CommonJS one. */
  bindings: readonly string[];
  /** The ES module is minified: `bindings` are the names it exports. */
  minified?: boolean;
  /**
   * Changes what the file declares, and returns the bindings to replace. A replaced binding does
   * not reach who read it before, so the library must load after the SDK.
   */
  change(bindings: Record<string, unknown>, tools: Tools): Record<string, unknown> | undefined;
  replaces?: boolean;
  /** The `bindings` an ES module declares with `export const`, which are replaced too. */
  constants?: readonly string[];
  /** A file beside this one that only versions which publish their work by themselves have. */
  unlessBeside?: string;
  /** The first version that publishes its work by itself, when no file tells it. */
  publishesSince?: readonly [major: number, minor: number];
}

/** The path a router layer was mounted on, as written. */
export const MOUNT_PATH = Symbol.for('probara.express.path');

function keepMountPaths(router: Interceptable | undefined): void {
  const use = router?.['use'];
  if (router === undefined || typeof use !== 'function') return;
  router['use'] = function (this: { stack?: object[] }, ...args: unknown[]): unknown {
    const before = this.stack?.length ?? 0;
    const result: unknown = Reflect.apply(use, this, args);
    const [path] = args;
    const isPath = typeof [path].flat(Infinity)[0] !== 'function';
    for (const layer of this.stack?.slice(before) ?? []) {
      Object.defineProperty(layer, MOUNT_PATH, { value: isPath ? path : '/' });
    }
    return result;
  };
}

const express: LibraryFile[] = [
  {
    library: 'express',
    integration: 'Express',
    file: /\/express\/lib\/router\/layer\.js$/,
    bindings: ['default'],
    change({ default: layer }, { intercept }) {
      intercept(prototypeOf(layer), 'handle_request', 'express.layer');
      return undefined;
    },
  },
  {
    library: 'express',
    integration: 'Express',
    folder: 'router',
    file: /\/router\/lib\/layer\.js$/,
    bindings: ['default'],
    change({ default: layer }, { intercept }) {
      intercept(prototypeOf(layer), 'handleRequest', 'express.layer');
      return undefined;
    },
  },
  {
    library: 'express',
    integration: 'Express',
    file: /\/express\/lib\/router\/index\.js$/,
    bindings: ['default'],
    change({ default: router }) {
      keepMountPaths(router as Interceptable);
      return undefined;
    },
  },
  {
    library: 'express',
    integration: 'Express',
    folder: 'router',
    file: /\/node_modules\/router\/index\.js$/,
    bindings: ['default'],
    change({ default: router }) {
      keepMountPaths(prototypeOf(router));
      return undefined;
    },
  },
];

const koa: LibraryFile[] = [
  {
    library: 'koa',
    integration: 'Koa',
    file: /\/koa\/lib\/application\.js$/,
    bindings: ['default'],
    change({ default: application }, { intercept }) {
      intercept(prototypeOf(application), 'callback', 'koa.callback');
      intercept(prototypeOf(application), 'handleRequest', 'koa.request');
      return undefined;
    },
  },
];

/** A handler as Hono's router gets it: what runs, and the route it was written for. */
export interface HonoHandler {
  method: string;
  path: string;
  handler: AnyFunction;
}

type HonoRouter = Record<
  'add',
  (method: string, path: string, entry: [AnyFunction, unknown]) => void
>;
type HonoClass = new (...args: unknown[]) => { router: HonoRouter };

const hono: LibraryFile[] = [
  {
    library: 'hono',
    integration: 'Hono',
    file: /\/hono\/dist\/(?:cjs\/)?(?:hono|preset\/(?:tiny|quick))\.js$/,
    bindings: ['Hono'],
    replaces: true,
    change({ Hono: Original }, { ask }) {
      if (typeof Original !== 'function') return undefined;
      const Hono = class extends (Original as HonoClass) {
        constructor(...args: unknown[]) {
          super(...args);
          const { router } = this;
          const add = router.add.bind(router);
          router.add = (method, path, [handler, route]) => {
            const described: HonoHandler = { method, path, handler };
            add(method, path, [
              (...given) => ask('hono.handler', handler, described, given),
              route,
            ]);
          };
        }
      };
      Object.defineProperty(Hono, 'name', { value: 'Hono' });
      return { Hono };
    },
  },
];

interface HapiCore extends Interceptable {
  root?: unknown;
  events: { on(criteria: unknown, listener: (...args: unknown[]) => void): void };
}

const hapi: LibraryFile[] = [
  {
    library: '@hapi/hapi',
    integration: 'Hapi',
    file: /\/@hapi\/hapi\/lib\/core\.js$/,
    bindings: ['default'],
    change({ default: core }, { intercept, ask }) {
      const prototype = prototypeOf(core);
      const register = prototype?.['registerServer'];
      if (prototype === undefined || typeof register !== 'function') return undefined;
      prototype['registerServer'] = function (this: HapiCore, server: object): unknown {
        if (!(this.root instanceof Object)) {
          const methods = Object.getPrototypeOf(server) as Interceptable;
          intercept(methods, 'route', 'hapi.route');
          intercept(methods, 'ext', 'hapi.ext');
          this.events.on({ name: 'request', channels: ['error'] }, (...args) => {
            ask('hapi.error', () => undefined, this, args);
          });
        }
        return Reflect.apply(register as AnyFunction, this, [server]);
      };
      return undefined;
    },
  },
  {
    library: '@hapi/hapi',
    integration: 'Hapi',
    file: /\/@hapi\/hapi\/lib\/handler\.js$/,
    bindings: ['default'],
    change({ default: handler }, { intercept }) {
      intercept(handler as Interceptable, 'execute', 'hapi.execute');
      return undefined;
    },
  },
];

const NEST_METHODS: readonly (readonly [
  path: string,
  name: string,
  method: string,
  point: string,
  library?: string,
])[] = [
  ['nest-factory', 'NestFactoryStatic', 'create', 'nest.create'],
  ['router/router-execution-context', 'RouterExecutionContext', 'create', 'nest.route'],
  ['guards/guards-consumer', 'GuardsConsumer', 'tryActivate', 'nest.guards'],
  ['pipes/pipes-consumer', 'PipesConsumer', 'applyPipes', 'nest.pipes'],
  ['interceptors/interceptors-consumer', 'InterceptorsConsumer', 'intercept', 'nest.interceptors'],
  [
    'exceptions/base-exception-filter-context',
    'BaseExceptionFilterContext',
    'getFilterInstance',
    'nest.filter',
  ],
  ['exceptions/base-exception-filter', 'BaseExceptionFilter', 'catch', 'nest.error'],
  [
    'dist/schedule.explorer',
    'ScheduleExplorer',
    'wrapFunctionInTryCatchBlocks',
    'nest.schedule',
    '@nestjs/schedule',
  ],
  [
    'dist/event-subscribers.loader',
    'EventSubscribersLoader',
    'wrapFunctionInTryCatchBlocks',
    'nest.event',
    '@nestjs/event-emitter',
  ],
  [
    'dist/instrument/processor-decorator.service',
    'ProcessorDecoratorService',
    'decorate',
    'nest.processor',
    '@nestjs/bullmq',
  ],
];

const nest = NEST_METHODS.map(
  ([path, name, method, point, library = '@nestjs/core']): LibraryFile => ({
    library,
    integration: 'Nest',
    file: new RegExp(`/${library}/${path}\\.js$`),
    bindings: [name],
    change({ [name]: declared }, { intercept }) {
      intercept(prototypeOf(declared), method, point);
      return undefined;
    },
  }),
);

/** The functions of graphql 14 to 16; since 17 they publish what they do by themselves. */
const graphql = [
  'language/parser:parse',
  'validation/validate:validate',
  'execution/execute:execute',
  'execution/subscribe:subscribe',
  'subscription/subscribe:subscribe',
].map((place): LibraryFile => {
  const [path = '', name = ''] = place.split(':');
  return {
    library: 'graphql',
    integration: 'GraphQL',
    unlessBeside: '../diagnostics.js',
    file: new RegExp(`/graphql/${path}\\.m?js$`),
    bindings: [name],
    replaces: true,
    change({ [name]: declared }, { interceptable }) {
      if (typeof declared !== 'function') {
        return undefined;
      }
      return { [name]: interceptable(declared as AnyFunction, `graphql.${name}`) };
    },
  };
});

const orpc: LibraryFile[] = [
  {
    library: '@orpc/server',
    integration: 'ORPC',
    file: /\/@orpc\/server\/dist\/(?:shared\/server\.[\w-]+|procedure-client)\.m?js$/,
    bindings: ['executeProcedureInternal'],
    replaces: true,
    change({ executeProcedureInternal: execute }, { interceptable }) {
      return typeof execute === 'function'
        ? { executeProcedureInternal: interceptable(execute as AnyFunction, 'orpc.procedure') }
        : undefined;
    },
  },
];

const pino: LibraryFile = {
  library: 'pino',
  integration: 'Pino',
  file: /\/pino\/lib\/tools\.js$/,
  bindings: ['asJson'],
  replaces: true,
  publishesSince: [9, 10],
  change({ asJson }, { interceptable }) {
    return typeof asJson === 'function'
      ? { asJson: interceptable(asJson as AnyFunction, 'pino.asJson') }
      : undefined;
  },
};

export const LIBRARIES: readonly LibraryFile[] = [
  ...express,
  ...koa,
  ...hono,
  ...hapi,
  ...nest,
  ...graphql,
  ...orpc,
  pino,
  ...DATA_LIBRARIES,
  ...AI_LIBRARIES,
];
