/**
 * The Node SDK: `init` once, then uncaught exceptions and unhandled rejections are sent as events,
 * with the breadcrumbs of what led to them, the source around in-app frames, and the runtime, OS and
 * app they happened in. Each request handled through the middleware has a scope of its own.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { hostname } from 'node:os';
import {
  builtIn,
  createClient,
  getCurrentClient,
  resolveDataCollection,
  setCurrentClient,
  telemetryOptions,
  openFeatureHook,
  injectedRelease,
  isTracingEnabled,
  resolveIntegrations,
  parseDsn,
  propagationContextOf,
  Scope,
  checkInIdOf,
  suppressTracing,
  randomId,
  type Attachment,
  type Attributes,
  type AttributeValue,
  type AttributeWithUnit,
  type Breadcrumb,
  type CheckIn,
  type Client,
  type EventHint,
  type EventProcessor,
  type FeedbackInput,
  type Integration,
  type IntegrationsOption,
  type Level,
  type MonitorConfig,
  type Pattern,
  type ProbaraEvent,
  type ScopeData,
  type ScopeIsolation,
  type TelemetryOptions,
  type User,
} from '@probara/error-core';
import { processAttributes, withProcess } from './context.js';
import { instrumentFetch, setHttpErrorRules, type HttpErrorRules } from './fetch.js';
import { expressIntegration } from './instrumentation/express.js';
import { fastifyIntegration } from './instrumentation/fastify.js';
import { forgetMiddleware } from './instrumentation/framework.js';
import { graphqlIntegration } from './instrumentation/graphql.js';
import { hapiIntegration } from './instrumentation/hapi.js';
import { honoIntegration } from './instrumentation/hono.js';
import { httpIntegration, nodeFetchIntegration } from './instrumentation/http.js';
import { koaIntegration } from './instrumentation/koa.js';
import { awsLambdaWebIntegration } from './instrumentation/lambda-web.js';
import { attempt, stopInstrumentation } from './instrumentation/lifecycle.js';
import { installLoadHooks, librariesLoadedEarly } from './instrumentation/load.js';
import { nestIntegration } from './instrumentation/nest.js';
import { nitroIntegration } from './instrumentation/nitro.js';
import { postgresIntegration, neonIntegration } from './instrumentation/postgres.js';
import { mysqlIntegration, mysql2Integration } from './instrumentation/mysql.js';
import { postgresJsIntegration } from './instrumentation/postgres-js.js';
import { redisIntegration } from './instrumentation/redis.js';
import { mongoIntegration, mongooseIntegration } from './instrumentation/mongo.js';
import { prismaIntegration } from './instrumentation/prisma.js';
import { tediousIntegration } from './instrumentation/tedious.js';
import { clickhouseIntegration } from './instrumentation/clickhouse.js';
import {
  genericPoolIntegration,
  dataloaderIntegration,
  lruMemoizerIntegration,
} from './instrumentation/pools.js';
import { amqplibIntegration } from './instrumentation/amqplib.js';
import { kafkajsIntegration } from './instrumentation/kafkajs.js';
import { awsIntegration } from './instrumentation/aws.js';
import { firebaseIntegration } from './instrumentation/firebase.js';
import { orpcIntegration } from './instrumentation/orpc.js';
import { anthropicIntegration } from './instrumentation/ai/anthropic.js';
import { googleGenAiIntegration } from './instrumentation/ai/google-genai.js';
import { conversationIdIntegration } from './instrumentation/ai/conversation.js';
import { langChainIntegration } from './instrumentation/ai/langchain.js';
import { langGraphIntegration } from './instrumentation/ai/langgraph.js';
import { mcpIntegration } from './instrumentation/ai/mcp.js';
import { piAiIntegration } from './instrumentation/ai/pi-ai.js';
import { mastraIntegration } from './instrumentation/ai/mastra.js';
import { piDurableIntegration } from './instrumentation/ai/pi-durable.js';
import { tanStackAiIntegration } from './instrumentation/ai/tanstack-ai.js';
import { typeSafeIntegration } from './instrumentation/ai/typesafe.js';
import { vercelAiIntegration } from './instrumentation/ai/vercel-ai.js';
import { mistralIntegration } from './instrumentation/ai/mistral.js';
import {
  groqIntegration,
  openAiIntegration,
  togetherIntegration,
} from './instrumentation/ai/openai.js';
import {
  installProcessHandlers,
  type UncaughtExceptionMode,
  type UnhandledRejectionMode,
} from './process.js';
import { eventLoopBlockIntegration, type EventLoopBlockOptions } from './event-loop-block.js';
import { localVariablesIntegration } from './local-variables.js';
import {
  childProcessIntegration,
  nodeSystemErrorIntegration,
  workerThreadsIntegration,
} from './node-errors.js';
import { createModuleNames, createModuleOfFile, type ModuleOfFile } from './module.js';
import { createModules } from './modules.js';
import { registerOpenTelemetry } from './opentelemetry.js';
import {
  createRequestSessions,
  SESSION_FLUSH_INTERVAL_MS,
  type RequestSessions,
} from './sessions.js';
import type { RequestBodySize } from './privacy.js';
import { createSourceContext } from './source.js';
import { spotlightIntegration, spotlightUrl, type SpotlightIntegration } from './spotlight.js';
import { forwardRequest, tunnelAmong, type ServedTunnel, type TunnelOptions } from './tunnel.js';
import { INGEST_KEY_HEADER, createNodeTransport, type TransportFactory } from './transport.js';
import { VERSION } from './version.js';

/** The SDK name events carry. */
export const SDK_NAME = 'probara.javascript.node';

/** The most events sent a minute, unless `maxEventsPerMinute` says otherwise. */
export const DEFAULT_MAX_EVENTS_PER_MINUTE = 60;

/** How long `close` waits for the last events, unless told otherwise. */
export const DEFAULT_CLOSE_TIMEOUT_MS = 2000;

/** How often the counts of dropped events are sent. */
export const CLIENT_REPORT_INTERVAL_MS = 60_000;

/**
 * The built-in parts of the SDK, listed in `sdk.integrations`; `defaultIntegrations: false` turns
 * them all off, and the `integrations` function can leave some out.
 */
export const DEFAULT_INTEGRATION_NAMES: readonly string[] = Object.freeze([
  'InboundFilters',
  'Dedupe',
  'LinkedErrors',
  'OnUncaughtException',
  'OnUnhandledRejection',
  'NodeContext',
  'ContextLines',
  'Modules',
  'Http',
  'NodeFetch',
  'Express',
  'Fastify',
  'Hono',
  'Koa',
  'Hapi',
  'Nest',
  'GraphQL',
  'ORPC',
  'Nitro',
  'Postgres',
  'Mysql',
  'Mysql2',
  'PostgresJs',
  'Neon',
  'Redis',
  'Mongo',
  'Mongoose',
  'Prisma',
  'Tedious',
  'ClickHouse',
  'GenericPool',
  'Dataloader',
  'LruMemoizer',
  'Amqplib',
  'Kafkajs',
  'Aws',
  'Firebase',
  'OpenAI',
  'Anthropic',
  'GoogleGenAI',
  'Mistral',
  'Groq',
  'Together',
  'TypeSafe',
  'TanStackAI',
  'PiAi',
  'PiDurable',
  'Mastra',
  'VercelAI',
  'LangChain',
  'LangGraph',
  'Mcp',
  'ConversationId',
  'NodeSystemError',
  'ChildProcess',
  'WorkerThreads',
  'AwsLambdaWeb',
  'ProcessSession',
]);

/** The default integrations, as `integrations: (defaults) => …` receives them. */
export function getDefaultIntegrations(): Integration[] {
  return DEFAULT_INTEGRATION_NAMES.map((name) => CREATE[name]?.() ?? builtIn(name));
}

const CREATE: Readonly<Partial<Record<string, () => Integration>>> = {
  Http: httpIntegration,
  NodeFetch: nodeFetchIntegration,
  Express: expressIntegration,
  Fastify: fastifyIntegration,
  Hono: honoIntegration,
  Koa: koaIntegration,
  Hapi: hapiIntegration,
  Nest: nestIntegration,
  GraphQL: graphqlIntegration,
  ORPC: orpcIntegration,
  Nitro: nitroIntegration,
  Postgres: postgresIntegration,
  Mysql: mysqlIntegration,
  Mysql2: mysql2Integration,
  PostgresJs: postgresJsIntegration,
  Neon: neonIntegration,
  Redis: redisIntegration,
  Mongo: mongoIntegration,
  Mongoose: mongooseIntegration,
  Prisma: prismaIntegration,
  Tedious: tediousIntegration,
  ClickHouse: clickhouseIntegration,
  GenericPool: genericPoolIntegration,
  Dataloader: dataloaderIntegration,
  LruMemoizer: lruMemoizerIntegration,
  Amqplib: amqplibIntegration,
  Kafkajs: kafkajsIntegration,
  Aws: awsIntegration,
  Firebase: firebaseIntegration,
  OpenAI: openAiIntegration,
  Anthropic: anthropicIntegration,
  GoogleGenAI: googleGenAiIntegration,
  Mistral: mistralIntegration,
  Groq: groqIntegration,
  Together: togetherIntegration,
  TypeSafe: typeSafeIntegration,
  TanStackAI: tanStackAiIntegration,
  PiAi: piAiIntegration,
  PiDurable: piDurableIntegration,
  Mastra: mastraIntegration,
  VercelAI: vercelAiIntegration,
  LangChain: langChainIntegration,
  LangGraph: langGraphIntegration,
  Mcp: mcpIntegration,
  ConversationId: conversationIdIntegration,
  NodeSystemError: nodeSystemErrorIntegration,
  ChildProcess: childProcessIntegration,
  WorkerThreads: workerThreadsIntegration,
  AwsLambdaWeb: awsLambdaWebIntegration,
};

export interface NodeOptions extends TelemetryOptions {
  /** `https://<key>@<host>/1`: the project's ingest key and the Probara API. `PROBARA_DSN` unless given. */
  dsn?: string;
  /** Leaves the SDK off when false. */
  enabled?: boolean;
  /** Logs what the SDK does with events to the console, prefixed `[probara]`. `PROBARA_DEBUG` unless given. */
  debug?: boolean;
  /** `PROBARA_RELEASE`, then the release the bundler plugins inject, unless given. */
  release?: string;
  /** The build of the release, such as a platform or build number. */
  dist?: string;
  /** `PROBARA_ENVIRONMENT`, then `NODE_ENV`, unless given. */
  environment?: string;
  /** A URL that forwards envelopes to Probara instead of the DSN's. */
  tunnel?: string;
  /**
   * Sends a copy of everything to Spotlight, the local viewer: true, or its URL. For development
   * only. `PROBARA_SPOTLIGHT` unless given.
   */
  spotlight?: boolean | string;
  /** Sends envelopes your way: called once with the URL and headers to send them with. */
  transport?: TransportFactory;
  /** Sends the user's email and IP address, and request cookies and client IP headers; off unless true. */
  sendDefaultPii?: boolean;
  /** How deep extra, contexts, user and breadcrumb data are kept: 3 unless given. */
  normalizeDepth?: number;
  /** Truncates messages, exception values, breadcrumb messages and request URLs to this length. */
  maxValueLength?: number;
  /** Adds the stack of the call to messages and to captured values that are not errors. */
  attachStacktrace?: boolean;
  /** Sends the counts of events the SDK dropped, and why: on unless false. */
  sendClientReports?: boolean;
  /**
   * Counts each request this process serves as a release health session,
   * sent every minute and on `flush` and `close`, or the process itself when it serves none: on
   * unless false. Never sent without a release.
   */
  autoSessionTracking?: boolean;
  /** Only errors thrown from these files are sent, when given. */
  allowUrls?: readonly Pattern[];
  /** Errors thrown from these files are never sent. */
  denyUrls?: readonly Pattern[];
  /** The host name unless given. */
  serverName?: string;
  /**
   * The folder the app's paths start from, which frame modules are named from
   * (`src/routes/orders`): the working directory unless given.
   */
  appRoot?: string;
  /** The share of error events sent, from 0 to 1; all of them unless given. */
  sampleRate?: number;
  /** Errors never sent, on top of `ResizeObserver loop`, `AbortError` and `Script error.`. */
  ignoreErrors?: readonly Pattern[];
  /** Changes an event before it is sent, or drops it with `null`. */
  beforeSend?: (event: ProbaraEvent, hint: EventHint) => ProbaraEvent | null;
  /** Changes a breadcrumb before it is kept, or drops it with `null`. */
  beforeBreadcrumb?: (breadcrumb: Breadcrumb, hint?: unknown) => Breadcrumb | null;
  /** How many breadcrumbs an event carries at most: 100 unless given. */
  maxBreadcrumbs?: number;
  /** The most events sent a minute: 60 unless given. */
  maxEventsPerMinute?: number;
  initialScope?: ScopeData;
  /** What an uncaught exception does after it is sent: `exit` (code 1) unless given. */
  onUncaughtException?: UncaughtExceptionMode;
  /**
   * Called with the fatal error once its event was flushed, instead of exiting with code 1: the
   * uncaught exceptions of `exit` and the unhandled rejections of `strict`.
   */
  onFatalError?: (error: unknown) => void;
  /** What an unhandled rejection does after it is sent: `warn` (keep running) unless given. */
  onUnhandledRejection?: UnhandledRejectionMode;
  /**
   * Sends failed requests made with `fetch`, `node:http` or `node:https` to these URLs as events. HTTP 5xx are only breadcrumbs
   * unless their URL is one of `targets`; 400, 401 and 404 are never sent.
   */
  httpErrors?: HttpErrorRules;
  /**
   * How much of the body of a request handled through the middleware its events carry, as
   * `request.data`: `none`, `small` (1000 characters), `medium` (10,000) or `always`. Values of
   * secret-named keys (`password`, `token`, `apiKey`…) are replaced by `[Filtered]`. `medium`
   * unless given.
   */
  maxRequestBodySize?: RequestBodySize;
  /**
   * Integrations added to the defaults, or a function of the defaults that returns the list to
   * run: `(defaults) => defaults.filter((i) => i.name !== 'Modules')`.
   */
  integrations?: IntegrationsOption;
  /** `false` runs none of the built-in integrations, only those of `integrations`. */
  defaultIntegrations?: false;
  /**
   * Adds the local variables of in-app frames to the events of thrown errors (`vars`), read with the
   * V8 inspector: each exception thrown pauses the process briefly. Off unless true.
   */
  includeLocalVariables?: boolean;
  /**
   * Sends one `ApplicationNotResponding` event a process, with the stack of the main thread, when
   * the event loop blocks for `threshold` milliseconds (5000 unless given). Off unless given.
   */
  eventLoopBlock?: boolean | EventLoopBlockOptions;
  /**
   * Records as spans of this SDK those that libraries start through `@opentelemetry/api`, and hands
   * them the trace. For an app without an OpenTelemetry SDK of its own. Off unless true.
   */
  enableOpenTelemetrySetup?: boolean;
}

interface Active {
  client: Client;
  sessions: RequestSessions | undefined;
  sendDefaultPii: boolean;
  attachStacktrace: boolean;
  requestBodySize: RequestBodySize;
  automaticBodySize: RequestBodySize;
  ingest: readonly string[];
  dsn: string;
  tunnel: ServedTunnel | undefined;
  stop(): void;
}

let active: Active | undefined;

const nativeFetch = globalThis.fetch.bind(globalThis);

function env(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
}

/** `options` with what the environment says about the ones not given. */
function withEnvironment(options: NodeOptions): NodeOptions & { dsn: string } {
  const rate = Number(env('PROBARA_TRACES_SAMPLE_RATE') ?? Number.NaN);
  const isRateGiven = options.tracesSampleRate !== undefined || options.tracesSampler !== undefined;
  return {
    ...options,
    dsn: options.dsn ?? env('PROBARA_DSN') ?? '',
    debug: options.debug ?? /^(?:1|true|yes|on)$/i.test(env('PROBARA_DEBUG') ?? ''),
    ...(isRateGiven || !(rate >= 0 && rate <= 1) ? {} : { tracesSampleRate: rate }),
  };
}

/** The client of the running SDK, for the middleware. */
export function currentClient(): Client | undefined {
  return active?.client;
}

/** The request sessions of the running SDK, for the middleware; none when they are off. */
export function requestSessions(): RequestSessions | undefined {
  return active?.sessions;
}

export function sendsDefaultPii(): boolean {
  return active?.sendDefaultPii === true;
}

/** How much of a request body the middleware adds to events. */
export function requestBodySize(): RequestBodySize {
  return active?.requestBodySize ?? 'none';
}

/** How much of it events carry without the middleware: nothing unless the options ask for it. */
export function automaticBodySize(): RequestBodySize {
  return active?.automaticBodySize ?? 'none';
}

const warned = new Set<string>();

/** Says once which libraries the SDK cannot record, as they loaded before it. */
function warnOfEarlyLibraries(isOn: (integration: string) => boolean): void {
  for (const library of attempt(() => librariesLoadedEarly(isOn)) ?? []) {
    if (warned.has(library)) continue;
    warned.add(library);
    console.warn(
      `[probara] ${library} was loaded before the SDK, which cannot see all it does. Start the app with: node --import @probara/node/register`,
    );
  }
}

let starting: AsyncLocalStorage<Scope> | undefined;
let moduleOfFile: ModuleOfFile | undefined;

/** Names the modules of the running SDK's app, as its events do. */
export function appModuleOf(filename: string): string | undefined {
  return moduleOfFile?.(filename);
}

/** Where the scope of what runs is kept, for the channels that carry it by themselves. */
export function scopeStorage(): AsyncLocalStorage<Scope> | undefined {
  return starting;
}

/** The tunnel this server answers, if any, and the DSN it sends to. */
export function servedTunnel(): { tunnel: ServedTunnel; dsn: string } | undefined {
  const { tunnel, dsn } = active ?? {};
  return tunnel === undefined || dsn === undefined ? undefined : { tunnel, dsn };
}

/**
 * Passes on the envelope a page sent to `request`, for a framework that serves `Request` and
 * `Response`: only for the DSN of this SDK unless `allowedDsns` tells which.
 */
export function handleTunnelRequest(
  request: Request,
  options: TunnelOptions = {},
): Promise<Response> {
  const own = active === undefined ? [] : [active.dsn];
  return forwardRequest(request, options.allowedDsns ?? active?.tunnel?.allowedDsns ?? own);
}

/** Where the SDK sends what it captures: its requests there are never recorded. */
export function ingestUrls(): readonly string[] {
  return active?.ingest ?? [];
}

function stop(): void {
  const current = active;
  active = undefined;
  current?.stop();
}

/**
 * Starts error monitoring in this process. A second call replaces the first. A DSN that cannot be
 * read leaves the SDK off; nothing here throws.
 */
export function init(given: NodeOptions = {}): void {
  stop();
  const options = withEnvironment(given);
  const log =
    options.debug === true
      ? (message: string) => {
          console.warn(`[probara] ${message}`);
        }
      : undefined;
  if (options.enabled === false) {
    log?.('The SDK is off: enabled is false.');
    return;
  }
  const dsn = parseDsn(options.dsn);
  if (dsn === null) {
    log?.('The SDK is off: the DSN cannot be read.');
    return;
  }
  installLoadHooks({ modules: false });
  const integrations = resolveIntegrations(getDefaultIntegrations(), options);
  const collection = resolveDataCollection(options.dataCollection, options.sendDefaultPii === true);
  const variables =
    options.includeLocalVariables === true
      ? (options.dataCollection?.stackFrameVariables ?? true)
      : collection.stackFrameVariables;
  if (
    variables !== false &&
    !integrations.some((integration) => integration.name === 'LocalVariables')
  ) {
    integrations.push(localVariablesIntegration(variables));
  }
  const sidecarUrl = spotlightUrl(options.spotlight, env('PROBARA_SPOTLIGHT'));
  if (sidecarUrl !== undefined && !integrations.some(({ name }) => name === 'Spotlight')) {
    integrations.push(spotlightIntegration({ sidecarUrl }));
  }
  const on = (name: string): boolean =>
    integrations.some((integration) => integration.name === name);
  const storage = new AsyncLocalStorage<Scope>();
  starting = storage;
  const isolation: ScopeIsolation = {
    get: () => storage.getStore(),
    run: (scope, callback) => storage.run(scope, callback),
  };
  const serverName = options.serverName ?? safeHostname();
  const addSource = createSourceContext(collection.frameContextLines);
  const appRoot = options.appRoot ?? process.cwd();
  moduleOfFile = createModuleOfFile(appRoot);
  const nameModules = createModuleNames(moduleOfFile);
  const addModules = createModules(appRoot);
  const release = options.release ?? env('PROBARA_RELEASE') ?? injectedRelease();
  const transportOptions = {
    url: options.tunnel ?? dsn.endpoint,
    headers: { [INGEST_KEY_HEADER]: dsn.key },
  };
  const transport =
    options.transport?.(transportOptions) ?? createNodeTransport(transportOptions, nativeFetch);
  const environment = options.environment ?? env('PROBARA_ENVIRONMENT') ?? env('NODE_ENV');
  if (
    options.eventLoopBlock !== undefined &&
    options.eventLoopBlock !== false &&
    !integrations.some((integration) => integration.name === 'EventLoopBlock')
  ) {
    integrations.push(
      eventLoopBlockIntegration(options.eventLoopBlock === true ? {} : options.eventLoopBlock, {
        ...transportOptions,
        base: {
          platform: 'node',
          ...(serverName === undefined ? {} : { server_name: serverName }),
          sdk: { name: SDK_NAME, version: VERSION },
          ...(release === undefined ? {} : { release }),
          ...(environment === undefined ? {} : { environment }),
          ...(options.dist === undefined ? {} : { dist: options.dist }),
          contexts: { runtime: { name: 'node', version: process.version } },
        },
      }),
    );
  }
  const spotlight = integrations.find((integration) => integration.name === 'Spotlight') as
    SpotlightIntegration | undefined;
  const hostAttributes: Attributes = processAttributes();
  let sessions: RequestSessions | undefined;
  const client = createClient({
    dsn: options.dsn,
    platform: 'node',
    sdk: {
      name: SDK_NAME,
      version: VERSION,
      packages: [{ name: 'npm:@probara/node', version: VERSION }],
    },
    integrations,
    send: (body) =>
      suppressTracing(() => {
        spotlight?.forward(body, nativeFetch);
        return transport.send(body);
      }),
    enrich: (event) => {
      let out = on('NodeContext') ? withProcess(event, serverName) : event;
      if (on('ContextLines')) out = suppressTracing(() => addSource(out));
      out = nameModules(out);
      return on('Modules') ? addModules(out) : out;
    },
    isolation,
    traceEachEvent: true,
    onCaptured: (event) => {
      sessions?.captured(event);
    },
    telemetryAttributes: () => (serverName === undefined ? {} : { 'server.address': serverName }),
    segmentAttributes: () => (on('NodeContext') ? hostAttributes : {}),
    ...telemetryOptions(options),
    maxEventsPerMinute: options.maxEventsPerMinute ?? DEFAULT_MAX_EVENTS_PER_MINUTE,
    ...(release === undefined ? {} : { release }),
    ...(log === undefined ? {} : { log }),
    ...(options.dist === undefined ? {} : { dist: options.dist }),
    ...(options.tunnel === undefined ? {} : { tunnel: options.tunnel }),
    ...(options.allowUrls === undefined ? {} : { allowUrls: options.allowUrls }),
    ...(options.denyUrls === undefined ? {} : { denyUrls: options.denyUrls }),
    ...(options.sendDefaultPii === undefined ? {} : { sendDefaultPii: options.sendDefaultPii }),
    ...(options.normalizeDepth === undefined ? {} : { normalizeDepth: options.normalizeDepth }),
    ...(options.maxValueLength === undefined ? {} : { maxValueLength: options.maxValueLength }),
    ...(options.attachStacktrace === undefined
      ? {}
      : { attachStacktrace: options.attachStacktrace }),
    ...(options.sendClientReports === undefined
      ? {}
      : { sendClientReports: options.sendClientReports }),
    ...(environment === undefined ? {} : { environment }),
    ...(options.sampleRate === undefined ? {} : { sampleRate: options.sampleRate }),
    ...(options.ignoreErrors === undefined ? {} : { ignoreErrors: options.ignoreErrors }),
    ...(options.beforeSend === undefined ? {} : { beforeSend: options.beforeSend }),
    ...(options.beforeBreadcrumb === undefined
      ? {}
      : { beforeBreadcrumb: options.beforeBreadcrumb }),
    ...(options.maxBreadcrumbs === undefined ? {} : { maxBreadcrumbs: options.maxBreadcrumbs }),
    ...(options.initialScope === undefined ? {} : { initialScope: options.initialScope }),
  });
  if (client === null) return;
  const sentryTrace = env('PROBARA_TRACE');
  if (sentryTrace !== undefined) {
    const baggage = env('PROBARA_BAGGAGE');
    client.updateScope((scope) => {
      scope.setPropagationContext(propagationContextOf(client, { sentryTrace, baggage }));
    });
  }
  const traces = isTracingEnabled(client.telemetry.options);
  // The logs of Pino are sent without tracing too.
  warnOfEarlyLibraries((integration) => (traces || integration === 'Pino') && on(integration));
  if (options.autoSessionTracking !== false) {
    sessions = createRequestSessions(client, on('ProcessSession'));
  }

  setHttpErrorRules(client, options.httpErrors);
  const restoreFetch = on('NodeFetch')
    ? instrumentFetch(() => (active?.client === client ? client : undefined))
    : () => undefined;
  const uninstall = installProcessHandlers(
    {
      on: (event, listener) => process.on(event, listener),
      off: (event, listener) => process.off(event, listener),
      listenerCount: (event) => process.listenerCount(event),
      exit: (code) => process.exit(code),
    },
    {
      capture(error, mechanism, level) {
        client.withScope((scope) => {
          scope.setLevel(level);
          client.captureException(error, { mechanism });
        });
      },
      flush: (timeoutMs) => flushClient(client, timeoutMs),
      log(message, error) {
        console.error(`[probara] ${message}`, error);
      },
    },
    {
      onUncaughtException: options.onUncaughtException ?? 'exit',
      onUnhandledRejection: options.onUnhandledRejection ?? 'warn',
      uncaughtExceptions: on('OnUncaughtException'),
      unhandledRejections: on('OnUnhandledRejection'),
      ...(options.onFatalError === undefined ? {} : { onFatalError: options.onFatalError }),
    },
  );
  log?.(
    `Initialized ${SDK_NAME} ${VERSION} with integrations: ${integrations.map((integration) => integration.name).join(', ') || 'none'}`,
  );

  const reportTimer = setInterval(() => {
    client.sendClientReport();
  }, CLIENT_REPORT_INTERVAL_MS);
  reportTimer.unref();
  const sessionTimer =
    sessions === undefined
      ? undefined
      : setInterval(() => {
          sessions.flush();
        }, SESSION_FLUSH_INTERVAL_MS);
  sessionTimer?.unref();

  const drain = (): void => {
    sessions?.endProcess();
    void client.flush();
  };
  process.on('beforeExit', drain);
  setCurrentClient(client);
  const unregister =
    options.enableOpenTelemetrySetup === true ? registerOpenTelemetry() : () => undefined;
  if (unregister === undefined) {
    log?.('The app registered an OpenTelemetry SDK, so enableOpenTelemetrySetup does nothing.');
  }

  active = {
    client,
    sessions,
    sendDefaultPii: options.sendDefaultPii === true,
    attachStacktrace: options.attachStacktrace === true,
    ...bodySizes(options),
    ingest: [transportOptions.url, dsn.endpoint, dsn.otlpTraces],
    dsn: options.dsn,
    tunnel: tunnelAmong(integrations),
    stop() {
      clearInterval(reportTimer);
      clearInterval(sessionTimer);
      process.off('beforeExit', drain);
      if (getCurrentClient() === client) setCurrentClient(undefined);
      restoreFetch();
      unregister?.();
      stopInstrumentation(client);
      forgetMiddleware();
      uninstall();
    },
  };
}

function bodySizes({
  dataCollection,
  maxRequestBodySize,
}: NodeOptions): Pick<Active, 'requestBodySize' | 'automaticBodySize'> {
  const asked = dataCollection?.httpBodies?.includes('incomingRequest');
  if (asked === false) return { requestBodySize: 'none', automaticBodySize: 'none' };
  return {
    requestBodySize: maxRequestBodySize ?? 'medium',
    automaticBodySize: maxRequestBodySize ?? (asked === true ? 'medium' : 'none'),
  };
}

function safeHostname(): string | undefined {
  try {
    return hostname();
  } catch {
    return undefined;
  }
}

async function flushClient(client: Client, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([client.flush().then(() => true), timedOut]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves `true` once everything captured so far was sent or dropped, `false` when `timeoutMs`
 * passed first.
 */
export async function flush(timeoutMs = DEFAULT_CLOSE_TIMEOUT_MS): Promise<boolean> {
  const current = active;
  if (current === undefined) return true;
  current.sessions?.flush();
  return flushClient(current.client, timeoutMs);
}

/** Stops monitoring and puts `fetch` and the process back, after sending what was captured. */
export async function close(timeoutMs = DEFAULT_CLOSE_TIMEOUT_MS): Promise<boolean> {
  const current = active;
  if (current === undefined) return true;
  stop();
  current.sessions?.flush();
  current.client.sendClientReport();
  void current.client.retryQueued();
  const flushed = await flushClient(current.client, timeoutMs);
  current.client.stopRetries();
  return flushed;
}

/** Sends `exception` as a handled error; returns its event id, empty while the SDK is off. */
export function captureException(exception: unknown, hint?: EventHint): string {
  const current = active;
  if (current === undefined) return '';
  return current.client.captureException(
    exception,
    current.attachStacktrace ? { syntheticException: new Error(), ...hint } : hint,
  );
}

/** Sends `message` at `level` (`info` unless given); returns its event id. */
export function captureMessage(message: string, level?: Level): string {
  const current = active;
  if (current === undefined) return '';
  return current.client.captureMessage(
    message,
    level,
    current.attachStacktrace ? { syntheticException: new Error(message) } : {},
  );
}

/**
 * Sends a cron monitoring check-in, creating or updating the monitor when `monitorConfig` is
 * given; returns its `check_in_id`, to close an `in_progress` check-in with. The release and
 * environment are those of `init`.
 */
export function captureCheckIn(checkIn: CheckIn, monitorConfig?: MonitorConfig): string {
  const current = active;
  if (current === undefined) return checkInIdOf(checkIn) ?? randomId();
  return current.client.captureCheckIn(checkIn, monitorConfig);
}

/**
 * Runs `callback` as a run of the cron monitor `monitorSlug`: an `in_progress` check-in, then
 * `ok` or `error` with its duration once it returns, or once the promise it returns settles.
 * Returns what `callback` returns and rethrows what it throws.
 */
export function withMonitor<T>(
  monitorSlug: string,
  callback: () => T,
  monitorConfig?: MonitorConfig,
): T {
  const current = active;
  if (current === undefined) return callback();
  return current.client.withMonitor(monitorSlug, callback, monitorConfig);
}

/** What `captureFeedback` sends: the message, and who gave it and what it answers when known. */
export type NodeFeedback = Pick<
  FeedbackInput,
  'message' | 'name' | 'email' | 'associatedEventId' | 'url' | 'tags' | 'attachments'
>;

/**
 * Sends user feedback with the scope's tags and opaque user; never counted as an error event.
 * Returns its id, empty for an empty message or while the SDK is off.
 */
export function captureFeedback(feedback: NodeFeedback): string {
  const { message, name, email, associatedEventId, url, tags, attachments } = feedback;
  return (
    active?.client.captureFeedback({
      message,
      source: 'api',
      ...(name === undefined ? {} : { name }),
      ...(email === undefined ? {} : { email }),
      ...(associatedEventId === undefined ? {} : { associatedEventId }),
      ...(url === undefined ? {} : { url }),
      ...(tags === undefined ? {} : { tags }),
      ...(attachments === undefined ? {} : { attachments }),
    }) ?? ''
  );
}

/**
 * Records that the feature flag `name` evaluated to `result`: the next events of the current scope
 * (the request's, inside the middleware) list the last 100 flags evaluated in `contexts.flags`.
 */
export function addFeatureFlag(name: string, result: boolean): void {
  active?.client.updateScope((scope) => {
    scope.addFeatureFlag(name, result);
  });
}

/** An OpenFeature hook that records each boolean flag evaluated with `addFeatureFlag`. */
export function createOpenFeatureHook(): ReturnType<typeof openFeatureHook> {
  return openFeatureHook(addFeatureFlag);
}

/** Runs `processor` on every next event, after the integrations and before the scope's processors. */
export function addEventProcessor(processor: EventProcessor): void {
  active?.client.addEventProcessor(processor);
}

/** Sets up `integration` and runs it on the next events. */
export function addIntegration(integration: Integration): void {
  active?.client.addIntegration(integration);
}

/** Sends an event as given, with the scope added; returns its event id. */
export function captureEvent(event: ProbaraEvent, hint?: EventHint): string {
  return active?.client.captureEvent(event, hint) ?? '';
}

/** Sets the user of the next events in this scope, or clears it with `null`. */
export function setUser(user: User | null): void {
  active?.client.updateScope((scope) => {
    scope.setUser(user);
  });
}

/** Sends `attachment` with every later event of the current scope. */
export function addAttachment(attachment: Attachment): void {
  active?.client.updateScope((scope) => {
    scope.addAttachment(attachment);
  });
}

export function setTag(key: string, value: string | number | boolean): void {
  active?.client.updateScope((scope) => {
    scope.setTag(key, value);
  });
}

export function setTags(tags: Record<string, string | number | boolean>): void {
  active?.client.updateScope((scope) => {
    scope.setTags(tags);
  });
}

/** Sets an attribute of the next spans, logs and metrics of this scope. */
export function setAttribute(key: string, value: AttributeValue | AttributeWithUnit): void {
  active?.client.updateScope((scope) => {
    scope.setAttribute(key, value);
  });
}

export function setAttributes(attributes: Attributes): void {
  active?.client.updateScope((scope) => {
    scope.setAttributes(attributes);
  });
}

/** Sets a named context of the next events in this scope, or removes it with `null`. */
export function setContext(name: string, context: Record<string, unknown> | null): void {
  active?.client.updateScope((scope) => {
    scope.setContext(name, context);
  });
}

export function setExtra(key: string, value: unknown): void {
  active?.client.updateScope((scope) => {
    scope.setExtra(key, value);
  });
}

export function setExtras(extras: Record<string, unknown>): void {
  active?.client.updateScope((scope) => {
    scope.setExtras(extras);
  });
}

/** Every next event in this scope gets this level. */
export function setLevel(level: Level): void {
  active?.client.updateScope((scope) => {
    scope.setLevel(level);
  });
}

/** Groups the next events in this scope by these parts; `{{ default }}` stands for the usual grouping. */
export function setFingerprint(fingerprint: string[]): void {
  active?.client.updateScope((scope) => {
    scope.setFingerprint(fingerprint);
  });
}

/** The id of the last event captured; `undefined` before any, or while the SDK is off. */
export function lastEventId(): string | undefined {
  return active?.client.lastEventId();
}

/** The scope the next events get: the one `withScope` runs with, or the request's. */
export function getCurrentScope(): Scope {
  return active?.client.scope ?? new Scope();
}

/** The scope of the request the middleware runs, or of the process outside requests. */
export function getIsolationScope(): Scope {
  return active?.client.isolationScope ?? new Scope();
}

/** The scope under every other one: what it holds reaches all the process sends. */
export function getGlobalScope(): Scope {
  return active?.client.globalScope ?? new Scope();
}

export function addBreadcrumb(breadcrumb: Breadcrumb): void {
  active?.client.addBreadcrumb(breadcrumb);
}

/**
 * Runs `callback` with a copy of the current scope, which what it captures gets, including after
 * its `await`s: concurrent work keeps its own tags, user and breadcrumbs.
 */
export function withScope<T>(callback: (scope: Scope) => T): T {
  return active === undefined ? callback(new Scope()) : active.client.withScope(callback);
}

/**
 * Runs `callback` with a scope of its own, as a request gets: what is set inside, after its
 * `await`s too, reaches nothing outside. For the work of a queue, a schedule or a socket.
 */
export function withIsolationScope<T>(callback: (scope: Scope) => T): T {
  if (active === undefined) return callback(new Scope());
  const { client } = active;
  return client.withIsolationScope(() => callback(client.isolationScope));
}
