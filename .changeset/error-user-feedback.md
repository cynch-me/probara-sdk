---
'@probara/browser': minor
'@probara/node': minor
'@probara/angular': minor
---

User feedback, as in Sentry's SDKs. `captureFeedback({ message, name, email, associatedEventId })`
sends a `feedback` envelope item, never counted as an error event, and stopped by
`X-Probara-Rate-Limits` under its own `feedback` category. In the browser, the opt-in
`feedback: { enabled: true }` option shows a Send feedback button that opens a form for a name,
an email and a message (`autoInject: false` with `attachFeedbackTo(element)` or `openFeedback()`
to open it from your page), and `showReportDialog({ eventId })` asks what happened after an error
and links the answer to it. The widget, in English and Spanish, loads only the first time it is
shown. With the replay on, feedback carries the replay of the last minute in the same envelope,
at most once per tab session.
