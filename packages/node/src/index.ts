/**
 * `@probara/node`: Probara error monitoring for Node.js. `init({ dsn })` once; uncaught exceptions
 * and unhandled rejections are then sent with breadcrumbs, source context and the runtime they
 * happened in. `startSpan`, `logger` and `metrics` send traces, logs and metrics. Importing it does
 * nothing by itself.
 */
export {
  CLIENT_REPORT_INTERVAL_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  DEFAULT_INTEGRATION_NAMES,
  DEFAULT_MAX_EVENTS_PER_MINUTE,
  SDK_NAME,
  addAttachment,
  addBreadcrumb,
  addEventProcessor,
  addFeatureFlag,
  addIntegration,
  captureEvent,
  captureException,
  captureFeedback,
  captureCheckIn,
  captureMessage,
  close,
  createOpenFeatureHook,
  flush,
  getCurrentScope,
  getDefaultIntegrations,
  handleTunnelRequest,
  getGlobalScope,
  getIsolationScope,
  init,
  lastEventId,
  setAttribute,
  setAttributes,
  setContext,
  setExtra,
  setExtras,
  setFingerprint,
  setLevel,
  setTag,
  setTags,
  setUser,
  withIsolationScope,
  withMonitor,
  withScope,
} from './sdk.js';
export type { NodeFeedback, NodeOptions } from './sdk.js';
export type { Transport, TransportFactory, TransportOptions } from './transport.js';
export { NEVER_CAPTURED_STATUSES } from './fetch.js';
export { captureConsoleIntegration } from './console.js';
export { cron } from './cron.js';
export type { CronJobConstructor, CronJobParams, NodeCron, NodeSchedule } from './cron.js';
export { expressIntegration } from './instrumentation/express.js';
export type { ExpressIntegrationOptions, ExpressLayerType } from './instrumentation/express.js';
export { fastifyIntegration } from './instrumentation/fastify.js';
export type { FastifyIntegrationOptions } from './instrumentation/fastify.js';
export type { FrameworkErrorOptions } from './instrumentation/framework.js';
export { graphqlIntegration } from './instrumentation/graphql.js';
export type { GraphqlIntegrationOptions } from './instrumentation/graphql.js';
export { hapiIntegration } from './instrumentation/hapi.js';
export type { HapiIntegrationOptions } from './instrumentation/hapi.js';
export { honoIntegration } from './instrumentation/hono.js';
export type { HonoIntegrationOptions } from './instrumentation/hono.js';
export { koaIntegration } from './instrumentation/koa.js';
export type { KoaIntegrationOptions, KoaLayerType } from './instrumentation/koa.js';
export { nestIntegration } from './instrumentation/nest.js';
export type { NestIntegrationOptions } from './instrumentation/nest.js';
export { orpcIntegration } from './instrumentation/orpc.js';
export type { OrpcIntegrationOptions } from './instrumentation/orpc.js';
export { neonIntegration, postgresIntegration } from './instrumentation/postgres.js';
export type { PostgresIntegrationOptions } from './instrumentation/postgres.js';
export { mysqlIntegration, mysql2Integration } from './instrumentation/mysql.js';
export { instrumentPostgresJs, postgresJsIntegration } from './instrumentation/postgres-js.js';
export type { PostgresJsIntegrationOptions } from './instrumentation/postgres-js.js';
export { redisIntegration } from './instrumentation/redis.js';
export type { RedisIntegrationOptions } from './instrumentation/redis.js';
export { mongoIntegration, mongooseIntegration } from './instrumentation/mongo.js';
export { prismaIntegration } from './instrumentation/prisma.js';
export type { PrismaIntegrationOptions } from './instrumentation/prisma.js';
export { tediousIntegration } from './instrumentation/tedious.js';
export { clickhouseIntegration } from './instrumentation/clickhouse.js';
export {
  dataloaderIntegration,
  genericPoolIntegration,
  lruMemoizerIntegration,
} from './instrumentation/pools.js';
export { knexIntegration } from './instrumentation/knex.js';
export { amqplibIntegration } from './instrumentation/amqplib.js';
export { kafkajsIntegration } from './instrumentation/kafkajs.js';
export { bullmqIntegration } from './instrumentation/bullmq.js';
export {
  cronIntegration,
  nodeCronIntegration,
  nodeScheduleIntegration,
} from './instrumentation/schedules.js';
export { awsIntegration } from './instrumentation/aws.js';
export type { AwsOptions } from './instrumentation/aws.js';
export { awsLambdaWebIntegration } from './instrumentation/lambda-web.js';
export { fileSystemIntegration } from './instrumentation/file-system.js';
export type { FileSystemOptions } from './instrumentation/file-system.js';
export { nitroIntegration } from './instrumentation/nitro.js';
export type { NitroIntegrationOptions } from './instrumentation/nitro.js';
export { instrumentSupabaseClient, supabaseIntegration } from './instrumentation/supabase.js';
export type { SupabaseIntegrationOptions, SupabaseOptions } from './instrumentation/supabase.js';
export { trpcMiddleware } from './instrumentation/trpc.js';
export type { TrpcMiddlewareOptions } from './instrumentation/trpc.js';
export { vercelCronsIntegration } from './instrumentation/vercel-crons.js';
export type { VercelCron, VercelCronsOptions } from './instrumentation/vercel-crons.js';
export { firebaseIntegration } from './instrumentation/firebase.js';
export type { GenAiOptions, RecordContent } from './instrumentation/ai/model-call.js';
export {
  groqIntegration,
  instrumentGroqClient,
  instrumentOpenAiClient,
  instrumentTogetherClient,
  openAiIntegration,
  togetherIntegration,
} from './instrumentation/ai/openai.js';
export { anthropicIntegration, instrumentAnthropicClient } from './instrumentation/ai/anthropic.js';
export {
  googleGenAiIntegration,
  instrumentGoogleGenAiClient,
} from './instrumentation/ai/google-genai.js';
export { traceAgent, traceTool } from './instrumentation/ai/agents.js';
export type { AgentOptions, ToolOptions } from './instrumentation/ai/agents.js';
export { conversationIdIntegration, setConversationId } from './instrumentation/ai/conversation.js';
export { vercelAiIntegration, vercelAiTelemetry } from './instrumentation/ai/vercel-ai.js';
export type {
  VercelAiTelemetry,
  VercelAiTelemetryOptions,
} from './instrumentation/ai/vercel-ai.js';
export {
  createLangChainCallbackHandler,
  instrumentLangChainEmbeddings,
  langChainIntegration,
} from './instrumentation/ai/langchain.js';
export type { LangChainCallbackHandler } from './instrumentation/ai/langchain.js';
export { instrumentLangGraph, langGraphIntegration } from './instrumentation/ai/langgraph.js';
export { createFlueInstrumentation } from './instrumentation/ai/flue.js';
export type { FlueInstrumentation, FlueOptions } from './instrumentation/ai/flue.js';
export {
  eveConversationHook,
  eveInstrumentation,
  eveTracePolicy,
} from './instrumentation/ai/eve.js';
export type {
  EveConversationHookOptions,
  EveInstrumentation,
  EveInstrumentationOptions,
} from './instrumentation/ai/eve.js';
export { mcpIntegration, wrapMcpServer } from './instrumentation/ai/mcp.js';
export type { McpServerOptions } from './instrumentation/ai/mcp.js';
export { instrumentMistralClient, mistralIntegration } from './instrumentation/ai/mistral.js';
export { instrumentPiAiClient, piAiIntegration } from './instrumentation/ai/pi-ai.js';
export { instrumentMastra, mastraIntegration } from './instrumentation/ai/mastra.js';
export type { MastraOptions } from './instrumentation/ai/mastra.js';
export { instrumentPiDurable, piDurableIntegration } from './instrumentation/ai/pi-durable.js';
export { instrumentTanStackAi, tanStackAiIntegration } from './instrumentation/ai/tanstack-ai.js';
export { instrumentTypeSafeClient, typeSafeIntegration } from './instrumentation/ai/typesafe.js';
export { instrumentWorkersAiClient } from './instrumentation/ai/workers-ai.js';
export { httpIntegration, nodeFetchIntegration } from './instrumentation/http.js';
export type {
  HttpIntegrationOptions,
  NodeFetchIntegrationOptions,
} from './instrumentation/http.js';
export {
  consoleLoggingIntegration,
  createProbaraWinstonTransport,
} from './instrumentation/loggers.js';
export type { ConsoleLoggingOptions, WinstonTransportOptions } from './instrumentation/loggers.js';
export { pinoIntegration } from './instrumentation/pino.js';
export type { PinoIntegrationOptions } from './instrumentation/pino.js';
export { nodeProfilingIntegration, profiler } from './profiling.js';
export { nodeRuntimeMetricsIntegration } from './runtime-metrics.js';
export type { NodeRuntimeMetricsOptions } from './runtime-metrics.js';
export { createConsolaReporter } from '@probara/error-core';
export type {
  ConsolaLog,
  ConsolaReporter,
  ConsolaReporterOptions,
  ConsoleLogLevel,
} from '@probara/error-core';
export {
  childProcessIntegration,
  nodeSystemErrorIntegration,
  workerThreadsIntegration,
} from './node-errors.js';
export { spotlightIntegration } from './spotlight.js';
export type { SpotlightIntegration, SpotlightOptions } from './spotlight.js';
export { serveTunnelIntegration } from './tunnel.js';
export type { ServeTunnelIntegration, ServeTunnelOptions, TunnelOptions } from './tunnel.js';
export {
  DEFAULT_EVENT_LOOP_BLOCK_THRESHOLD_MS,
  type EventLoopBlockOptions,
} from './event-loop-block.js';
export {
  MAX_FEATURE_FLAGS,
  extraErrorDataIntegration,
  rewriteFramesIntegration,
  thirdPartyErrorFilterIntegration,
  zodErrorsIntegration,
} from '@probara/error-core';
export type { HttpErrorRules } from './fetch.js';
export { EXIT_FLUSH_TIMEOUT_MS } from './process.js';
export type { UncaughtExceptionMode, UnhandledRejectionMode } from './process.js';
export {
  probaraErrorHandler,
  probaraFastify,
  probaraHono,
  probaraRequestHandler,
} from './middleware.js';
export type { ErrorHandlerOptions } from './middleware.js';
export { openTelemetryIntegration } from './opentelemetry.js';
export { SESSION_FLUSH_INTERVAL_MS } from './sessions.js';
export { CONTEXT_LINES, MAX_SOURCE_FILE_BYTES } from './source.js';
export { VERSION } from './version.js';
export type {
  Attachment,
  Breadcrumb,
  CheckIn,
  CrontabSchedule,
  EventHint,
  EventProcessor,
  ExceptionValue,
  FeatureFlag,
  Integration,
  IntegrationsOption,
  IntervalSchedule,
  IntervalUnit,
  Level,
  Mechanism,
  MonitorConfig,
  MonitorSchedule,
  Pattern,
  ProbaraEvent,
  RequestInfo,
  Scope,
  ScopeData,
  StackFrame,
  TransportResponse,
  User,
} from '@probara/error-core';
export {
  continueTrace,
  getActiveSpan,
  getOtlpTracesEndpoint,
  getRootSpan,
  getTraceData,
  getTraceMetaTags,
  logger,
  metrics,
  setHttpStatus,
  setMeasurement,
  spanToJSON,
  startInactiveSpan,
  startNewTrace,
  startSpan,
  startSpanManual,
  suppressTracing,
  updateSpanName,
  withActiveSpan,
} from '@probara/error-core';
export type {
  AttributeValue,
  AttributeWithUnit,
  Attributes,
  CollectBehavior,
  DataCollectionOptions,
  FormattedMessage,
  IgnoreSpanRule,
  IncomingTrace,
  Log,
  LogLevel,
  Logger,
  Metric,
  MetricOptions,
  MetricType,
  OtlpEndpoint,
  SamplingContext,
  Span,
  SpanJson,
  SpanLink,
  SpanStatus,
  SpanTime,
  SpanView,
  StartSpanOptions,
  TelemetryOptions,
  TraceData,
  TracesSampler,
  TypedAttribute,
  TypedAttributes,
} from '@probara/error-core';
