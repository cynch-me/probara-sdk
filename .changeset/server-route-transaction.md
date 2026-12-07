---
'@probara/node': minor
'@probara/browser': minor
---

Server errors sent by the Express, Hono and Fastify middleware are named by their route in `transaction` (`POST /orders/:id/pay`) and carry `request.query_string` apart from `request.url`, and the parsed request body as `request.data`, scrubbed and bounded by the new `maxRequestBodySize` option. Scopes gain `setTransactionName`.
