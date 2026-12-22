---
'@probara/node': minor
---

The replay of the browser that made a request now arrives in `baggage`, with its trace. The `probara-replay-id` request header is no longer read, the `probara-replay-event` response header is no longer added, and `REPLAY_ID_HEADER` and `REPLAY_EVENT_HEADER` are gone. Your CORS configuration needs only `sentry-trace` and `baggage`.
