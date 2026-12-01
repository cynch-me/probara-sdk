---
'@probara/browser': minor
'@probara/angular': minor
'@probara/vis-capture': minor
'@probara/node': patch
---

Error replays are continuous, like Sentry's on-error mode: once Probara asks for the replay of an
error, the tab uploads its last minute, then every 5 seconds what happened since, also when the page
is hidden and after a reload, for up to an hour, until 15 minutes pass without user activity, or
until Probara stops it. Every later error of the tab, from the browser or from a server running
`@probara/node`, links to that replay. There is no longer one replay per tab: every event carries
`contexts.replay.replay_id` while the replay records, requests to the propagation targets always
carry `probara-replay-id`, and every feedback carries the last minute of the replay.
`@probara/vis-capture` reads the replay incrementally: `eventsSince` and `sequence` on the
recorder, `replaySince` and `checkout` on the shared capture, and `sequence` on a snapshot.
