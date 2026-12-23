---
'@probara/node': minor
---

Amazon Bedrock and Flue are recorded, with their models, tokens and tools: Bedrock without any code, Flue with `instrument(Probara.createFlueInstrumentation())`. So are the tool runners of `@anthropic-ai/sdk`, with their tools, and the classifiers of `@langchain/typesafe`. `eveInstrumentation` and `eveConversationHook` group the sessions of eve in conversations. A model call that a library also reports to OpenTelemetry counts once.

The clients of AWS tell more of what they do (the tables of DynamoDB, the queues, topics, functions, streams, secrets and state machines), and SQS, SNS and Lambda pass the trace on.

New on by default: the errors that end a worker thread, the routes, middleware, storage and errors of Nitro 3 and h3 2, the context of AWS Lambda web functions, and a release health session for a process that serves no requests.

New to add: `trpcMiddleware`, `supabaseIntegration`, `fileSystemIntegration`, `vercelCronsIntegration`, `serveTunnelIntegration` and `handleTunnelRequest` to pass on what the SDK of your pages sends, the `spotlight` option, `instrumentPostgresJs` for `postgres` 3 in a bundled server, and `withIsolationScope`.

A call to a model, a tool, Kafka or dataloader that fails and that nobody awaits is an unhandled rejection again, as it is without the SDK.
