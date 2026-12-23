# @probara/browser

## 0.8.0

### Minor Changes

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`18ae96c`](https://github.com/cynch-me/probara-sdk/commit/18ae96c733287d73aa64cb9d441af65184249811) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Under `provideProbara`, `browserTracingIntegration` names the page load and the navigations after the route of the Angular router, with a span for the work of the router. `TraceDirective`, `TraceClass` and `TraceMethod` record the mount of elements and components and the calls of methods. `provideProbara` starts nothing on a server that renders the app, instead of failing.

  `setBrowserTracingRoute` of `@probara/browser` lets any router name the open page load or navigation once it knows the route.

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`8749540`](https://github.com/cynch-me/probara-sdk/commit/87495404bb36455b25af1bb859c671963d3a26f2) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Breadcrumbs of clicks, file choices and typing, INP and click spans, and the clicks of replays name the React component they happened on, in apps built with `reactComponentAnnotation` of the Probara bundler plugins or with the `data-sentry-component` attributes of Sentry's.

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`bdb8d9e`](https://github.com/cynch-me/probara-sdk/commit/bdb8d9effac4752fe42339edbf14310457525f50) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Tracing, logs and metrics: `startSpan` and its variants with `tracesSampleRate` or `tracesSampler`, `logger` and `metrics`, with typed attributes, `ignoreSpans`, `beforeSendSpan`, `beforeSendLog` and `beforeSendMetric`. An app that only reports errors does not carry their code; without a bundler, load `dist/probara.browser.telemetry.min.js` for them.

  The trace of a request now travels in the `sentry-trace` and `baggage` headers instead of `probara-trace`, and in `traceparent` too with `propagateTraceparent`: update the browser and the server SDK together, and allow `sentry-trace, baggage` in the CORS configuration of APIs on another origin. `tracePropagationTargets` now replaces the page's own origin instead of adding to it, and its strings match any part of the URL. `traceHeadersFor` replaces `traceHeaderFor`.

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`37d7964`](https://github.com/cynch-me/probara-sdk/commit/37d79647c337847157c1d42115234ad57450391e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `browserTracingIntegration` traces the page by itself: its load and navigations, its `fetch` and `XMLHttpRequest` requests, its resources, long animation frames and long tasks, and its web vitals (LCP, CLS, INP, TTFB, FCP and FP) with the elements that caused them. Each trace is linked to the one before it. `startBrowserTracingPageLoadSpan` and `startBrowserTracingNavigationSpan` let a router name its routes, and `userTimingIntegration`, `elementTimingIntegration` and `interactionsIntegration` add marks and measures, element timings and clicks. An app that does not import them does not carry their code.

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`18ae96c`](https://github.com/cynch-me/probara-sdk/commit/18ae96c733287d73aa64cb9d441af65184249811) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The logs you already write are sent as structured logs: `consoleLoggingIntegration` for the console and `createConsolaReporter` for Consola, and in `@probara/node` `pinoIntegration` for Pino 8 and later and `createProbaraWinstonTransport` for Winston 3.

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`dae0ec0`](https://github.com/cynch-me/probara-sdk/commit/dae0ec0a45ea99eeda0162c635cf6f229485085b) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Continuous profiling: `nodeProfilingIntegration` in `@probara/node` samples the CPU of the process with the profiler built into Node, without a native addon, and `browserProfilingIntegration` in `@probara/browser` and `@probara/angular` samples the page in Chromium. `profileSessionSampleRate` sets the share of sessions profiled, and `profileLifecycle` whether they record while a trace is open or between `startProfiler()` and `stopProfiler()` of `profiler` (Node) or `uiProfiler` (browser). Spans and errors link to the profile they happened in. An app that does not import the browser integration does not carry its code.

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`8206487`](https://github.com/cynch-me/probara-sdk/commit/82064877c0dea63a9e2ee07bfbdc9a0d2abbc01f) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Session replay: `replayIntegration` records what the visitor saw, with `replaysSessionSampleRate` and `replaysOnErrorSampleRate` to choose which sessions and errors send it, and `getReplay` to start, send and stop it by code. It tells dead and rage clicks, hydration errors, web vitals, memory, console lines and requests, with the headers and bodies of the URLs you allow. Every text and input is masked and media is blocked unless you allow them, and `replayCanvasIntegration` records canvases. An app that does not import them does not carry their code.

  It replaces the `replay` option: remove `replay: { enabled: true }`, add `replayIntegration()` to `integrations` and set one of the two rates, which are 0 unless given. Requests no longer carry the `probara-replay-id` header. The replay id travels in `baggage` instead, so a failed request that `httpErrors` sends is no longer left out when `@probara/node` already sent the error of the server.

  These exports of `@probara/browser` are gone, as nothing outside the SDK needs them: `REPLAY_IDLE_MS`, `REPLAY_LOOKBACK_MS`, `REPLAY_MAX_DURATION_MS`, `REPLAY_SEGMENT_INTERVAL_MS`, `parseReplayLinkId`, `REPLAY_ID_HEADER` and `REPLAY_EVENT_HEADER`. Remove their imports.

  A replay marks when the visitor opened the feedback form.

### Patch Changes

- [#59](https://github.com/cynch-me/probara-sdk/pull/59) [`16a1acb`](https://github.com/cynch-me/probara-sdk/commit/16a1acbabdeab948bf63e1209866cf91ba84c016) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - An app built with webpack 5.114 in production mode sends its errors again: webpack's own minifier dropped a function of the SDK, which then reported every error as an internal one of its own.
- Updated dependencies [[`bdb8d9e`](https://github.com/cynch-me/probara-sdk/commit/bdb8d9effac4752fe42339edbf14310457525f50), [`37d7964`](https://github.com/cynch-me/probara-sdk/commit/37d79647c337847157c1d42115234ad57450391e), [`8206487`](https://github.com/cynch-me/probara-sdk/commit/82064877c0dea63a9e2ee07bfbdc9a0d2abbc01f)]:
  - @probara/vis-capture@0.9.0

## 0.7.0

### Minor Changes

- [#57](https://github.com/cynch-me/probara-sdk/pull/57) [`b7fd906`](https://github.com/cynch-me/probara-sdk/commit/b7fd906cc3ec00478c87fe42189975bc4990e9eb) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Cron monitoring: `captureCheckIn(checkIn, monitorConfig?)` sends a check-in (`in_progress`, `ok` or `error`) and returns its `check_in_id`, and `withMonitor(slug, callback, monitorConfig?)` wraps a sync or async job between an `in_progress` check-in and an `ok` or `error` one with its duration. `monitorConfig` creates or updates the monitor (crontab or interval schedule, check-in margin, max runtime, time zone, failure and recovery thresholds). Check-ins honor the `monitor` rate-limit category.

## 0.6.0

### Minor Changes

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`cf9f20e`](https://github.com/cynch-me/probara-sdk/commit/cf9f20e545466b78f9a367256df79e22f886dbd1) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Linked errors carry their place in the chain: an error's `cause` and the `errors` of an `AggregateError` are sent with `mechanism.source`, `exception_id` and `parent_id`, and an `AggregateError` is marked `is_exception_group`.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`b76bc73`](https://github.com/cynch-me/probara-sdk/commit/b76bc73f7cba7afb96a081328ec00164c9ee41a6) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Events carry `contexts.device` and `contexts.culture`; browser events also carry `contexts.app.app_start_time`, and Node events `contexts.cloud_resource` on the cloud platforms the SDK detects.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`fbc8819`](https://github.com/cynch-me/probara-sdk/commit/fbc88193d75ac0663fb4f9ae0cb56a988a6d3da9) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The feedback widget lets the visitor add a screenshot: the visible page where the browser can capture it, or an image of their own otherwise. It is sent as an attachment of the feedback; `feedback.enableScreenshot: false` turns it off. `captureFeedback` takes `attachments` too.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`e4cd15e`](https://github.com/cynch-me/probara-sdk/commit/e4cd15e58add642db2b9f5d6efedfbe7aef0b3bb) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Integrations and event processors: the `integrations` and `defaultIntegrations` options, `addIntegration`, `addEventProcessor` and `scope.addEventProcessor`; events list the integrations in `sdk.integrations`, and Node events their package in `sdk.packages`. `debug: true` logs the start, the integrations and each event sent with Probara's answer. `captureEvent` keeps breadcrumbs given as a list. The browser's per-minute event cap is the new `maxEventsPerMinute` option, 10 unless given.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`13007fd`](https://github.com/cynch-me/probara-sdk/commit/13007fdc5bf836bfbd549da82384f7df1144d1df) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Feature flags and optional integrations. `addFeatureFlag` and `createOpenFeatureHook` list the last 100 evaluated flags in `contexts.flags`. New integrations: `extraErrorDataIntegration`, `rewriteFramesIntegration`, `zodErrorsIntegration` and `thirdPartyErrorFilterIntegration` in both SDKs, `contextLinesIntegration` for inline scripts in the browser, and `captureConsoleIntegration` in Node. The bundler plugins take an `applicationKey` that `thirdPartyErrorFilterIntegration` reads.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`89465a9`](https://github.com/cynch-me/probara-sdk/commit/89465a9d4b6033801989d7e86ecdd57c7b72019e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `replay.sessionSampleRate` uploads the replay of that share of page loads from their first error, without waiting for Probara to ask; `replay.onErrorSampleRate` keeps the rolling replay on only for that share of the others.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`33fcdf0`](https://github.com/cynch-me/probara-sdk/commit/33fcdf0ee11c164e65b9d7239754117c2650f6ea) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Server errors sent by the Express, Hono and Fastify middleware are named by their route in `transaction` (`POST /orders/:id/pay`) and carry `request.query_string` apart from `request.url`, and the parsed request body as `request.data`, scrubbed and bounded by the new `maxRequestBodySize` option. Scopes gain `setTransactionName`.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`d741483`](https://github.com/cynch-me/probara-sdk/commit/d7414833d4d494f49026fd7afe20773dd3349c92) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Typing in a field adds a `ui.input` breadcrumb per pause, naming the field by its selector; the typed value is never sent.

### Patch Changes

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`5fd152d`](https://github.com/cynch-me/probara-sdk/commit/5fd152da6040a70bca181f63ee8dd6cd1d4b68fe) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A DSN may end in a numeric project segment (`https://<key>@<host>/1`), the form Probara now shows so Sentry SDKs accept the same DSN. The segment is ignored: events still go to `/api/v1/public/errors/envelope`. Release this before or with the Probara change that shows the new DSN.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`fdf9f5f`](https://github.com/cynch-me/probara-sdk/commit/fdf9f5fd8bd39bac8ebecced0868291d3361d007) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The wrapper the SDK puts around timer, animation frame and event listener callbacks no longer appears as the outermost frame of the page's errors.

## 0.5.0

### Minor Changes

- [#53](https://github.com/cynch-me/probara-sdk/pull/53) [`ec7c286`](https://github.com/cynch-me/probara-sdk/commit/ec7c286f8a529314732c9300b96a1b313a710490) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Errors carry what an agent needs to diagnose them. A failed HTTP request is titled `<METHOD> <path> → <status>` (`POST /pm_upload_bulk → 500`), with `transaction` set to `<METHOD> <path>` and the fingerprint `['{{ default }}', method, path, status]`, so each endpoint gets its own issue; path segments that are ids become `{id}`. The new opt-in `httpErrors.captureResponseBody` (browser, Angular and Node) adds a redacted excerpt of a JSON, XML or text error body, at most 4096 characters, as `contexts.response.data`. Every event carries `contexts.trace`: the browser keeps a trace per page load, renewed on each client-side navigation, and sends `probara-trace: <trace_id>-<span_id>` to same-origin requests and to the new `tracePropagationTargets` (a cross-origin target must allow the header in `Access-Control-Allow-Headers`); the Express, Hono and Fastify middleware of `@probara/node` continue that trace on the request's events, and each Node event outside a request gets a trace of its own. Click breadcrumbs carry the control's label (`button "Upload"`, `data.label`), choosing files adds a `ui.input` breadcrumb with the count and MIME types of the files (never their names), and breadcrumbs are kept in timestamp order. In `@probara/vis-capture`, click targets carry `label`, file inputs give `files: { count, types }`, and the network capture can read failed response bodies alone (`captureFailedResponseBodies`, `failedResponseBodies` on the shared capture).

### Patch Changes

- Updated dependencies [[`ec7c286`](https://github.com/cynch-me/probara-sdk/commit/ec7c286f8a529314732c9300b96a1b313a710490)]:
  - @probara/vis-capture@0.8.0

## 0.4.0

### Minor Changes

- [#49](https://github.com/cynch-me/probara-sdk/pull/49) [`9b81373`](https://github.com/cynch-me/probara-sdk/commit/9b8137328262b8cfe1b4b691b9bf6222a4ac59f1) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Error replays are continuous, like Sentry's on-error mode: once Probara asks for the replay of an
  error, the tab uploads its last minute, then every 5 seconds what happened since, also when the page
  is hidden and after a reload, for up to an hour, until 15 minutes pass without user activity, or
  until Probara stops it. Every later error of the tab, from the browser or from a server running
  `@probara/node`, links to that replay. There is no longer one replay per tab: every event carries
  `contexts.replay.replay_id` while the replay records, requests to the propagation targets always
  carry `probara-replay-id`, and every feedback carries the last minute of the replay.
  `@probara/vis-capture` reads the replay incrementally: `eventsSince` and `sequence` on the
  recorder, `replaySince` and `checkout` on the shared capture, and `sequence` on a snapshot.

### Patch Changes

- Updated dependencies [[`9b81373`](https://github.com/cynch-me/probara-sdk/commit/9b8137328262b8cfe1b4b691b9bf6222a4ac59f1)]:
  - @probara/vis-capture@0.7.0

## 0.3.2

### Patch Changes

- [#47](https://github.com/cynch-me/probara-sdk/pull/47) [`1d38120`](https://github.com/cynch-me/probara-sdk/commit/1d38120efb4f751999ea6d89778253ace002bf93) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - An Angular app on zone.js no longer freezes with the replay on. The replay recorder watched the page's DOM changes through zone.js's `MutationObserver`, so a replay started inside Angular's zone ran change detection after every DOM change, and a template that touches the DOM while it is checked never let the page rest. The recorder now uses the browser's own `MutationObserver`, as rrweb does, and `provideProbara` starts `@probara/browser` outside Angular's zone, so its listeners, timers and replay never run change detection. The replay link also no longer makes Chrome log `Refused to get unsafe header "probara-replay-event"` for each XHR to a cross-origin target whose response does not expose that header: it reads only the headers the response exposes.
- Updated dependencies [[`1d38120`](https://github.com/cynch-me/probara-sdk/commit/1d38120efb4f751999ea6d89778253ace002bf93)]:
  - @probara/vis-capture@0.6.1

## 0.3.1

### Patch Changes

- [#45](https://github.com/cynch-me/probara-sdk/pull/45) [`acc7102`](https://github.com/cynch-me/probara-sdk/commit/acc710214547017b51549095c760eaef92f990c3) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Publishes `propagateHeader` in `@probara/vis-capture`. `@probara/browser` 0.3.0 imports it, but `@probara/vis-capture` was not released with the server error replay link, so `@probara/browser` and `@probara/angular` 0.3.0 failed to build against the published 0.5.0 (`No matching export in "@probara/vis-capture" for import "propagateHeader"`). `@probara/browser`, `@probara/angular` and `@probara/vis` are released on the new `@probara/vis-capture`, so an app with both Vis and error monitoring still loads one capture engine.
- Updated dependencies [[`acc7102`](https://github.com/cynch-me/probara-sdk/commit/acc710214547017b51549095c760eaef92f990c3)]:
  - @probara/vis-capture@0.6.0

## 0.3.0

### Minor Changes

- [#43](https://github.com/cynch-me/probara-sdk/pull/43) [`e4f33b9`](https://github.com/cynch-me/probara-sdk/commit/e4f33b916fd69b8222d85bfeb3fe0a738d68936a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Server errors show the replay of the browser that made the request, as one event. With the replay on, `@probara/browser` and `@probara/angular` send the header `probara-replay-id` to `replay.propagationTargets` (the `httpErrors` targets unless given). `@probara/node` reads it in the Express and Hono middleware and the new Fastify plugin `probaraFastify`, stores it on the request's events as `contexts.replay.replay_id`, and names the first event sent in the response header `probara-replay-event`; the browser then uploads its replay for that event, and `httpErrors` and the Angular interceptor no longer send that failed response again. A target on another origin must allow the request header (`Access-Control-Allow-Headers: probara-replay-id`); deploy the server first.

## 0.2.0

### Minor Changes

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`635c97e`](https://github.com/cynch-me/probara-sdk/commit/635c97e206033cf2334978850c1019bff0f0172e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Event attachments, as in Sentry's SDKs. `addAttachment({ filename, data, contentType })` and
  `scope.addAttachment` send a file with every later event of the scope, and
  `captureException(error, { attachments })` with that event only, as envelope `attachment` items.
  A file over 2 MB, and the files past 5 MB for one event, are left out.

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`8e2938d`](https://github.com/cynch-me/probara-sdk/commit/8e2938d6629f98035fcc43ac596a741bad1d2106) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Release health sessions, as in Sentry's SDKs, with the `autoSessionTracking` option (on unless
  false). The browser SDK sends a `session` for each page load and history navigation, updated by
  its first error and when an unhandled error crashes it. The Node SDK counts each request run
  through the Express or Hono middleware as exited, errored or crashed, and sends the counts per
  minute as `sessions` every minute, on `flush()` and on `close()`. Sessions are never sent
  without a release, and `X-Probara-Rate-Limits` stops them under the `session` category.

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`82612ee`](https://github.com/cynch-me/probara-sdk/commit/82612ee42a4eade2d55a2b50ee9840d55aba8b61) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Errors during test runs: the SDK attaches `globalThis.__PROBARA_TEST_CONTEXT__`
  (`{ runUlid, automationKey }`, set by the test context of the Probara Playwright and Cypress
  reporters) to every event built while it is set, as `contexts.probara_test`. A malformed value is
  ignored.

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`a31892e`](https://github.com/cynch-me/probara-sdk/commit/a31892ede36f405b271a39754c6ed04305c42554) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - User feedback, as in Sentry's SDKs. `captureFeedback({ message, name, email, associatedEventId })`
  sends a `feedback` envelope item, never counted as an error event, and stopped by
  `X-Probara-Rate-Limits` under its own `feedback` category. In the browser, the opt-in
  `feedback: { enabled: true }` option shows a Send feedback button that opens a form for a name,
  an email and a message (`autoInject: false` with `attachFeedbackTo(element)` or `openFeedback()`
  to open it from your page), and `showReportDialog({ eventId })` asks what happened after an error
  and links the answer to it. The widget, in English and Spanish, loads only the first time it is
  shown. With the replay on, feedback carries the replay of the last minute in the same envelope,
  at most once per tab session.

## 0.1.0

### Minor Changes

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`4500a1d`](https://github.com/cynch-me/probara-sdk/commit/4500a1d8a118b3d25fac94a01fba8b7869a66109) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New package: `@probara/browser`, error monitoring for the browser. `init({ dsn })` sends the
  window's uncaught errors and unhandled rejections, and `captureException` and `captureMessage`
  send your own, with parsed stack traces (Chrome, Firefox and Safari), breadcrumbs (console, fetch
  and XHR, clicks, navigations), browser, OS, device and session context, and an opaque user only.
  `ignoreErrors`, `allowUrls`, `denyUrls`, `sampleRate`, `beforeSend`, `beforeBreadcrumb`,
  deduplication and a limit of 10 events a minute keep noise out; HTTP 5xx are breadcrumbs unless
  their URL is in `httpErrors.targets`, `captureHttpError` sends the failures a framework's HTTP client
  reports, and 400, 401 and 404 are never events. With
  `replay: { enabled: true }`, the last minute of the page is uploaded when Probara asks for it, once
  per tab session, from the capture Probara Vis shares when it runs on the same page.

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`ef198d3`](https://github.com/cynch-me/probara-sdk/commit/ef198d3fe253a464a17b74e9a361316425c9a7b0) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A script-tag build, `dist/probara.browser.min.js`, sets the global `Probara`, and the README
  documents a loader snippet that queues calls, uncaught errors and unhandled rejections until the
  script arrives. The replay loads only when it is on (from the engine's published replay script in
  the script-tag build). On a page without Probara Vis, the shared capture keeps error-sized buffers
  and no request or response bodies, and events list `npm:@probara/browser` in `sdk.packages`.

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`8a61a6c`](https://github.com/cynch-me/probara-sdk/commit/8a61a6ca6208cddb064819a8df88340a43642bd1) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New options, as in Sentry's SDKs: `enabled`, `debug`, `dist`, `tunnel`, a custom `transport`,
  `sendDefaultPii`, `normalizeDepth`, `maxValueLength`, `attachStacktrace` and
  `sendClientReports`; `@probara/node` also takes `allowUrls` and `denyUrls`. The release defaults
  to the one the bundler plugins inject (`globalThis.PROBARA_RELEASE`), after `PROBARA_RELEASE` in
  Node. New functions: `lastEventId`, `setExtras`, `setLevel`, `setFingerprint`,
  `getCurrentScope` and `getIsolationScope`.

  Envelopes that fail to send for a network error or a 5xx are retried with exponential backoff and
  jitter (kept in IndexedDB in the browser and sent when it is back online or on the next `init`,
  in memory in Node); `X-Probara-Rate-Limits` stops the categories it names; the counts of dropped
  events are sent as `client_report` items. In the browser, errors thrown in `setTimeout`,
  `setInterval`, `requestAnimationFrame` and event listener callbacks are captured with
  `mechanism: instrument`, and `captureConsole` and `reportingObserver` send console calls and
  browser reports as messages. Node events carry the app's `modules`, and Angular router
  navigations are breadcrumbs with their route paths.

### Patch Changes

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`f9e6934`](https://github.com/cynch-me/probara-sdk/commit/f9e6934c90c90d5cba489321b13e6f566962840a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - The replay uploaded with an event now carries the console, the network requests (without their
  bodies) and the user events of the same window, as custom replay events tagged `probara.console`,
  `probara.network` and `probara.events` whose payload is the entry Probara Vis uploads, so the
  error replay shows them in step with the page. Entries older than the replay are left out.

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`4e2d374`](https://github.com/cynch-me/probara-sdk/commit/4e2d37445e5a795a003165a1c549f25f5785435e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Events list the debug IDs of the files their frames are in (`debug_meta.images`), from the files `probara sourcemaps inject` prepared, so Probara symbolicates them with the uploaded source maps.
- Updated dependencies [[`740baeb`](https://github.com/cynch-me/probara-sdk/commit/740baeb7d1a466650ba4ad837048467cf6a3f791), [`2acc72a`](https://github.com/cynch-me/probara-sdk/commit/2acc72aa1d1cfe6e23b4bc474171b7c8772138e3), [`8d12fbf`](https://github.com/cynch-me/probara-sdk/commit/8d12fbfd80fa7877cb8146ddebbfa52bcef0c842)]:
  - @probara/vis-capture@0.5.0
