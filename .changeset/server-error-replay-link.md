---
'@probara/browser': minor
'@probara/angular': minor
'@probara/node': minor
---

Server errors show the replay of the browser that made the request, as one event. With the replay on, `@probara/browser` and `@probara/angular` send the header `probara-replay-id` to `replay.propagationTargets` (the `httpErrors` targets unless given). `@probara/node` reads it in the Express and Hono middleware and the new Fastify plugin `probaraFastify`, stores it on the request's events as `contexts.replay.replay_id`, and names the first event sent in the response header `probara-replay-event`; the browser then uploads its replay for that event, and `httpErrors` and the Angular interceptor no longer send that failed response again. A target on another origin must allow the request header (`Access-Control-Allow-Headers: probara-replay-id`); deploy the server first.
