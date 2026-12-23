---
'@probara/node': minor
---

The SDK traces your server by itself. With `tracesSampleRate` or `tracesSampler`, each request served over HTTP, HTTPS or HTTP/2 is a span, with those of its outgoing requests (`fetch`, `undici`, `node:http`) and of the steps of Express, Fastify, Koa, Hapi, Hono, Nest, GraphQL and oRPC inside. Each part is an integration you can configure or leave out, such as `httpIntegration` and `expressIntegration`.

Apps that run as ES modules start with `node --import @probara/node/register app.js`, so the SDK sees the libraries they import; it warns about the ones it cannot.

Without any middleware, each request now has a scope of its own, counts as a release health session, and its unhandled errors with no status or a 5xx one are sent, named by their route. Set `shouldHandleError: false` on the integration of your framework to send only what your code captures. Requests made with `node:http` are breadcrumbs too, and carry the trace to every URL unless `tracePropagationTargets` is set.
