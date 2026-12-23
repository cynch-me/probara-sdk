---
'@probara/node': minor
---

With tracing on, the SDK records the AI agents and MCP servers you run: the calls of `openai`, `@anthropic-ai/sdk`, `@google/genai`, `@mistralai/mistralai`, `groq-sdk` and `together-ai`, the Vercel AI SDK 5 and later, LangChain and LangGraph, and the servers and clients of `@modelcontextprotocol`, versions 1 and 2, in one trace. Each span carries the model, the tokens used and the errors; streams are followed to their end.

Prompts, answers, tool arguments and results are not sent unless you turn on `dataCollection.genAI` or `dataCollection.mcp`, or `recordInputs` and `recordOutputs` of an integration.

`traceAgent`, `traceTool` and `setConversationId` record your own agents, and `wrapMcpServer`, `vercelAiTelemetry`, `createLangChainCallbackHandler` and the `instrument…` functions do the same in a bundled server.
