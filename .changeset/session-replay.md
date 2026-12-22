---
'@probara/browser': minor
'@probara/angular': minor
---

Session replay: `replayIntegration` records what the visitor saw, with `replaysSessionSampleRate` and `replaysOnErrorSampleRate` to choose which sessions and errors send it, and `getReplay` to start, send and stop it by code. It tells dead and rage clicks, hydration errors, web vitals, memory, console lines and requests, with the headers and bodies of the URLs you allow. Every text and input is masked and media is blocked unless you allow them, and `replayCanvasIntegration` records canvases. An app that does not import them does not carry their code.

It replaces the `replay` option: remove `replay: { enabled: true }`, add `replayIntegration()` to `integrations` and set one of the two rates, which are 0 unless given. Requests no longer carry the `probara-replay-id` header. The replay id travels in `baggage` instead, so a failed request that `httpErrors` sends is no longer left out when `@probara/node` already sent the error of the server.

These exports of `@probara/browser` are gone, as nothing outside the SDK needs them: `REPLAY_IDLE_MS`, `REPLAY_LOOKBACK_MS`, `REPLAY_MAX_DURATION_MS`, `REPLAY_SEGMENT_INTERVAL_MS`, `parseReplayLinkId`, `REPLAY_ID_HEADER` and `REPLAY_EVENT_HEADER`. Remove their imports.

A replay marks when the visitor opened the feedback form.
