---
'@probara/node': minor
---

With tracing on, the SDK also records Mastra, TanStack AI, `@earendil-works/pi-ai`, the runs of `@earendil-works/pi-durable` and the decisions of `@typesafe-ai/sdk`, each with its model calls and tools and none of them counted twice. `instrumentMastra`, `instrumentTanStackAi`, `instrumentPiAiClient`, `instrumentPiDurable` and `instrumentTypeSafeClient` do the same in a bundled server, and `instrumentWorkersAiClient` follows the binding of Workers AI. As with the other libraries, prompts, answers, tool arguments and results are not sent unless you ask.

More calls of the libraries it already followed get a span: the conversations and decisions of `openai`, the interactions and decisions of `@google/genai`, the agents of `@mistralai/mistralai` and the text completions of `@anthropic-ai/sdk`. A client that `withOptions()` makes of an instrumented one keeps its spans.

The failure of a task tool of an MCP server is sent as an error. A response whose `writeHead` is given a `Server-Timing` header names its trace too, beside the value of the app. `context.attach()` of `@opentelemetry/api` works with `enableOpenTelemetrySetup`.
