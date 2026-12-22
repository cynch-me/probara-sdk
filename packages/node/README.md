# @probara/node

Error monitoring for Node.js with [Probara](https://probara.net): uncaught exceptions, unhandled
promise rejections and the errors your server captures are sent with their stack trace, the source
lines around your own frames, the breadcrumbs of what led to them, and the runtime, OS and host
they happened on. Each request your server answers keeps a scope of its own, and with tracing on it
is recorded with the middleware, handlers and outgoing requests it runs through.

Requires Node.js 20 or later. Works with `import` and `require`.

## Install

```sh
npm install @probara/node
```

## Start

Call `init` once, as early as possible, before the rest of your app is loaded:

```ts
import * as Probara from '@probara/node';

Probara.init({
  dsn: 'https://<public key>@<probara api host>/1',
});
```

`release` comes from `PROBARA_RELEASE`, `environment` from `PROBARA_ENVIRONMENT` or `NODE_ENV`,
and `serverName` from the host name, unless you pass them. `PROBARA_DSN`, `PROBARA_TRACES_SAMPLE_RATE`
and `PROBARA_DEBUG` set those options too, and `PROBARA_TRACE` and `PROBARA_BAGGAGE` name the trace a
process goes on with, such as a job another service starts. A DSN that cannot be read leaves the SDK
off; nothing it does throws into your app.

When your app runs as ES modules (`"type": "module"` or `.mjs`), start it with the register entry,
which lets the SDK see inside the libraries your app imports:

```sh
node --import @probara/node/register app.js
```

A CommonJS app does not need it, as long as `init` runs before it requires them. With tracing on, the
SDK warns once about each library that loaded before it and that it cannot fully see.

## Frameworks

The SDK names each request by the route that matched, sends the errors no code of yours handled, and
with [tracing](#tracing) on records a span for each step, without any code:

| Framework       | What gets a span                                                                                                                                                                      | Needs the register entry in ES modules |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Express 4 and 5 | Middleware, routers and route handlers                                                                                                                                                | No                                     |
| Fastify 4 and 5 | Hooks and route handlers                                                                                                                                                              | No                                     |
| Koa 2 and 3     | Middleware and the handlers of `@koa/router`                                                                                                                                          | No                                     |
| Hapi 21         | Request extensions and route handlers                                                                                                                                                 | No                                     |
| Hono 4          | Middleware and handlers                                                                                                                                                               | Yes                                    |
| Nest 12         | Guards, pipes, interceptors, exception filters and controller methods; the methods run by `@nestjs/schedule`, `@nestjs/event-emitter` and `@nestjs/bullmq`, whose errors are sent too | Yes                                    |
| GraphQL 16      | Parsing, validating and executing; resolvers when asked for                                                                                                                           | Yes                                    |
| GraphQL 17      | The same                                                                                                                                                                              | No                                     |
| oRPC 1          | Procedures                                                                                                                                                                            | Yes                                    |
| Nitro 3, h3 2   | Middleware, handlers and storage, with `tracingChannel: true` in the configuration of Nitro, or the tracing plugin of h3, srvx and unstorage                                          | No                                     |
| tRPC 10 and 11  | Procedures, with [its middleware](#trpc)                                                                                                                                              | No                                     |

Only errors without a status or with a 5xx status are sent. To choose which, add the integration of
the framework with `shouldHandleError`, a function of the error, or `false` to send none:

```ts
Probara.init({
  dsn,
  integrations: [Probara.koaIntegration({ shouldHandleError: (error) => error.status !== 503 })],
});
```

The middleware below does the same for Express, Hono and Fastify. An app that already uses it keeps
working: each request still has one span, and the middleware is the one that sends the errors.

## Express

```ts
import express from 'express';
import * as Probara from '@probara/node';

const app = express();
app.use(Probara.probaraRequestHandler()); // first: each request gets its own scope
// …your routes…
app.use(Probara.probaraErrorHandler()); // after the routes, before your own error handlers
```

`probaraErrorHandler` sends errors without a status or with a 5xx status, then passes them on to
the next error handler. Change which errors are sent with `shouldHandleError`.

## Hono

```ts
import { Hono } from 'hono';
import * as Probara from '@probara/node';

const app = new Hono();
app.use(Probara.probaraHono());
app.onError((error, c) => c.text('Something went wrong', 500));
```

Errors your routes throw are sent, unless they ask for a status below 500 (an `HTTPException(401)`
is not); `app.onError` still answers the request.

## Fastify

```ts
import Fastify from 'fastify';
import * as Probara from '@probara/node';

const app = Fastify();
await app.register(Probara.probaraFastify); // before your routes; its hooks apply to the whole app
```

Each request keeps its own scope, also after its body is read. Errors without a status or with a
5xx status are sent (a validation error, 400, is not); change which with
`app.register(Probara.probaraFastify, { shouldHandleError })`. Fastify is not a dependency of
`@probara/node`.

## tRPC

```ts
const t = initTRPC.create();
export const procedure = t.procedure.use(Probara.trpcMiddleware());
```

Each procedure is a span and runs in a scope of its own, and the errors it fails with are sent, all of
them unless `shouldHandleError` says which. `attachRpcInput: true` sends the input with them (it is
sent without asking only with `dataCollection.httpBodies: ['incomingRequest']`), and
`forceTransaction: true` makes each procedure a segment.

## Databases, caches and queues

With [tracing](#tracing) on, each call made inside a span is a span too, without any code:

| Library                                                             | What gets a span                                                                                                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pg`, `pg-pool`, `postgres`, `@neondatabase/serverless`             | Queries, named by their operation and tables (`SELECT users`), and connections                                                                           |
| `mysql`, `mysql2`, `tedious`, `@clickhouse/client`                  | Queries                                                                                                                                                  |
| `mongodb`, `mongoose`                                               | Commands (`find users`), and the operations of Mongoose                                                                                                  |
| `@prisma/client`                                                    | Operations and the queries they send                                                                                                                     |
| `ioredis`, `redis`                                                  | Commands, and the reads and writes of your [cache](#cache)                                                                                               |
| `kafkajs`, `amqplib`, `bullmq` ([optional](#optional-integrations)) | Messages sent and handled, in one trace                                                                                                                  |
| `@aws-sdk/client-*` 3                                               | Commands (`S3.PutObject`); those of DynamoDB as queries, those of SQS and SNS as messages, those of Bedrock as [model calls](#ai-agents-and-mcp-servers) |
| `@supabase/supabase-js` ([optional](#optional-integrations))        | Queries (`select orders`) and the calls of its authentication, whose errors are sent                                                                     |
| `node:fs` ([optional](#optional-integrations))                      | Reading and writing files                                                                                                                                |
| `@firebase/firestore`, `firebase-functions`                         | Reads and writes of Firestore, and the runs of functions, whose errors are sent                                                                          |
| `generic-pool`, `dataloader`                                        | Taking a resource of the pool; loads, and the batches that answer them                                                                                   |

- The text of a query is sent with its literals replaced by `?`. The values bound to it, the rows it
  returns and the credentials of a connection never are.
- A message carries the trace in its headers: handling it is a trace segment of its own that goes on
  with the trace of who sent it. Its body is never sent. A batch of Kafka (`eachBatch`) starts a trace
  linked to each of its messages. The
  trace also goes in the attributes of the messages of SQS and SNS, when it fits in their limits of attributes and
  size, and in the client context of a Lambda function invoked, whose own fields are kept as they are; receiving messages of SQS links to who sent them.
- In an app that runs as ES modules, `postgres` 3, `@neondatabase/serverless`, `@firebase/firestore` and
  `firebase-functions` need the register entry.
- A bundler leaves the SDK no `postgres` 3 to see: give it your client, `Probara.instrumentPostgresJs(sql)`.

### Cache

Name what the keys of your cache start with, and the commands on them become `cache.get`, `cache.put`
and `cache.remove` spans that tell whether the key was there and the size of its value:

```ts
Probara.init({
  dsn,
  tracesSampleRate: 0.2,
  integrations: [Probara.redisIntegration({ cachePrefixes: ['session:', 'product:'] })],
});
```

Only the prefix is sent, as `session:*`, unless `dataCollection.databaseQueryData` is on.

## AI agents and MCP servers

With [tracing](#tracing) on, the calls your code makes to models, its agents and tools, and the
requests your MCP servers answer are spans too. The SDK only observes your code: it never calls a
model.

| Library                                                                      | What gets a span                                                                                                                                                                                             |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openai` 4 and later, `groq-sdk`, `together-ai`                              | Chat completions and embeddings; the responses, conversations and decisions of `openai` too                                                                                                                  |
| `@anthropic-ai/sdk`, `@google/genai`, `@mistralai/mistralai`                 | Messages and content generated, and embeddings where there are; the text completions and the tool runners of Anthropic, with their tools, the interactions and decisions of Google and the agents of Mistral |
| `@aws-sdk/client-bedrock-runtime`                                            | Conversations and invocations, streamed or not                                                                                                                                                               |
| `@typesafe-ai/sdk`                                                           | Decisions                                                                                                                                                                                                    |
| `@earendil-works/pi-ai`                                                      | Requests to a model, whatever its provider                                                                                                                                                                   |
| `ai` 5 and later                                                             | Text and objects generated as an agent, with its model calls, tools and embeddings                                                                                                                           |
| `@tanstack/ai`                                                               | Each `chat` as an agent, with its model calls and tools; embeddings, decisions, summaries, images, speech, transcriptions and audio                                                                          |
| `@mastra/core` 1.63 and later                                                | Agents and workflows, with their model calls, tools, embeddings and classifiers                                                                                                                              |
| `@earendil-works/pi-durable`                                                 | Each run of a conversation as an agent, with its model calls and tools, in the trace of who asked for it                                                                                                     |
| `@langchain/core`, `@langchain/langgraph`                                    | Chat models, decision models and tools; each run of a graph as an agent                                                                                                                                      |
| `@modelcontextprotocol/sdk` 1, `@modelcontextprotocol/server` and `client` 2 | Requests and notifications of a server, in the trace of the client that sent them                                                                                                                            |

- A span carries the provider, the model asked for and the one that answered, the tokens used
  (cached and reasoning ones included), why the model stopped and the type of the error, if any. That of
  a stream ends when the stream ends, fails or is left early.
- When a framework calls the library of a provider, only one of them records the call.
- A tool, resource or prompt handler that throws in an MCP server is sent as an error, although the
  library answers the client with it. So are the handlers of a task, and a tool that throws in TanStack
  AI, Mastra or pi-durable, which hand its failure to the model, and what pi-durable tells `onReport`.
- Mastra reports its work through `@mastra/observability`. When the app has that package and configures no
  observability, the SDK sets it up; `mastraIntegration({ bootstrapObservability: false })` leaves it out.
- Bedrock tells no tokens for some models: those of their span are then an estimate from the length of the text.
- In an app that runs as ES modules, all of them but `ai` 7 need the register entry.
- The usage of a chat stream of `openai` is known only when you ask for it, with
  `stream_options: { include_usage: true }`.

**Prompts, answers, tool arguments and results are not sent unless you ask**, as they often hold
personal data. Ask for all with `dataCollection`, or choose for each integration, with a boolean or
a function of the operation and the model:

```ts
Probara.init({
  dsn,
  tracesSampleRate: 0.2,
  dataCollection: { genAI: { inputs: true, outputs: true }, mcp: { inputs: true } },
  integrations: [Probara.openAiIntegration({ recordOutputs: false })],
});
```

What is sent is cut at 100,000 characters a field, with a mark of how much is missing, and images,
audio and files are replaced by their type and size.

### Your own agents and tools

```ts
Probara.setConversationId(session.id);

const answer = await Probara.traceAgent({ name: 'support', model: 'gpt-5' }, async () => {
  const order = await Probara.traceTool({ name: 'find_order', input: { id } }, () => findOrder(id));
  return reply(order);
});
```

`setConversationId` names the conversation of the AI spans of the current request, until it is given
`null`; `traceAgent` takes a `conversationId` for those inside it only.

### Bundled servers

A bundler leaves the SDK no library to see. Instrument what you create instead; doing it twice, or
when the SDK already sees the library, changes nothing:

```ts
const openai = Probara.instrumentOpenAiClient(new OpenAI(), { recordInputs: true });
const server = Probara.wrapMcpServer(new McpServer({ name: 'orders', version: '1.0.0' }));

await generateText({ model, prompt, experimental_telemetry: Probara.vercelAiTelemetry() });
await chain.invoke(input, { callbacks: [Probara.createLangChainCallbackHandler()] });

const { chat } = Probara.instrumentTanStackAi(TanStackAi);
const { open } = Probara.instrumentPiDurable(Harness);
Probara.instrumentMastra(mastra);
```

`ai` 7 needs nothing: it publishes its work by itself. There are also `instrumentAnthropicClient`, `instrumentGoogleGenAiClient`,
`instrumentMistralClient`, `instrumentGroqClient`, `instrumentTogetherClient`,
`instrumentTypeSafeClient`, `instrumentPiAiClient`, `instrumentLangChainEmbeddings` and
`instrumentLangGraph`. A client that `withOptions()` makes of an instrumented one is instrumented too.

The binding of Workers AI is never a library to see: give it to `instrumentWorkersAiClient(env.AI)`
wherever your app holds it. Wrap an MCP server before you register its
tools; `getOAuthClientName` names the client from its `authInfo`.

### Flue and eve

```ts
import { instrument } from '@flue/runtime';

instrument(Probara.createFlueInstrumentation());
```

records the agents, workflows, model calls and tools of Flue. For eve, whose model calls `ai` publishes,
`export default defineInstrumentation(Probara.eveInstrumentation({ dsn }))` in a file of
`agent/instrumentation` starts the SDK and groups the turns of a session in one conversation. An app that starts it by itself uses
`defineHook(Probara.eveConversationHook())` in a file of `agent/hooks`; both take `getConversationId`.

### Coming from Sentry

- Prompts and answers are off unless asked for, where Sentry may send them by default: set
  `dataCollection.genAI` and `dataCollection.mcp` to keep them.
- The spans follow the same conventions for their names, operations and attributes.

## Replays of server errors

When `@probara/browser` records a replay of the whole session, its requests to your API carry the
replay id in `baggage`, with the trace. Every error captured within that request links to the replay
of the page that caused it. There is nothing to set up beyond the trace headers below.

## Trace of requests

`@probara/browser` sends the headers `sentry-trace: <trace_id>-<span_id>` and `baggage` with its
requests to your API. The Express and Hono middleware and the Fastify plugin read them, or the W3C
`traceparent` header, and everything recorded within that request belongs to the browser's trace:
events carry `contexts.trace` with its `trace_id` and its span as `parent_span_id`, so Probara links
the server error to the browser's events, and spans follow its sampling decision. A request without
a valid header gets a new trace. When the page calls your API from another origin, allow the
headers: `Access-Control-Allow-Headers: sentry-trace, baggage`.

Outgoing requests, with `fetch`, `undici`, `node:http` or `node:https`, carry the trace on, to every URL unless `tracePropagationTargets` names
them: strings match any part of the URL, ignoring case. A request whose code sets `sentry-trace` is
left as it is, and the entries your code puts in `baggage` are kept. The requests of the SDK itself
carry nothing and get no span.

## Tracing

Set `tracesSampleRate` (from 0 to 1) or `tracesSampler` to record spans; without either, tracing is
off and `startSpan` only runs its callback.

```ts
Probara.init({ dsn, tracesSampleRate: 0.2 });

const order = await Probara.startSpan(
  { name: 'checkout', op: 'function', attributes: { 'cart.items': 3 } },
  async (span) => {
    const placed = await placeOrder();
    span.setAttribute('order.id', placed.id);
    return placed;
  },
);
```

- `startSpan` ends the span when its callback returns or its promise settles, and marks it as failed
  when it throws. `startSpanManual` leaves ending it to you (`span.end()`), and `startInactiveSpan`
  starts one that is never the active span. `withActiveSpan(span, callback)` makes it the parent of
  what starts in the callback.
- `tracesSampler: ({ name, attributes, parentSampled, inheritOrSampleWith }) => rate` decides on each
  trace instead of `tracesSampleRate`. A trace started by another service keeps its decision.
- An HTML response that no shared cache keeps carries its trace in the `Server-Timing` header, beside the
  values your code gives it, and the page loaded with `@probara/browser` goes on with it.
- `ignoreSpans` lists spans never sent, by name or by `{ name, op, attributes }`; `beforeSendSpan`
  changes a span before it is sent and cannot drop it, though a span it throws on is left out.
- `continueTrace({ sentryTrace, baggage }, callback)` runs the callback in the trace a message or a
  request carries, `getTraceData()` returns the headers to pass it on, `startNewTrace` starts another
  trace and `suppressTracing` records nothing.
- Each request your server answers over HTTP, HTTPS or HTTP/2 is a trace, or continues the one of its
  caller, and ends with its response. `OPTIONS` and `HEAD` requests and static files get no span.
- Each outgoing request made inside a span is a span too.
- An error captured inside a span is linked to it, and its trace.
- Spans follow your code across `await`s: a span started in the callback of `startSpan` is its child,
  whatever runs at the same time. Work outside a request gets a trace of its own.

## OpenTelemetry

Without an OpenTelemetry SDK in the app, `enableOpenTelemetrySetup: true` records what libraries start
through `@opentelemetry/api` as spans of this SDK, and hands them the trace. Call `init` before they
ask for their tracer. `context.attach()` works too, where `@opentelemetry/api` has it. A library this SDK already follows and that also speaks OpenTelemetry is then
recorded twice: leave out one of the two.

With an OpenTelemetry SDK of its own, the app sends its spans with an exporter and
`openTelemetryIntegration` links errors, logs, metrics and check-ins to the span active in it. Leave
`tracesSampleRate` out:

```ts
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BatchSpanProcessor, NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import * as Probara from '@probara/node';

const exporter = new OTLPTraceExporter(Probara.getOtlpTracesEndpoint(dsn));
new NodeTracerProvider({ spanProcessors: [new BatchSpanProcessor(exporter)] }).register();
Probara.init({ dsn, integrations: [Probara.openTelemetryIntegration()] });
```

## Logs

```ts
const { logger } = Probara;
logger.info(logger.fmt`Order ${order.id} paid`, { 'payment.method': 'card' });
logger.error('Payment refused', { 'payment.attempt': 2 });
```

`trace`, `debug`, `info`, `warn`, `error` and `fatal` send a structured log with its attributes, the
active trace, the release, the environment and the user of the scope. With `logger.fmt`, the template
and its values are sent too, so that the same message groups whatever its values.
`beforeSendLog` changes a log, or drops it by returning `null`.

### From the console and logging libraries

`consoleLoggingIntegration({ levels })` sends the calls of the console as logs, with their values as
attributes. They are still printed, and still breadcrumbs. `levels` takes `log`, `trace`, `debug`,
`info`, `warn`, `error` and `assert` (a failed one only); all of them unless given. What the SDK
prints itself is never sent.

```ts
Probara.init({
  dsn,
  integrations: [Probara.consoleLoggingIntegration({ levels: ['warn', 'error'] })],
});
```

`pinoIntegration()` sends what [Pino](https://getpino.io) 8 and later logs, with the fields it writes:
those `redact` hides stay hidden.

```ts
Probara.init({
  dsn,
  integrations: [
    Probara.pinoIntegration({
      log: { levels: ['warn', 'error', 'fatal'] },
      error: { levels: ['fatal'] },
    }),
  ],
});
```

`log.levels` are all unless given. A log of `error.levels` (none unless given) is also an error event,
of the error in its `err` field or else its message; `error.handled: false` counts it as unhandled.
With `autoInstrument: false` only the loggers of `Probara.pinoIntegration.trackLogger(logger)` are
followed, with their children; `untrackLogger(logger)` leaves one out. Before Pino 9.10 it must load
after the SDK, as the [databases](#databases-caches-and-queues) do.

[Winston](https://github.com/winstonjs/winston) 3 sends its logs through a transport, made of the
`winston-transport` package you install:

```ts
import Transport from 'winston-transport';

const ProbaraTransport = Probara.createProbaraWinstonTransport(Transport, {
  levels: ['info', 'warn', 'error', 'fatal'],
  customLevelMap: { disaster: 'fatal' },
});
const log = winston.createLogger({ transports: [new ProbaraTransport()] });
```

The levels of npm and syslog have one of ours each; `customLevelMap` gives one to those of your own,
`info` otherwise.

A [Consola](https://github.com/unjs/consola) 3 instance sends its logs through a reporter, beside
those it has:

```ts
consola.addReporter(Probara.createConsolaReporter({ levels: ['warn', 'error', 'fatal'] }));
```

## Metrics

```ts
Probara.metrics.count('orders', 1, { attributes: { plan: 'pro' } });
Probara.metrics.gauge('queue.depth', 42);
Probara.metrics.distribution('checkout.duration', 187, { unit: 'millisecond' });
```

`beforeSendMetric` changes a metric, or drops it by returning `null`.

`nodeRuntimeMetricsIntegration()` sends how the process does every 30 seconds, as `node.runtime.*`
metrics: `cpu.utilization`, `mem.rss`, `mem.heap_used`, `mem.heap_total`, `event_loop.delay.p50` and
`p99`, `event_loop.utilization` and `process.uptime`.

```ts
Probara.nodeRuntimeMetricsIntegration({
  collectionIntervalMs: 10_000, // 1000 at least
  collect: { memExternal: true, uptime: false },
});
```

`collect` turns each off (`cpuUtilization`, `memRss`, `memHeapUsed`, `memHeapTotal`,
`eventLoopDelayP50`, `eventLoopDelayP99`, `eventLoopUtilization`, `uptime`) or on (`cpuTime`,
`memExternal`, `eventLoopDelayP90`, `eventLoopDelayMin`, `eventLoopDelayMax`, `eventLoopDelayMean`).

`setAttribute` and `setAttributes` add attributes to the spans, logs and metrics that follow in the
current scope, and `getGlobalScope().setAttribute(…)` to all of them. Spans, logs and metrics are sent in
batches, at most 5 seconds after they are recorded and on `flush()`, `close()` and the end of the
process. They do not count
against `maxEventsPerMinute`, and a rate limit on one of them never stops the errors.

## Profiling

`nodeProfilingIntegration` samples what the process runs about 101 times a second, with the CPU profiler
built into Node, and sends it every minute. Nothing to install, and no debugger is opened.

```ts
Probara.init({
  dsn,
  tracesSampleRate: 0.2,
  profileSessionSampleRate: 0.1, // 1 process of 10
  profileLifecycle: 'trace',
  integrations: [Probara.nodeProfilingIntegration()],
});
```

- `profileSessionSampleRate` is drawn once, as the SDK starts: the process is profiled, or never is.
- With `profileLifecycle: 'trace'` the profiler runs while a sampled span is open, and for up to 5 more
  seconds, which are not sent, so that the next one finds it running. It needs [tracing](#tracing).
- With `'manual'`, the default, it runs from `Probara.profiler.startProfiler()` to
  `Probara.profiler.stopProfiler()`, whatever the traces.
- The spans and errors of that time link to the profile. The CPU and heap the process uses go with it.
- It follows the thread that calls `init`, not its workers. `stopProfiler()`, `close()` and the end of
  the process send what is held; `flush()` does not cut a running profile.
- Each start of the profiler, one a minute while it runs, stops the thread for some 10 ms. A function
  V8 had already inlined into its caller before the profiler started shows as part of the caller.
- Bundled or compiled code needs its [source maps](#stack-traces), as errors do.

## Errors during test runs

Under a Probara Playwright or Cypress reporter with its test context, the browser's requests carry
the header `probara-test-context: run_ulid=<ULID>;automation_key=<percent-encoded key>`. The
Express and Hono middleware and the Fastify plugin read it, and every event captured within that
request carries it as
`contexts.probara_test` (`run_ulid`, `automation_key`), so Probara shows the error on that
test's result in the run. A malformed header is ignored.

## Capture

```ts
try {
  await chargeCard(order);
} catch (error) {
  Probara.captureException(error);
}
Probara.captureMessage('Payment provider answered slowly', 'warning');

Probara.setUser({ id: 'u_8f2a' });
Probara.setTag('tenant', 'ucsf');
Probara.setContext('order', { items: 3 });
Probara.addBreadcrumb({ category: 'queue', message: 'Job picked up' });
await Probara.withScope(async (scope) => {
  scope.setTag('job', 'invoices');
  await runInvoices();
});
```

Inside a request handled by the middleware, or a `withScope` callback, `setUser`, `setTag` and
the breadcrumbs added stay with that request, across its `await`s; concurrent requests never see
each other's. `setUser` keeps only `id`, `username` and `segment` unless `sendDefaultPii` is on.
`captureFeedback({ message, name, email, associatedEventId })` sends user feedback, linked to the
error event `associatedEventId` when given, with the user (`id` and `username` only) and tags of
the scope, and the files in `attachments`; it never counts against your error events.
`addAttachment({ filename, data, contentType })` sends a file (a string or a `Uint8Array`) with
every later event of the current scope, and `captureException(error, { attachments: [...] })` with
that event only; a file over 2 MB, and the files past 5 MB for one event, are left out. Probara
keeps them only when the project's **Store attachments** setting is on, and does not scrub them.
`setExtras`, `setLevel` and `setFingerprint` set the current scope, `lastEventId()` returns the
id of the last event captured, `getCurrentScope()` the scope the next events get and
`getIsolationScope()` the scope of the request the middleware runs. `withIsolationScope(callback)` runs
other work, such as a message of a queue of your own, in a scope of its own, as a request gets.

## Uncaught errors

| Option                 | Values                         | What happens after the event is sent                                                                                         |
| ---------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `onUncaughtException`  | `'exit'` (default)             | The error is printed and the process exits with code 1, as Node does, unless your app listens to `uncaughtException` itself. |
|                        | `'keep-alive'`                 | The error is printed and the process keeps running.                                                                          |
| `onUnhandledRejection` | `'warn'` (default), `'strict'` | `warn` prints a warning and keeps running; `strict` prints the reason and exits with code 1.                                 |
| `onFatalError`         | `(error) => void`              | Called with the error instead of exiting with code 1, once the event was sent: your app decides how to shut down.            |

With `eventLoopBlock: true` (or `{ threshold: 2000 }`), a worker thread watches the event loop:
when it stays blocked past the threshold, the worker pauses the main thread for a moment to read
its stack and sends one `ApplicationNotResponding` event for the process, even if the loop never
runs again. Code optimized by V8 shows the frame of the blocking function at its end.

Before exiting, the SDK waits up to 2 seconds for the event to leave. Before your own shutdown,
call `await Probara.close()` (or `flush(timeoutMs)`, which resolves `false` when time ran out). In a
script that ends by itself call `flush()`, or nothing: `close()` stops the SDK before the end of the
process, so its [session](#release-health) is not counted.

## Breadcrumbs and outgoing requests

Every request made with `fetch`, `node:http` or `node:https` is a breadcrumb with its method, URL
(secret query parameters redacted) and status. An HTTP 5xx is a breadcrumb, not an event, unless
its URL starts with one of `httpErrors.targets`:

```ts
Probara.init({
  dsn,
  httpErrors: { targets: ['https://payments.internal/'], statuses: [[500, 599]] },
});
```

400, 401 and 404 are never sent as events. The event is titled `<METHOD> <path> → <status>`,
such as `POST /pm_upload_bulk → 500`, and grouped by method, path and status; each path segment
that is an id becomes `{id}` ([the rules](../browser/README.md#breadcrumbs)).

With `httpErrors.captureResponseBody: true`, the event of a `fetch` request also carries an excerpt of the response
body as `contexts.response.data`: only JSON, XML and text bodies, at most 4096 characters
(`contexts.response.data_truncated: true` when cut), read from a clone so your code's own read is
unchanged. Only the first 4097 characters are read; the rest of the body is never downloaded by
the SDK. Off unless true.

In Node, the SDK does not redact the excerpt: it carries whatever your server answered. What
protects it is Probara's server-side scrubbing (its defaults and your project's rules), applied
before the event is stored. Before turning `captureResponseBody` on, add a project scrubbing rule
for email addresses, and one for any other personal data your error bodies can hold.

## Options

| Option                       | What it does                                                                                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dsn`                        | `https://<key>@<host>/1`: where events go. `PROBARA_DSN` unless given.                                                                                                                         |
| `release`                    | The release of your app. `PROBARA_RELEASE`, then the one the bundler plugins inject, unless given.                                                                                             |
| `dist`                       | The build of the release.                                                                                                                                                                      |
| `enabled`                    | `false` leaves the SDK off.                                                                                                                                                                    |
| `debug`                      | Logs what the SDK does with events to the console, prefixed `[probara]`.                                                                                                                       |
| `tunnel`                     | A URL that forwards envelopes to Probara; the envelope header carries the DSN.                                                                                                                 |
| `spotlight`                  | For development: sends a copy of everything to Spotlight, at its usual address with `true` or at a URL. `PROBARA_SPOTLIGHT` unless given.                                                      |
| `transport`                  | `({ url, headers }) => ({ send(body) })`: sends envelopes your way.                                                                                                                            |
| `sendDefaultPii`             | Sends the user's `email` and `ip_address`, and request cookies and client IP headers. Off unless true.                                                                                         |
| `normalizeDepth`             | How deep extra, contexts, user and breadcrumb data are kept. 3 unless given.                                                                                                                   |
| `maxValueLength`             | Truncates messages, exception values, breadcrumb messages and request URLs.                                                                                                                    |
| `attachStacktrace`           | Adds the stack of the call to messages and to values that are not errors.                                                                                                                      |
| `sendClientReports`          | Sends the counts of dropped events, by reason, every minute and on `close()`. On unless false.                                                                                                 |
| `autoSessionTracking`        | Counts each request your server answers as a release health session. On unless false.                                                                                                          |
| `allowUrls`                  | Only errors thrown from these files are sent.                                                                                                                                                  |
| `denyUrls`                   | Errors thrown from these files are never sent.                                                                                                                                                 |
| `environment`                | `PROBARA_ENVIRONMENT`, then `NODE_ENV`, unless given.                                                                                                                                          |
| `serverName`                 | The host name unless given.                                                                                                                                                                    |
| `appRoot`                    | The folder frame modules are named from. The working directory unless given.                                                                                                                   |
| `sampleRate`                 | The share of error events sent, from 0 to 1. All of them unless given.                                                                                                                         |
| `tracesSampleRate`           | The share of traces sent, from 0 to 1. Tracing is off without this nor `tracesSampler` ([tracing](#tracing)).                                                                                  |
| `tracesSampler`              | Decides on each trace, with a rate or a boolean, instead of `tracesSampleRate`.                                                                                                                |
| `tracePropagationTargets`    | The URLs whose requests carry the trace ([trace](#trace-of-requests)). All of them unless given.                                                                                               |
| `propagateTraceparent`       | Adds the W3C `traceparent` header beside `sentry-trace`. Off unless true.                                                                                                                      |
| `strictTraceContinuation`    | Starts a new trace for a request that does not name the same organization. Off unless true.                                                                                                    |
| `orgId`                      | The organization your traces belong to. The one the DSN's host names (`o<id>.`) unless given.                                                                                                  |
| `parentSpanIsAlwaysRootSpan` | Makes every span a child of the first one of its trace. Off unless given.                                                                                                                      |
| `ignoreSpans`                | Spans never sent: names, or `{ name, op, attributes }`.                                                                                                                                        |
| `beforeSendSpan`             | Changes a span before it is sent. It cannot drop it.                                                                                                                                           |
| `beforeSendLog`              | Changes a log before it is sent, or drops it by returning `null` ([logs](#logs)).                                                                                                              |
| `beforeSendMetric`           | Changes a metric before it is sent, or drops it by returning `null` ([metrics](#metrics)).                                                                                                     |
| `dataCollection`             | What the SDK collects by itself ([privacy](#privacy)).                                                                                                                                         |
| `profileSessionSampleRate`   | The share of sessions profiled, from 0 to 1, drawn once as the SDK starts ([profiling](#profiling)). 0 unless given.                                                                           |
| `profileLifecycle`           | `'manual'` (unless given) profiles between `startProfiler()` and `stopProfiler()`; `'trace'` while a sampled trace is open.                                                                    |
| `ignoreErrors`               | Messages never sent (strings match anywhere, or regular expressions).                                                                                                                          |
| `beforeSend`                 | Changes an event before it is sent, or drops it by returning `null`.                                                                                                                           |
| `beforeBreadcrumb`           | Changes a breadcrumb before it is kept, or drops it by returning `null`.                                                                                                                       |
| `maxBreadcrumbs`             | Breadcrumbs per event. 100 unless given.                                                                                                                                                       |
| `maxEventsPerMinute`         | The most events sent a minute. 60 unless given.                                                                                                                                                |
| `initialScope`               | The user, tags, contexts and extra every event starts with.                                                                                                                                    |
| `httpErrors`                 | `{ targets, statuses, captureResponseBody }`: failed outgoing requests sent as events.                                                                                                         |
| `integrations`               | Integrations added to the defaults, or `(defaults) => list` to choose them ([integrations](#integrations-and-event-processors)).                                                               |
| `defaultIntegrations`        | `false` runs none of the built-in integrations.                                                                                                                                                |
| `maxRequestBodySize`         | How much of a request body errors carry as `request.data`: `none`, `small` (1000 characters), `medium` (10,000) or `always`. Unless given, `medium` with the middleware and `none` without it. |
| `enableOpenTelemetrySetup`   | `true` records the spans libraries start through `@opentelemetry/api` ([OpenTelemetry](#opentelemetry)). Off unless given.                                                                     |
| `includeLocalVariables`      | `true` adds the local variables of the app's frames to the frames of thrown errors, as `vars` ([privacy](#privacy)).                                                                           |
| `eventLoopBlock`             | `true` or `{ threshold }`: one `ApplicationNotResponding` event a process, with the main thread's stack, when the event loop blocks for `threshold` ms (5000 unless given). Off unless given.  |

An event identical to the one before it is dropped. When Probara answers `429`, the SDK waits as
long as `Retry-After` says, silently, and it stops sending the categories an
`X-Probara-Rate-Limits` header names for as long as it says. An envelope that fails to send for a
network error or a 5xx waits in memory (at most 30 envelopes and 5 MiB) and is retried with
exponential backoff and jitter, at most 5 times; a 4xx is never retried.

Each event lists the SDK's packages in `sdk.packages`, and the debug IDs of the files its frames
are in, as `debug_meta.images`, when they were injected. Each event carries `modules`: the dependencies in `appRoot`'s `package.json` with their installed
versions, and the contexts `runtime`, `os`, `device` (`arch`, `memory_size`, `free_memory`,
`processor_count`, `cpu_description`, `processor_frequency`, `boot_time`), `culture` (`locale`,
`timezone`) and `app`. On AWS Lambda or ECS, Vercel, Google Cloud Run or Cloud Functions, Azure
App Service, Fly.io, Render, Heroku or Railway, `cloud_resource` names the provider
(`cloud.provider`), the platform (`cloud.platform`) and the region (`cloud.region`) when the
platform tells it.

## Integrations and event processors

Each part of the SDK is an integration, listed by name in every event's `sdk.integrations`:
`InboundFilters` (the default
`ignoreErrors`), `Dedupe`, `LinkedErrors` (causes and `AggregateError`), `OnUncaughtException`,
`OnUnhandledRejection`, `NodeContext` (the runtime, OS, device, culture, app and cloud contexts),
`ContextLines`, `Modules`, `Http` (requests served, and those made with `node:http`), `NodeFetch`
(requests made with `fetch` and `undici`), `Express`, `Fastify`, `Hono`, `Koa`, `Hapi`,
`Nest`, `Nitro`, `GraphQL`, `ORPC`, `Postgres`, `PostgresJs`, `Neon`, `Mysql`, `Mysql2`, `Tedious`, `ClickHouse`,
`Mongo`, `Mongoose`, `Prisma`, `Redis`, `Kafkajs`, `Amqplib`, `Aws`, `Firebase`, `GenericPool`, `Dataloader`,
`LruMemoizer` (what waits on a memoized call goes on in its own trace),
`NodeSystemError` (`contexts.node_system_error`: the `code`, `errno` and `syscall` of a Node system
error, its `path` and `dest` only with `sendDefaultPii`), `ChildProcess` (a `child_process`
breadcrumb for each child process that fails, without its arguments), `WorkerThreads` (the errors that end a
worker), `AwsLambdaWeb` (`contexts['aws.lambda']` in an AWS Lambda web function) and `ProcessSession`. Leave one out, or add your own, with `integrations`; `defaultIntegrations: false`
runs none of them:

```ts
Probara.init({
  dsn,
  integrations: (defaults) => [
    ...defaults.filter((integration) => integration.name !== 'Modules'),
    { name: 'Tenant', processEvent: (event) => ({ ...event, tags: { ...event.tags, tenant } }) },
  ],
});
```

An integration has a `name`, and may have `setup(client)`, called once, and
`processEvent(event, hint, client)`, which returns the event, changed or not, or `null` to drop it.
`addIntegration(integration)` adds one after `init`.

`addEventProcessor((event, hint) => event | null)` runs on every next event, after the
integrations; `scope.addEventProcessor` only on the events of that scope, after those of the
client. An event a processor returns `null` for is dropped and counted in the client report as
`event_processor`. All of them run before the filters, `sampleRate` and `beforeSend`.

With `debug: true`, the SDK logs when it starts, with its integrations, each event it sends and
the status Probara answered, and each event it drops, with the reason.

Add a built-in integration yourself to configure it; it replaces the default one:

| Integration                                                                | Options                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `httpIntegration`                                                          | `ignoreIncomingRequests(path, request)` and `ignoreOutgoingRequests(url, request)` leave requests out, `ignoreStaticAssets: false` records static files, `disableIncomingRequestSpans: true` keeps only the scope of each request, `spans: false` records no outgoing request, `tracePropagation: false` sends no trace headers, and `onSpanCreated` and `onSpanEnd` receive the span, the request and the response of each request served. |
| `nodeFetchIntegration`                                                     | `ignoreOutgoingRequests`, `spans` and `tracePropagation`, as above.                                                                                                                                                                                                                                                                                                                                                                         |
| `expressIntegration`                                                       | `ignoreLayers` (names or patterns), `ignoreLayersType` (`middleware`, `router`, `request_handler`) and `shouldHandleError`.                                                                                                                                                                                                                                                                                                                 |
| `fastifyIntegration`                                                       | `instrumentHooks` (`false`, or the names of the hooks that get a span) and `shouldHandleError`.                                                                                                                                                                                                                                                                                                                                             |
| `koaIntegration`                                                           | `ignoreLayersType` (`middleware`, `router`) and `shouldHandleError`.                                                                                                                                                                                                                                                                                                                                                                        |
| `honoIntegration`, `hapiIntegration`, `nestIntegration`, `orpcIntegration` | `shouldHandleError`.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `graphqlIntegration`                                                       | `ignoreResolveSpans: false` records the resolvers, `ignoreTrivialResolveSpans: false` those that only read a property too, and `useOperationNameForRootSpan: false` leaves the operation out of the span of the request.                                                                                                                                                                                                                    |
| `postgresIntegration`, `postgresJsIntegration`                             | `ignoreConnectSpans: true` records no span for opening a connection.                                                                                                                                                                                                                                                                                                                                                                        |
| `redisIntegration`                                                         | `cachePrefixes` and `maxCacheKeyLength` (1024): see [Cache](#cache).                                                                                                                                                                                                                                                                                                                                                                        |
| `prismaIntegration`                                                        | `ignoreSpanTypes` (names or patterns) leaves spans of Prisma out.                                                                                                                                                                                                                                                                                                                                                                           |

## Optional integrations

Add them with `integrations: [...]`:

| Integration                                                               | What it does                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `extraErrorDataIntegration({ depth, captureErrorCause })`                 | Adds the own properties of a captured error (`code`, `status`, what `toJSON` returns) and its `cause` to `contexts.<error name>`.                                                                                                                                              |
| `rewriteFramesIntegration({ root, prefix, iteratee })`                    | Rewrites frame files: under `root`, to `prefix` (`app:///` unless given) and the path from `root`; without `root`, to `prefix` and the base name.                                                                                                                              |
| `zodErrorsIntegration({ limit })`                                         | Titles a Zod error `Failed to validate keys: email, items.0.qty` and lists its first `limit` issues (10) in `extra.zoderror_issues`.                                                                                                                                           |
| `thirdPartyErrorFilterIntegration({ filterKeys, behaviour })`             | Drops (`drop-error-if-contains-third-party-frames`, `drop-error-if-exclusively-contains-third-party-frames`) or tags `third_party_code: true` (`apply-tag-if-…`) errors whose frames are not in files built with one of `filterKeys` as the bundler plugin's `applicationKey`. |
| `captureConsoleIntegration({ levels })`                                   | Sends console calls of `levels` (all unless given) as message events with `logger: 'console'` and the arguments in `extra.arguments`; a failed `console.assert` only.                                                                                                          |
| `consoleLoggingIntegration`, `pinoIntegration`                            | Send the [logs of the console and of Pino](#from-the-console-and-logging-libraries).                                                                                                                                                                                           |
| `nodeRuntimeMetricsIntegration`                                           | Sends the CPU, memory and event loop of the process as [metrics](#metrics).                                                                                                                                                                                                    |
| `nodeProfilingIntegration()`                                              | Samples what the process runs ([profiling](#profiling)).                                                                                                                                                                                                                       |
| `bullmqIntegration()`                                                     | Records the jobs added to a queue of BullMQ and processed by its workers, in one trace.                                                                                                                                                                                        |
| `knexIntegration()`                                                       | Records the queries made with Knex, around those of its driver.                                                                                                                                                                                                                |
| `supabaseIntegration({ supabaseClient })`                                 | Records the queries of your client and its authentication, and sends the errors they answer with, whose message can quote a value; filters and bodies with `sendOperationData: true`.                                                                                          |
| `fileSystemIntegration({ recordFilePaths })`                              | Records the calls to `node:fs` inside a span, with their paths when asked. Each call costs a little: measure an app that reads many files.                                                                                                                                     |
| `serveTunnelIntegration({ path, allowedDsns })`                           | Passes on what your pages send: see [Tunnel](#tunnel).                                                                                                                                                                                                                         |
| `spotlightIntegration({ sidecarUrl })`                                    | Sends a copy of everything to Spotlight, as the `spotlight` option.                                                                                                                                                                                                            |
| `vercelCronsIntegration({ crons })`                                       | [Checks in](#cron-monitoring) each run of the `crons` of `vercel.json`, as the monitor whose slug is its path.                                                                                                                                                                 |
| `cronIntegration()`, `nodeCronIntegration()`, `nodeScheduleIntegration()` | Record each run of a scheduled job and [check in](#cron-node-cron-and-node-schedule) those with a name.                                                                                                                                                                        |

## Tunnel

An ad blocker may stop what the SDK of a page sends to another host. Let your server pass it on:

```ts
Probara.init({ dsn, integrations: [Probara.serveTunnelIntegration()] }); // the server
Probara.init({ dsn, tunnel: '/probara-tunnel' }); // the page, with `@probara/browser`
```

The server answers the `POST` requests to `path` before your app sees them, and only passes on the
envelopes of its own DSN, or of `allowedDsns`. In a framework that serves `Request` and `Response`,
return `Probara.handleTunnelRequest(request)` from a route instead.

## Feature flags

`addFeatureFlag('new-checkout', true)` records a flag evaluation: the next events of the current
scope (the request's, inside the middleware) list the last 100 flags evaluated, the latest last, in `contexts.flags.values`
(`[{ flag, result }]`). With OpenFeature, `OpenFeature.addHooks(Probara.createOpenFeatureHook())`
records every boolean flag evaluated, its default value when the evaluation failed.

## Release health

With a `release`, each request your server answers is a
session: exited, errored
when an error was captured while it ran, or crashed when an error escaped it. The SDK counts them
per minute and per user (the `id`, else `username`, given to `setUser` in the request) and sends
the counts every minute, on `flush()` and on `close()`. Without a
release, or with `autoSessionTracking: false`, no session is sent. A process that serves no request, such
as a script, is a session itself, sent when it ends or with its first error; the first request ends it.
It is not sent after `close()` or `process.exit()`. Sessions never count against your error events.

## Cron monitoring

Tell Probara when a scheduled job runs, so it opens an issue when the job fails, runs too long or
does not run at all. `withMonitor` wraps the job: it sends an `in_progress` check-in, runs the
callback, and sends `ok`, or `error` when it throws or its promise rejects, with the same
`check_in_id` and the duration in seconds. It returns what the callback returns and rethrows
what it throws.

```ts
import * as Probara from '@probara/node';

await Probara.withMonitor('nightly-report', () => sendNightlyReport(), {
  schedule: { type: 'crontab', value: '0 3 * * *' },
  timezone: 'Europe/Madrid',
  checkinMargin: 5,
  maxRuntime: 30,
});
```

The third argument creates the monitor on the first check-in and updates it on each one
(`schedule` is `{ type: 'crontab', value }` or `{ type: 'interval', value, unit }` with `unit`
one of `year`, `month`, `week`, `day`, `hour`, `minute`). Without it, the monitor
`nightly-report` must already exist. `checkinMargin` and `maxRuntime` are minutes;
`failureIssueThreshold` and `recoveryThreshold` are how many failed or ok check-ins in a row
open and resolve the issue; `isolateTrace: true` runs the job in a new trace.

`captureCheckIn` sends one check-in and returns its `check_in_id`; pass it back as `checkInId`
to close an `in_progress` check-in, with `duration` in seconds:

```ts
const checkInId = Probara.captureCheckIn({ monitorSlug: 'import', status: 'in_progress' });
// run the job
Probara.captureCheckIn({ monitorSlug: 'import', status: 'ok', checkInId, duration: 12.5 });
```

A heartbeat sends `{ monitorSlug, status: 'ok' }` (or `'error'`) alone. Check-ins carry the
`release` and `environment` of `init`, and are never sampled. While the SDK is off, `withMonitor`
still runs the job and nothing is sent.

### cron, node-cron and node-schedule

Add the integration of your library and every run of its jobs is a trace. A job with a name and a
crontab also checks in as the monitor of that name, with its schedule:

```ts
import * as Probara from '@probara/node';
import { CronJob } from 'cron';

Probara.init({ dsn, tracesSampleRate: 1, integrations: [Probara.cronIntegration()] });

CronJob.from({ name: 'cleanup', cronTime: '0 */6 * * *', onTick: () => cleanUp(), start: true });
```

`nodeCronIntegration()` reads the `name` option of `schedule`, and `nodeScheduleIntegration()` the name
given to `scheduleJob`. The errors of `cron` and `node-cron` jobs, which these libraries only log, are
sent. The names are the slugs of the monitors: keep them unique. With `@nestjs/schedule`, add
`cronIntegration()` and name your `@Cron` methods.

To choose the jobs yourself, `Probara.cron` wraps the job libraries instead: each run of a job is a
`withMonitor` run, and the job's schedule creates or updates its monitor. A job wrapped this way checks
in once, also with the integration of its library:

```ts
import * as Probara from '@probara/node';
import { CronJob } from 'cron';
import cron from 'node-cron';
import schedule from 'node-schedule';

const MonitoredCronJob = Probara.cron.instrumentCron(CronJob, 'cleanup');
new MonitoredCronJob('0 */6 * * *', () => cleanUp(), null, true, 'Europe/Madrid');

const monitoredCron = Probara.cron.instrumentNodeCron(cron);
monitoredCron.schedule('*/5 * * * *', () => syncOrders(), { name: 'sync-orders' });

const monitoredSchedule = Probara.cron.instrumentNodeSchedule(schedule);
monitoredSchedule.scheduleJob('weekly-digest', '0 9 * * 1', () => sendDigest());
```

- `instrumentCron(CronJob, slug)` monitors one job, built with `new` or `CronJob.from`, as
  `slug`. Its `cronTime` must be a crontab string; a second job with the same slug throws.
- `instrumentNodeCron(cron, { isolateTrace? })` monitors every task `schedule` creates, as the
  task's `name` option, which is required.
- `instrumentNodeSchedule(schedule)` monitors `scheduleJob(name, crontab, callback)` as `name`;
  other forms of `scheduleJob` throw.

The expression is sent as five crontab fields: nicknames such as `@daily`, month and weekday
names, and a fixed leading seconds value (`0 30 9 * * 1-5`) are converted. An expression a
monitor would read otherwise than the library runs it is sent without a schedule, so the monitor
must already exist: a seconds field that is not a fixed number, `?`, `W`, `L` and `#` (outside
node-schedule), backward ranges such as `22-2`, a day that none of the months have, day fields
the library matches otherwise, a `utcOffset` or a time zone given as an offset. With
node-schedule, a weekday range that ends on Sunday as 7 is one of them (`5-7`, `1-7`): write
`5,6,0`, or `*` for every day. The time zone is the job's, or the process's. Errors a job throws
are captured and rethrown.

## Stack traces

An error's `cause`, and the `errors` of an `AggregateError`, are sent before it, 5 at most, each
with `mechanism.source` (`cause` or `errors[<index>]`), `exception_id` and the `parent_id` of the
error that holds it; an `AggregateError` is marked `is_exception_group`.

Frames under `node_modules` and Node's own (`node:`) are marked as not in your app. Each frame
in a file names its `module`, which grouping reads with the function name: the path from the
package folder for a dependency (`express/lib/router/index`), or from `appRoot` for your own code
(`src/routes/orders`), without the extension and with `/` on every OS. Your own frames carry the 5 lines before and after their line, read from disk (files over 1 MB are skipped).
For bundled or compiled code, run `probara sourcemaps inject` on the build output and
`probara sourcemaps upload` for the `release` you pass to `init` ([source maps](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#source-maps)): the
frames of your errors then show the original source. An injected file registers its debug ID when
it loads, and each event lists the debug IDs of the files its frames are in.

## Privacy

- Requests carry their method, URL and headers, without `authorization`, cookies, API keys, tokens
  or the client's IP address (`x-forwarded-for` and the like). The query string is sent apart
  from the URL, as `request.query_string`, with secret query parameters replaced by `[Filtered]`.
- The secrets in the query string of a URL a header carries, such as `referer` or `location`, are
  replaced too.
- The errors the middleware sends carry the request body the framework parsed (Express
  `req.body`, the body a Hono handler read, Fastify's `request.body`) as `request.data`, at most
  `maxRequestBodySize`, with the values of secret-named keys (`password`, `token`, `apiKey`,
  `cvv`…) replaced by `[Filtered]`. Set `maxRequestBodySize: 'none'` to send no body.
  Without the middleware no request body is sent, unless you set `maxRequestBodySize` or add
  `incomingRequest` to `dataCollection.httpBodies`.
- An error the middleware sends is named by its route in `transaction`, such as
  `POST /orders/:id/pay`; under Fastify, every event of the request is. `scope.setTransactionName`
  names it yourself.
- `dataCollection` narrows or widens what is collected. `cookies`, `httpHeaders` (or
  `httpHeaders.request`), `urlQueryParams` and `stackFrameVariables` take `true`, `false`,
  `{ allow: [...] }` or `{ deny: [...] }`, whose terms match any part of a name, ignoring case; the
  values left out by a list are replaced by `[Filtered]`, and credentials always are left out.
  `userInfo` sends the user's email and IP address, `httpBodies` without `incomingRequest` sends no
  request body, `graphQL: { document, variables }` adds the text of each GraphQL operation, without the
  literals written in it, and its variables to its span, `genAI` and `mcp` (`{ inputs, outputs }`)
  what [models, tools and MCP servers](#ai-agents-and-mcp-servers) are given and answer, `databaseQueryData` the keys of your
  [cache](#cache), `queues` the keys of Kafka messages, and `frameContextLines` sets how many source lines go around a frame (5 unless
  given). `sendDefaultPii: true` turns `userInfo` and `cookies` on.

  ```ts
  Probara.init({ dsn, dataCollection: { cookies: { allow: ['theme'] }, httpHeaders: false } });
  ```

- With `includeLocalVariables: true`, the frames of the app's files carry their local variables
  as `vars`: at most 50 a frame, strings cut at 200 characters, objects and functions named by
  their class or name, never their contents. Each thrown exception pauses the process briefly
  (at most 50 times a second) to read them. Off unless given.
- No IP address or email is collected.

## License

Apache-2.0
