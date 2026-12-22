---
'@probara/node': minor
---

With tracing on, the SDK records what your server asks its databases, caches and queues: `pg`, `postgres`, Neon, `mysql`, `mysql2`, `tedious`, ClickHouse, `mongodb`, Mongoose, Prisma, `ioredis`, `redis`, `kafkajs`, `amqplib`, the AWS SDK 3, Firestore, `generic-pool` and `dataloader`. Queries are sent with their literals replaced and never with their values; messages carry the trace to who handles them, and never their body. `redisIntegration({ cachePrefixes })` turns the commands on your cache into cache spans.

`bullmqIntegration` and `knexIntegration` are optional. So are `cronIntegration`, `nodeCronIntegration` and `nodeScheduleIntegration`, which record each run of a scheduled job and check in those with a name as their monitor.

Nest records its scheduled methods, event listeners and BullMQ processors, and Firebase its functions, and their errors are sent: Nest and Firebase only log them. `httpErrors` now covers the requests made with `node:http` and `node:https` too, not only `fetch`.
