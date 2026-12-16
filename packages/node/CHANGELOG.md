# @probara/node

## 0.6.0

### Minor Changes

- [#57](https://github.com/cynch-me/probara-sdk/pull/57) [`b7fd906`](https://github.com/cynch-me/probara-sdk/commit/b7fd906cc3ec00478c87fe42189975bc4990e9eb) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Cron monitoring: `captureCheckIn(checkIn, monitorConfig?)` sends a check-in (`in_progress`, `ok` or `error`) and returns its `check_in_id`, and `withMonitor(slug, callback, monitorConfig?)` wraps a sync or async job between an `in_progress` check-in and an `ok` or `error` one with its duration. `monitorConfig` creates or updates the monitor (crontab or interval schedule, check-in margin, max runtime, time zone, failure and recovery thresholds). Check-ins honor the `monitor` rate-limit category.

- [#57](https://github.com/cynch-me/probara-sdk/pull/57) [`8281a42`](https://github.com/cynch-me/probara-sdk/commit/8281a4228441fd01e5d524f112979de61ba67192) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `Probara.cron.instrumentCron`, `instrumentNodeCron` and `instrumentNodeSchedule` send cron monitoring check-ins for each run of a `cron`, `node-cron` or `node-schedule` job, with the job's schedule converted to a five-field crontab and time zone as the monitor config.

## 0.5.0

### Minor Changes

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`cf9f20e`](https://github.com/cynch-me/probara-sdk/commit/cf9f20e545466b78f9a367256df79e22f886dbd1) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Linked errors carry their place in the chain: an error's `cause` and the `errors` of an `AggregateError` are sent with `mechanism.source`, `exception_id` and `parent_id`, and an `AggregateError` is marked `is_exception_group`.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`b76bc73`](https://github.com/cynch-me/probara-sdk/commit/b76bc73f7cba7afb96a081328ec00164c9ee41a6) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Events carry `contexts.device` and `contexts.culture`; browser events also carry `contexts.app.app_start_time`, and Node events `contexts.cloud_resource` on the cloud platforms the SDK detects.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`f714d6e`](https://github.com/cynch-me/probara-sdk/commit/f714d6e8a768db8efc3c83c6166d02a0923388b9) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `eventLoopBlock` sends one `ApplicationNotResponding` event a process, with the main thread's stack, when the event loop blocks past its threshold (5000 ms unless given).

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`e4cd15e`](https://github.com/cynch-me/probara-sdk/commit/e4cd15e58add642db2b9f5d6efedfbe7aef0b3bb) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Integrations and event processors: the `integrations` and `defaultIntegrations` options, `addIntegration`, `addEventProcessor` and `scope.addEventProcessor`; events list the integrations in `sdk.integrations`, and Node events their package in `sdk.packages`. `debug: true` logs the start, the integrations and each event sent with Probara's answer. `captureEvent` keeps breadcrumbs given as a list. The browser's per-minute event cap is the new `maxEventsPerMinute` option, 10 unless given.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`bc0a0fd`](https://github.com/cynch-me/probara-sdk/commit/bc0a0fdb9e7cc3e959b9b35d4b5ec5b6fcfebe05) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `includeLocalVariables: true` adds the local variables of the app's frames to the frames of thrown errors, as `vars`: at most 50 a frame, strings cut at 200 characters, objects named by their class.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`1f599c9`](https://github.com/cynch-me/probara-sdk/commit/1f599c9487642ce2627e5cb5b0c5fe38f0de4802) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `onFatalError` replaces the exit after an uncaught exception or a strict unhandled rejection. Node system errors carry `contexts.node_system_error` (`code`, `errno`, `syscall`; paths only with `sendDefaultPii`), and child processes that fail leave a `child_process` breadcrumb.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`dc65001`](https://github.com/cynch-me/probara-sdk/commit/dc65001f9cd4b78075e9ccac3a05f2fa4820edda) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - `captureFeedback` takes `attachments`: the files are sent with the feedback, each at most 2 MiB.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`13007fd`](https://github.com/cynch-me/probara-sdk/commit/13007fdc5bf836bfbd549da82384f7df1144d1df) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Feature flags and optional integrations. `addFeatureFlag` and `createOpenFeatureHook` list the last 100 evaluated flags in `contexts.flags`. New integrations: `extraErrorDataIntegration`, `rewriteFramesIntegration`, `zodErrorsIntegration` and `thirdPartyErrorFilterIntegration` in both SDKs, `contextLinesIntegration` for inline scripts in the browser, and `captureConsoleIntegration` in Node. The bundler plugins take an `applicationKey` that `thirdPartyErrorFilterIntegration` reads.

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`33fcdf0`](https://github.com/cynch-me/probara-sdk/commit/33fcdf0ee11c164e65b9d7239754117c2650f6ea) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Server errors sent by the Express, Hono and Fastify middleware are named by their route in `transaction` (`POST /orders/:id/pay`) and carry `request.query_string` apart from `request.url`, and the parsed request body as `request.data`, scrubbed and bounded by the new `maxRequestBodySize` option. Scopes gain `setTransactionName`.

### Patch Changes

- [#55](https://github.com/cynch-me/probara-sdk/pull/55) [`5fd152d`](https://github.com/cynch-me/probara-sdk/commit/5fd152da6040a70bca181f63ee8dd6cd1d4b68fe) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - A DSN may end in a numeric project segment (`https://<key>@<host>/1`), the form Probara now shows so Sentry SDKs accept the same DSN. The segment is ignored: events still go to `/api/v1/public/errors/envelope`. Release this before or with the Probara change that shows the new DSN.

## 0.4.0

### Minor Changes

- [#53](https://github.com/cynch-me/probara-sdk/pull/53) [`ec7c286`](https://github.com/cynch-me/probara-sdk/commit/ec7c286f8a529314732c9300b96a1b313a710490) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Errors carry what an agent needs to diagnose them. A failed HTTP request is titled `<METHOD> <path> → <status>` (`POST /pm_upload_bulk → 500`), with `transaction` set to `<METHOD> <path>` and the fingerprint `['{{ default }}', method, path, status]`, so each endpoint gets its own issue; path segments that are ids become `{id}`. The new opt-in `httpErrors.captureResponseBody` (browser, Angular and Node) adds a redacted excerpt of a JSON, XML or text error body, at most 4096 characters, as `contexts.response.data`. Every event carries `contexts.trace`: the browser keeps a trace per page load, renewed on each client-side navigation, and sends `probara-trace: <trace_id>-<span_id>` to same-origin requests and to the new `tracePropagationTargets` (a cross-origin target must allow the header in `Access-Control-Allow-Headers`); the Express, Hono and Fastify middleware of `@probara/node` continue that trace on the request's events, and each Node event outside a request gets a trace of its own. Click breadcrumbs carry the control's label (`button "Upload"`, `data.label`), choosing files adds a `ui.input` breadcrumb with the count and MIME types of the files (never their names), and breadcrumbs are kept in timestamp order. In `@probara/vis-capture`, click targets carry `label`, file inputs give `files: { count, types }`, and the network capture can read failed response bodies alone (`captureFailedResponseBodies`, `failedResponseBodies` on the shared capture).

## 0.3.1

### Patch Changes

- [#49](https://github.com/cynch-me/probara-sdk/pull/49) [`9b81373`](https://github.com/cynch-me/probara-sdk/commit/9b8137328262b8cfe1b4b691b9bf6222a4ac59f1) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Error replays are continuous, like Sentry's on-error mode: once Probara asks for the replay of an
  error, the tab uploads its last minute, then every 5 seconds what happened since, also when the page
  is hidden and after a reload, for up to an hour, until 15 minutes pass without user activity, or
  until Probara stops it. Every later error of the tab, from the browser or from a server running
  `@probara/node`, links to that replay. There is no longer one replay per tab: every event carries
  `contexts.replay.replay_id` while the replay records, requests to the propagation targets always
  carry `probara-replay-id`, and every feedback carries the last minute of the replay.
  `@probara/vis-capture` reads the replay incrementally: `eventsSince` and `sequence` on the
  recorder, `replaySince` and `checkout` on the shared capture, and `sequence` on a snapshot.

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

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`a31892e`](https://github.com/cynch-me/probara-sdk/commit/a31892ede36f405b271a39754c6ed04305c42554) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - User feedback, as in Sentry's SDKs. `captureFeedback({ message, name, email, associatedEventId })`
  sends a `feedback` envelope item, never counted as an error event, and stopped by
  `X-Probara-Rate-Limits` under its own `feedback` category. In the browser, the opt-in
  `feedback: { enabled: true }` option shows a Send feedback button that opens a form for a name,
  an email and a message (`autoInject: false` with `attachFeedbackTo(element)` or `openFeedback()`
  to open it from your page), and `showReportDialog({ eventId })` asks what happened after an error
  and links the answer to it. The widget, in English and Spanish, loads only the first time it is
  shown. With the replay on, feedback carries the replay of the last minute in the same envelope,
  at most once per tab session.

- [#41](https://github.com/cynch-me/probara-sdk/pull/41) [`c0d3d2e`](https://github.com/cynch-me/probara-sdk/commit/c0d3d2e93b6b5e51d6dd63d57434b5a760ae1b35) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Errors during test runs: the Express and Hono middleware read the `probara-test-context` request
  header (`run_ulid=<ULID>;automation_key=<percent-encoded key>`) that the test context of the
  Probara Playwright and Cypress reporters adds, and attach it to the events captured within that
  request as `contexts.probara_test`. A malformed header is ignored.

## 0.1.0

### Minor Changes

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

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`0fe9124`](https://github.com/cynch-me/probara-sdk/commit/0fe91244076039ee6dbcf7a88b90bb0735fd591a) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - New package: `@probara/node`, error monitoring for Node.js 20 and later. `init({ dsn })` sends
  uncaught exceptions (then exits with code 1 as Node does, unless the app listens itself or
  `onUncaughtException: 'keep-alive'`) and unhandled rejections (`onUnhandledRejection: 'warn'` keeps
  running, `'strict'` exits), and `captureException` and `captureMessage` send your own, with the
  source lines around in-app frames, runtime, OS, app and server name, and outgoing `fetch` requests
  as breadcrumbs (5xx sent as events only for `httpErrors.targets`, never 400, 401 or 404). Each
  request through `probaraRequestHandler()` and `probaraErrorHandler()` (Express) or `probaraHono()`
  (Hono) keeps its own scope, with its request scrubbed of credentials, cookies, client IP addresses
  and secret query parameters. `release` and `environment` default to `PROBARA_RELEASE` and
  `PROBARA_ENVIRONMENT` or `NODE_ENV`; `flush(timeout)` and `close(timeout)` wait for the last events.

### Patch Changes

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`4e2d374`](https://github.com/cynch-me/probara-sdk/commit/4e2d37445e5a795a003165a1c549f25f5785435e) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Events list the debug IDs of the files their frames are in (`debug_meta.images`), from the files `probara sourcemaps inject` prepared, so Probara symbolicates them with the uploaded source maps.

- [#39](https://github.com/cynch-me/probara-sdk/pull/39) [`ef198d3`](https://github.com/cynch-me/probara-sdk/commit/ef198d3fe253a464a17b74e9a361316425c9a7b0) Thanks [@GustavoCynch](https://github.com/GustavoCynch)! - Stack frames carry `module`: a dependency's path from its `node_modules` folder
  (`express/lib/router/index`) or your file's path from `appRoot` (`src/routes/orders`, the working
  directory unless given), without the extension and with `/` separators, so grouping can use the
  module with the function name.
