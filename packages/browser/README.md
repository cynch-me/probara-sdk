# @probara/browser

Error monitoring for the browser with [Probara](https://probara.net): uncaught errors, unhandled
promise rejections and the errors your app captures are sent with their stack trace, the
breadcrumbs of what led to them, the browser and page they happened on and, when enabled, a replay
of the last minute. On a page that also runs [Probara Vis](../vis/README.md), both share one
capture engine (`@probara/vis-capture`): the console, the network and the DOM are recorded once.

## Install

```sh
npm install @probara/browser
```

## Script tag

Without a bundler, load `dist/probara.browser.min.js`, which sets the global `Probara` with the same
API. The loader below starts loading it without blocking the page: until it arrives, `Probara`
queues your calls and the page's uncaught errors and unhandled rejections, and the script sends
them once it loads. Put it first in `<head>`, with your DSN:

<!-- loader -->

```html
<script>
  (function (w, d, src) {
    if (w.Probara) return;
    var q = [];
    var p = { _q: q };
    'init captureException captureMessage captureEvent addBreadcrumb addAttachment setUser setTag setTags setContext setExtra'
      .split(' ')
      .forEach(function (m) {
        p[m] = function () {
          q.push([m, [].slice.call(arguments)]);
        };
      });
    w.addEventListener('error', function (e) {
      if (w.Probara === p) q.push(['error', [e.error || e.message]]);
    });
    w.addEventListener('unhandledrejection', function (e) {
      if (w.Probara === p) q.push(['unhandledrejection', [e.reason]]);
    });
    w.Probara = p;
    var s = d.createElement('script');
    s.src = src;
    s.async = true;
    s.crossOrigin = 'anonymous';
    d.head.appendChild(s);
  })(
    window,
    document,
    'https://cdn.jsdelivr.net/npm/@probara/browser@0/dist/probara.browser.min.js',
  );
  Probara.init({ dsn: 'https://<public key>@<probara api host>/1' });
</script>
```

That build holds the error monitoring only. For [tracing](#tracing), [logs](#logs) and
[metrics](#metrics), load `dist/probara.browser.telemetry.min.js` instead; the loader does not queue
their calls, so make them once the script has loaded. To [trace the page](#what-a-page-does-by-itself)
from the loader, give `integrations` as a function, which runs once it has:

```js
Probara.init({
  dsn: 'https://<public key>@<probara api host>/1',
  tracesSampleRate: 0.2,
  integrations: function (defaults) {
    return defaults.concat(Probara.browserTracingIntegration());
  },
});
```

Pin the version you tested in the URL. With a [replay](#replay), the script-tag build loads the
replay recorder, from `https://cdn.jsdelivr.net`, only once the replay is on: allow it in your
Content Security Policy's `script-src`. The [feedback widget](#user-feedback) loads the same way,
from `https://cdn.jsdelivr.net`, the first time it is shown.

## Start

Call `init` once, as early as possible, with the DSN of your Probara project:

```ts
import * as Probara from '@probara/browser';

Probara.init({
  dsn: 'https://<public key>@<probara api host>/1',
  release: 'shop@2.4.0',
  environment: 'production',
});
```

From then on, the window's uncaught errors and unhandled rejections are sent as unhandled events.
A DSN that cannot be read leaves the SDK off; nothing it does throws into your page.

## Capture

```ts
try {
  await checkout();
} catch (error) {
  Probara.captureException(error);
}
Probara.captureMessage('Payment provider answered slowly', 'warning');
```

Add what helps you find the cause, to every event that follows:

```ts
Probara.setUser({ id: 'u_8f2a', username: 'store-42' });
Probara.setTag('tenant', 'ucsf');
Probara.setContext('cart', { items: 3 });
Probara.setExtra('attempt', 2);
Probara.addBreadcrumb({ category: 'auth', message: 'Signed in' });
Probara.withScope((scope) => {
  scope.setTag('step', 'payment');
  Probara.captureException(error);
});
```

`setUser` keeps only `id`, `username` and `segment`: an email or IP address given is dropped.

Every event carries the `browser` and `os` read from the user agent, `device` (`family`,
`processor_count`, `memory_size`, `screen_resolution`, `screen_density`, `orientation`),
`culture` (`locale`, `timezone`, `calendar`) and `app.app_start_time`, when the page started.

An error's `cause`, and the `errors` of an `AggregateError`, are sent before it, 5 at most, each
with `mechanism.source` (`cause` or `errors[<index>]`), `exception_id` and the `parent_id` of the
error that holds it; an `AggregateError` is marked `is_exception_group`.

Send files with an error, such as a screenshot or the state of a form:

```ts
Probara.addAttachment({
  filename: 'cart.json',
  data: JSON.stringify(cart),
  contentType: 'application/json',
});
Probara.captureException(error, {
  attachments: [{ filename: 'screen.png', data: pngBytes, contentType: 'image/png' }],
});
```

`addAttachment` sends the file with every later event of the current scope (`scope.addAttachment`
inside `withScope`, `scope.clearAttachments()` to stop); the `attachments` of `captureException`
go with that event only. `data` is a string or a `Uint8Array`. A file over 2 MB, and the files past
5 MB for one event, are left out. Probara keeps them only when the project's **Store attachments**
setting is on, and does not scrub them: never attach secrets.

## Breadcrumbs

Each event carries the last 100 breadcrumbs (`maxBreadcrumbs`):

- **Console.** Every console call. `console.error` and `console.warn` never create events.
- **Requests.** Every `fetch` and XHR request with its method, URL and status. An HTTP 5xx is a
  breadcrumb, not an event, unless its URL is one of `httpErrors.targets`:

  ```ts
  Probara.init({ dsn, httpErrors: { targets: [/\/api\/payments\//], statuses: [[500, 599]] } });
  ```

  400, 401 and 404 are never sent as events. The event is titled `<METHOD> <path> → <status>`,
  such as `POST /pm_upload_bulk → 500`, and grouped by method, path and status, so each endpoint
  gets its own issue: the path has no origin, query or fragment, and each segment that is an id
  (digits, a UUID, a ULID, hex of 8 characters or more, or 16 characters or more mixing letters
  and digits) becomes `{id}`. `transaction` holds `<METHOD> <path>`, and `request.url` the URL,
  redacted.

  With `httpErrors.captureResponseBody: true`, the event also carries an excerpt of the response
  body as `contexts.response.data`: only JSON, XML and text bodies (`application/json`, `*+json`,
  `text/*`, `application/xml`, `*+xml`), redacted, at most 4096 characters
  (`contexts.response.data_truncated: true` when cut). The body is read from a copy, so your
  code's own read is unchanged, and it is never kept in the replay. Off unless true: turn it on
  only for APIs whose error bodies hold no personal data.

  A framework's HTTP client can report its own failures with
  `captureHttpError({ url, method, status, responseBody, trace }, 'my-framework.http')`, under the
  same rules: the URL and the body are redacted, and 400, 401 and 404 are never sent.

- **Clicks.** The message is the element's tag and label, such as `button "cloud_upload Upload"`,
  or its CSS selector when it has no label; `data.selector` holds the selector and `data.label`
  the label. The label is the visible text of the clicked control (icon ligatures included), or
  else its `aria-label`, `title`, `alt`, `placeholder` or button value, or that of its first
  descendant with `aria-label`, `img[alt]` or `title`, read up to two parent elements up. It is
  at most 100 characters, redacted, never a field's value, and never read inside a blurred area.
  In an app built with `reactComponentAnnotation` of the
  [bundler plugins](https://github.com/cynch-me/probara-sdk/tree/main/packages/vite-plugin#component-names),
  the name of the React component replaces the tag or the selector, such as `PayForm "Pay"`.
  `data['ui.component_name']` holds it, on clicks, file choices and typing.
- **File choices.** Choosing files in an `<input type="file">` adds a `ui.input` breadcrumb, such
  as `file input #bulk: 2 files`, with `data: { selector, id, name, files, types }`: how many
  files and their MIME types, never their names.
- **Typing.** Each pause in typing in a field adds a `ui.input` breadcrumb whose message and
  `data.selector` are the field's CSS selector, such as `#email`. What was typed is never sent.
- **Navigations**, from and to.

Breadcrumbs are kept in timestamp order: a request is placed when it started, before what happened
while it was waiting.

## Trace

Each page load has a trace id, renewed on each client-side navigation, and every event carries it
as `contexts.trace` (`trace_id`, `span_id`). `fetch` and `XMLHttpRequest` requests to your own
origin carry it in the headers `sentry-trace: <trace_id>-<span_id>` and `baggage`, with the active
span or a new one per request, and with `-1` or `-0` at its end once the trace was sampled or not;
an `httpErrors` event carries the span of its request. When the server sends its own error with
`@probara/node`, Probara links both events. The headers are never sent to Probara, a request whose
code sets `sentry-trace` is left as it is, and the entries your code puts in `baggage` are kept.
`propagateTraceparent: true` adds the W3C `traceparent` header.

`tracePropagationTargets` names the requests that carry the trace instead, those to your own origin
included:

```js
Probara.init({ dsn, tracePropagationTargets: [/^\/api\//, 'https://api.shop.example/'] });
```

Strings match any part of the URL, ignoring case; for your own origin, the path alone is matched
too. A target on another origin must allow the headers
(`Access-Control-Allow-Headers: sentry-trace, baggage`, and `traceparent` when on); deploy the
server first, or the browser's preflight for those requests fails.

## Tracing

Set `tracesSampleRate` (from 0 to 1) or `tracesSampler` to record spans; without either, tracing is
off and `startSpan` only runs its callback.

```ts
Probara.init({ dsn, tracesSampleRate: 0.2 });

const order = await Probara.startSpan(
  { name: 'checkout', op: 'function', attributes: { 'cart.items': 3 } },
  async (span) => {
    const placed = await placeOrder();
    span.setAttribute('order.id', placed.id);
    return placed;
  },
);
```

- `startSpan` ends the span when its callback returns or its promise settles, and marks it as failed
  when it throws. `startSpanManual` leaves ending it to you (`span.end()`), and `startInactiveSpan`
  starts one that is never the active span. `withActiveSpan(span, callback)` makes it the parent of
  what starts in the callback.
- `tracesSampler: ({ name, attributes, parentSampled, inheritOrSampleWith }) => rate` decides on each
  trace instead of `tracesSampleRate`. A trace started by another service keeps its decision.
- `ignoreSpans` lists spans never sent, by name or by `{ name, op, attributes }`; `beforeSendSpan`
  changes a span before it is sent and cannot drop it, though a span it throws on is left out.
- `continueTrace({ sentryTrace, baggage }, callback)` runs the callback in the trace a message or a
  request carries, `getTraceData()` returns the headers to pass it on, `startNewTrace` starts another
  trace and `suppressTracing` records nothing.
- An error captured inside a span is linked to it, and its trace.
- A browser does not follow an `await`: the spans started in the callback of `startSpan` become
  children of the first span of the trace. `parentSpanIsAlwaysRootSpan: false` makes them children of
  the active span instead, which mixes up spans that run at the same time.

An app that never imports `startSpan`, `logger` nor `metrics` does not carry their code.

### What a page does by itself

`browserTracingIntegration` records the page without any other code: its load, its navigations, its
requests, what blocked it and its web vitals.

```ts
Probara.init({
  dsn,
  tracesSampleRate: 0.2,
  integrations: [Probara.browserTracingIntegration()],
});
```

- **The page load** is a span from the moment the browser started to load the page, with its phases
  (DNS, connection, request, response), its resources and its first paints inside. It continues the
  trace the server wrote in `<meta name="sentry-trace">` and `<meta name="baggage">`, or in the
  `Server-Timing` header. It ends once nothing has happened for a second.
- **Each navigation** (`pushState`, `replaceState`, the back button) starts a trace of its own, linked
  to the one before it. One nobody asked for within 1.5 seconds of the last is a redirect inside it.
  A page back from the back-forward cache is a navigation too.
- **Each `fetch` and `XMLHttpRequest`** is a span, with its status and the phases the browser measured,
  and its trace headers name that span. Its body and headers are never read.
- **Long animation frames**, with the script that took the longest, or long tasks in browsers without
  them, while one of those spans is open.
- **The web vitals**: TTFB, FP and FCP on the page load, and LCP, CLS and INP as spans of their own
  with the element that caused them, sent when the visitor leaves the page or hides it. INP names the
  React component too (`ui.component_name`), when the build [annotates them](#breadcrumbs).

Secrets in URLs are redacted, and `dataCollection: { urlQueryParams: false }` leaves out their query.
Crawlers are not traced. An app that does not import `browserTracingIntegration` does not carry it.

| Option                       | What it does                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `idleTimeout`                | How long nothing must happen before a page load or navigation ends, in milliseconds. 1,000 unless given.               |
| `finalTimeout`               | The longest a page load or navigation lasts, in milliseconds. 30,000 unless given.                                     |
| `childSpanTimeout`           | The longest one waits for a span inside it, in milliseconds. 15,000 unless given.                                      |
| `instrumentPageLoad`         | `false` leaves the page load to your router.                                                                           |
| `instrumentNavigation`       | `false` leaves the navigations to your router.                                                                         |
| `instrumentBfcacheRestore`   | `false` records no return from the back-forward cache.                                                                 |
| `detectRedirects`            | `false` makes every change of URL a navigation.                                                                        |
| `markBackgroundSpan`         | `false` keeps the span open while the page is hidden.                                                                  |
| `traceFetch`, `traceXHR`     | `false` records no `fetch` or `XMLHttpRequest` request.                                                                |
| `shouldCreateSpanForRequest` | `(url) => boolean`: which requests get a span. `tracePropagationTargets` still decides on their headers.               |
| `onRequestSpanStart`         | `(span, { url, method })`: changes the span of a request as it starts.                                                 |
| `onRequestSpanEnd`           | `(span, { status, error })`: changes it as it ends.                                                                    |
| `enableHTTPTimings`          | `false` leaves out the phases of each request.                                                                         |
| `enableLongAnimationFrame`   | `false` records long tasks instead.                                                                                    |
| `enableLongTask`             | `false` records no long task.                                                                                          |
| `enableInp`                  | `false` does not measure INP.                                                                                          |
| `webVitals`                  | `{ ignore: ['cls', 'inp', 'lcp'], bfcacheNavigations }`: which are not sent, and whether a return measures them again. |
| `ignoreResourceSpans`        | Kinds of resources left out, such as `['resource.css']`.                                                               |
| `linkPreviousTrace`          | `'in-memory'` unless given; `'session-storage'` keeps the link through a reload, and `'off'` sets none.                |
| `consistentTraceSampling`    | `true` samples each trace of a visit as the one before it.                                                             |
| `beforeStartSpan`            | `(options) => options`: changes a page load or navigation before it starts, such as its name.                          |
| `enableReportPageLoaded`     | `true` ends the page load when you call `reportPageLoaded()`, or at `finalTimeout`.                                    |

A router that knows its routes names them, with `instrumentPageLoad: false` and
`instrumentNavigation: false`:

```ts
Probara.startBrowserTracingPageLoadSpan({
  name: '/orders/:id',
  attributes: { 'sentry.segment.name.source': 'route' },
});

router.beforeEach((to) => {
  Probara.startBrowserTracingNavigationSpan({ name: to.route }, { url: to.url });
});
```

One that learns the route only later names the open span then, and the events that follow, with
`setBrowserTracingRoute('/orders/:id', { url })`. It does not replace a name you gave.

Three more integrations go with it:

- `userTimingIntegration({ ignore })` records `performance.mark` and `performance.measure`.
- `elementTimingIntegration()` sends when each element with an `elementtiming` attribute was loaded
  and painted, as the [metrics](#metrics) `ui.element.load_time` and `ui.element.render_time`.
- `interactionsIntegration()` records what each click starts, outside a page load or navigation.

## Logs

```ts
const { logger } = Probara;
logger.info(logger.fmt`Order ${order.id} paid`, { 'payment.method': 'card' });
logger.error('Payment refused', { 'payment.attempt': 2 });
```

`trace`, `debug`, `info`, `warn`, `error` and `fatal` send a structured log with its attributes, the
active trace, the release, the environment and the user of the scope. With `logger.fmt`, the template
and its values are sent too, so that the same message groups whatever its values.
`beforeSendLog` changes a log, or drops it by returning `null`.

### From the console and logging libraries

`consoleLoggingIntegration({ levels })` sends the calls of the console as logs, with their values as
attributes. They are still printed, and still breadcrumbs. `levels` takes `log`, `trace`, `debug`,
`info`, `warn`, `error` and `assert` (a failed one only); all of them unless given. What the SDK
prints itself is never sent.

```ts
Probara.init({
  dsn,
  integrations: [Probara.consoleLoggingIntegration({ levels: ['warn', 'error'] })],
});
```

A [Consola](https://github.com/unjs/consola) 3 instance sends its logs through a reporter, beside
those it has:

```ts
consola.addReporter(Probara.createConsolaReporter({ levels: ['warn', 'error', 'fatal'] }));
```

## Metrics

```ts
Probara.metrics.count('orders', 1, { attributes: { plan: 'pro' } });
Probara.metrics.gauge('queue.depth', 42);
Probara.metrics.distribution('checkout.duration', 187, { unit: 'millisecond' });
```

`beforeSendMetric` changes a metric, or drops it by returning `null`.

`setAttribute` and `setAttributes` add attributes to the spans, logs and metrics that follow in the
current scope, and `getGlobalScope().setAttribute(…)` to all of them. Spans, logs and metrics are sent in
batches, at most 5 seconds after they are recorded and on `flush()` and `close()`. They do not count
against `maxEventsPerMinute`, and a rate limit on one of them never stops the errors.

## Profiling

`browserProfilingIntegration` samples what the page runs every 10 ms and sends it every minute and when
the page is hidden. It works in Chromium browsers, on pages served with this header, and does nothing
elsewhere:

```http
Document-Policy: js-profiling
```

```ts
Probara.init({
  dsn,
  tracesSampleRate: 0.2,
  profileSessionSampleRate: 0.1, // 1 page load of 10
  profileLifecycle: 'trace',
  integrations: [Probara.browserTracingIntegration(), Probara.browserProfilingIntegration()],
});
```

- `profileSessionSampleRate` is drawn once, as the SDK starts: the page load is profiled, or never is.
- With `profileLifecycle: 'trace'` the profiler runs while the first span of a sampled trace is open, 5
  minutes at most, and for up to 5 more seconds, which are not sent, so that the next one finds it
  running. It needs [tracing](#tracing).
- With `'manual'`, the default, it runs from `Probara.uiProfiler.startProfiler()` to
  `Probara.uiProfiler.stopProfiler()`, whatever the traces.
- The spans and errors of that time link to the profile.
- The browser names only the functions of scripts it may read: a script of another origin needs CORS
  (`crossorigin="anonymous"`). Minified code needs its [source maps](#source-maps), as errors do.

An app that never imports `browserProfilingIntegration` does not carry its code.

## Options

| Option                       | What it does                                                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dsn`                        | `https://<key>@<host>/1`: where events go. Required.                                                                                                                      |
| `release`                    | The release of your app, matched with uploaded source maps. The one the bundler plugins inject unless given.                                                              |
| `dist`                       | The build of the release, such as `web`.                                                                                                                                  |
| `enabled`                    | `false` leaves the SDK off.                                                                                                                                               |
| `debug`                      | Logs what the SDK does with events to the console, prefixed `[probara]`.                                                                                                  |
| `tunnel`                     | A URL of your app that forwards envelopes to Probara; the envelope header carries the DSN.                                                                                |
| `transport`                  | `({ url, headers }) => ({ send(body) })`: sends envelopes your way. Retries and limits still apply.                                                                       |
| `sendDefaultPii`             | Sends the `email` and `ip_address` given to `setUser`. Off unless true.                                                                                                   |
| `normalizeDepth`             | How deep extra, contexts, user and breadcrumb data are kept. 3 unless given.                                                                                              |
| `maxValueLength`             | Truncates messages, exception values, breadcrumb messages and request URLs to this length.                                                                                |
| `attachStacktrace`           | Adds the stack of the call to messages and to captured values that are not errors.                                                                                        |
| `sendClientReports`          | Sends the counts of the events the SDK dropped, and why. On unless false.                                                                                                 |
| `autoSessionTracking`        | Sends a release health session per page load and history navigation. On unless false.                                                                                     |
| `browserApiErrors`           | Captures errors thrown in timer, animation frame and event listener callbacks (`mechanism: instrument`); the SDK's own wrapper never appears as a frame. On unless false. |
| `captureConsole`             | `{ levels }`: sends console calls of these levels (all unless given) as message events. Off unless given.                                                                 |
| `reportingObserver`          | `{ types }`: sends the browser's `crash`, `deprecation` and `intervention` reports as messages. Off unless given.                                                         |
| `environment`                | `production`, `staging`…                                                                                                                                                  |
| `sampleRate`                 | The share of error events sent, from 0 to 1. All of them unless given.                                                                                                    |
| `ignoreErrors`               | Messages never sent (strings match anywhere, or regular expressions), on top of the defaults.                                                                             |
| `allowUrls`                  | Only errors thrown from these files are sent.                                                                                                                             |
| `denyUrls`                   | Errors thrown from these files are never sent, on top of browser extensions.                                                                                              |
| `beforeSend`                 | Changes an event before it is sent, or drops it by returning `null`.                                                                                                      |
| `beforeBreadcrumb`           | Changes a breadcrumb before it is kept, or drops it by returning `null`.                                                                                                  |
| `maxBreadcrumbs`             | Breadcrumbs per event. 100 unless given.                                                                                                                                  |
| `initialScope`               | The user, tags, contexts and extra every event starts with.                                                                                                               |
| `replaysSessionSampleRate`   | The share of sessions whose replay is sent from their start, from 0 to 1. 0 unless given ([replay](#replay)).                                                             |
| `replaysOnErrorSampleRate`   | The share of errors that send the replay of the minute before them, from 0 to 1. 0 unless given ([replay](#replay)).                                                      |
| `feedback`                   | `{ enabled: true, autoInject, position, locale, enableScreenshot }`: the feedback widget ([user feedback](#user-feedback)). Off unless given.                             |
| `httpErrors`                 | `{ targets, statuses, captureResponseBody }`: failed requests sent as events ([breadcrumbs](#breadcrumbs)).                                                               |
| `maxEventsPerMinute`         | The most error events sent a minute; the others are dropped and counted in the client report. 10 unless given.                                                            |
| `integrations`               | Integrations added to the defaults, or `(defaults) => list` to choose them ([integrations](#integrations-and-event-processors)).                                          |
| `defaultIntegrations`        | `false` runs none of the built-in integrations.                                                                                                                           |
| `tracesSampleRate`           | The share of traces sent, from 0 to 1. Tracing is off without this nor `tracesSampler` ([tracing](#tracing)).                                                             |
| `tracesSampler`              | Decides on each trace, with a rate or a boolean, instead of `tracesSampleRate`.                                                                                           |
| `tracePropagationTargets`    | The URLs whose requests carry the trace, instead of those of your own origin ([trace](#trace)).                                                                           |
| `propagateTraceparent`       | Adds the W3C `traceparent` header beside `sentry-trace`. Off unless true.                                                                                                 |
| `strictTraceContinuation`    | Starts a new trace for a request that does not name the same organization. Off unless true.                                                                               |
| `orgId`                      | The organization your traces belong to. The one the DSN's host names (`o<id>.`) unless given.                                                                             |
| `parentSpanIsAlwaysRootSpan` | Makes every span a child of the first one of its trace. On unless given.                                                                                                  |
| `ignoreSpans`                | Spans never sent: names, or `{ name, op, attributes }`.                                                                                                                   |
| `beforeSendSpan`             | Changes a span before it is sent. It cannot drop it.                                                                                                                      |
| `beforeSendLog`              | Changes a log before it is sent, or drops it by returning `null` ([logs](#logs)).                                                                                         |
| `beforeSendMetric`           | Changes a metric before it is sent, or drops it by returning `null` ([metrics](#metrics)).                                                                                |
| `dataCollection`             | `{ userInfo }`: sends the `email` and `ip_address` given to `setUser`, as `sendDefaultPii` does. Off unless true.                                                         |
| `profileSessionSampleRate`   | The share of sessions profiled, from 0 to 1, drawn once as the SDK starts ([profiling](#profiling)). 0 unless given.                                                      |
| `profileLifecycle`           | `'manual'` (unless given) profiles between `startProfiler()` and `stopProfiler()`; `'trace'` while a sampled trace is open.                                               |

By default, `ResizeObserver loop`, `AbortError` and `Script error.` are ignored, and so are errors
thrown from browser extensions. An event identical to the one before it is dropped, and at most 10
events a minute are sent (`maxEventsPerMinute`). When Probara answers `429`, the SDK waits as long as `Retry-After` says,
silently, and it stops sending the categories (`error`, `span`, `log_item`, `trace_metric`, `profile_chunk`, `replay`, `session`, `feedback`, `client_report`) an
`X-Probara-Rate-Limits` header names for as long as it says.

An envelope that fails to send for a network error or a 5xx is kept in IndexedDB (at most 30
envelopes and 5 MiB) and retried with exponential backoff and jitter, at most 5 times; it is sent
as soon as the browser is back online, or on the next `init`. A 4xx is never retried. The counts
of dropped events (by reason and category) are sent as a client report when the page is hidden and
on `close()`.

`setExtras`, `setLevel` and `setFingerprint` set the scope of the next events, `lastEventId()`
returns the id of the last event captured, and `getCurrentScope()` and `getIsolationScope()` hand
out the scope `withScope` runs with and the scope of the whole page.

## Integrations and event processors

Each part of the SDK is an integration, listed by name in every event's `sdk.integrations`:
`InboundFilters` (the default
`ignoreErrors` and `denyUrls`), `Dedupe`, `LinkedErrors` (causes and `AggregateError`),
`GlobalHandlers` (uncaught errors and rejections), `BrowserApiErrors`, `Breadcrumbs`, `HttpContext`
(the page URL and user agent) and `BrowserContext` (the browser, OS, device, culture and app
contexts). Leave one out, or add your own, with `integrations`; `defaultIntegrations: false`
runs none of them:

```ts
Probara.init({
  dsn,
  integrations: (defaults) => [
    ...defaults.filter((integration) => integration.name !== 'Breadcrumbs'),
    { name: 'Tenant', processEvent: (event) => ({ ...event, tags: { ...event.tags, tenant } }) },
  ],
});
```

An integration has a `name`, and may have `setup(client)`, called once, and
`processEvent(event, hint, client)`, which returns the event, changed or not, or `null` to drop it.
`addIntegration(integration)` adds one after `init`.

`addEventProcessor((event, hint) => event | null)` runs on every next event, after the
integrations; `scope.addEventProcessor` only on the events of that scope, after those of the
client. An event a processor returns `null` for is dropped and counted in the client report as
`event_processor`. All of them run before the filters, `sampleRate` and `beforeSend`.

With `debug: true`, the SDK logs when it starts, with its integrations, each event it sends and
the status Probara answered, and each event it drops, with the reason. An app that never sets it can
leave most of those messages out of its bundle, with `bundleSizeOptimizations` of the bundler plugins.

## Optional integrations

Add them with `integrations: [...]`:

| Integration                                                   | What it does                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `extraErrorDataIntegration({ depth, captureErrorCause })`     | Adds the own properties of a captured error (`code`, `status`, what `toJSON` returns) and its `cause` to `contexts.<error name>`.                                                                                                                                              |
| `rewriteFramesIntegration({ root, prefix, iteratee })`        | Rewrites frame files: under `root`, to `prefix` (`app:///` unless given) and the path from `root`; without `root`, to `prefix` and the base name.                                                                                                                              |
| `zodErrorsIntegration({ limit })`                             | Titles a Zod error `Failed to validate keys: email, items.0.qty` and lists its first `limit` issues (10) in `extra.zoderror_issues`.                                                                                                                                           |
| `thirdPartyErrorFilterIntegration({ filterKeys, behaviour })` | Drops (`drop-error-if-contains-third-party-frames`, `drop-error-if-exclusively-contains-third-party-frames`) or tags `third_party_code: true` (`apply-tag-if-…`) errors whose frames are not in files built with one of `filterKeys` as the bundler plugin's `applicationKey`. |
| `contextLinesIntegration({ frameContextLines })`              | Adds the lines of the page's HTML around the frames of inline scripts (7 before and after unless given).                                                                                                                                                                       |
| `browserProfilingIntegration()`                               | Samples what the page runs ([profiling](#profiling)). Chromium only.                                                                                                                                                                                                           |

## Feature flags

`addFeatureFlag('new-checkout', true)` records a flag evaluation: the next events of the current
scope list the last 100 flags evaluated, the latest last, in `contexts.flags.values`
(`[{ flag, result }]`). With OpenFeature, `OpenFeature.addHooks(Probara.createOpenFeatureHook())`
records every boolean flag evaluated, its default value when the evaluation failed.

## Release health

With a `release`, each page load and each history navigation (`pushState`, `replaceState`, back
and forward to another URL) starts a session, sent once when it starts, once more for its first
error, and once more when an unhandled error crashes it. The session carries the id of the user
given to `setUser` (`id`, else `username`), so Probara can tell crash-free sessions and
crash-free users of each release apart. Without a release, or with `autoSessionTracking: false`,
no session is sent. Sessions never count against your error events.

## Cron monitoring

Tell Probara when a scheduled job runs, so it opens an issue when the job fails, runs too long or
does not run at all. `withMonitor` wraps the job: it sends an `in_progress` check-in, runs the
callback, and sends `ok`, or `error` when it throws or its promise rejects, with the same
`check_in_id` and the duration in seconds. It returns what the callback returns and rethrows
what it throws.

```ts
import * as Probara from '@probara/browser';

await Probara.withMonitor('nightly-report', () => sendNightlyReport(), {
  schedule: { type: 'crontab', value: '0 3 * * *' },
  timezone: 'Europe/Madrid',
  checkinMargin: 5,
  maxRuntime: 30,
});
```

The third argument creates the monitor on the first check-in and updates it on each one
(`schedule` is `{ type: 'crontab', value }` or `{ type: 'interval', value, unit }` with `unit`
one of `year`, `month`, `week`, `day`, `hour`, `minute`). Without it, the monitor
`nightly-report` must already exist. `checkinMargin` and `maxRuntime` are minutes;
`failureIssueThreshold` and `recoveryThreshold` are how many failed or ok check-ins in a row
open and resolve the issue; `isolateTrace: true` runs the job in a new trace.

`captureCheckIn` sends one check-in and returns its `check_in_id`; pass it back as `checkInId`
to close an `in_progress` check-in, with `duration` in seconds:

```ts
const checkInId = Probara.captureCheckIn({ monitorSlug: 'import', status: 'in_progress' });
// run the job
Probara.captureCheckIn({ monitorSlug: 'import', status: 'ok', checkInId, duration: 12.5 });
```

A heartbeat sends `{ monitorSlug, status: 'ok' }` (or `'error'`) alone. Check-ins carry the
`release` and `environment` of `init`, and are never sampled. While the SDK is off, `withMonitor`
still runs the job and nothing is sent.

## User feedback

`captureFeedback` sends what a visitor tells you, with the page, the user given to `setUser` (`id`
and `username` only) and the tags of the scope; the email is sent only when you pass the one the
visitor typed. It returns the feedback id.

```ts
import { attachFeedbackTo, captureFeedback, showReportDialog } from '@probara/browser';

captureFeedback({ message: 'The coupon field is hidden', name: 'Ada', email: 'ada@example.com' });
captureFeedback({
  message: 'The total is wrong',
  attachments: [{ filename: 'cart.png', data: pngBytes, contentType: 'image/png' }],
});

init({ dsn, feedback: { enabled: true } });
init({ dsn, feedback: { enabled: true, autoInject: false } });
attachFeedbackTo(document.querySelector('#feedback-button'));

const eventId = captureException(error);
showReportDialog({ eventId });
```

With `feedback: { enabled: true }`, a **Send feedback** button sits in a corner of the page
(`position`: `bottom-right` unless `bottom-left`) and opens a form for a name, an email and a
message. With `autoInject: false` there is no button: `attachFeedbackTo(element)` opens the form
from an element of your page, and `openFeedback()` opens it from code. `showReportDialog` asks what
happened after an error (the last event captured unless `eventId` is given) and links the answer to
that error. The widget speaks English or Spanish, from the browser language unless `locale` says,
uses the system font in its own shadow root, and its code loads only the first time it is shown.

The feedback form has an **Add a screenshot** button: the browser asks the visitor to share the
tab, the widget hides itself and sends one frame as `screenshot.png` (a JPEG when the PNG is over
2 MiB). Where the browser cannot capture the page, as on most phones, the button opens a file picker
for an image instead. `enableScreenshot: false` removes the button. `captureFeedback` sends the
files in `attachments` with the feedback, each at most 2 MiB.

With a [replay](#replay) recording, every feedback links to it and sends the minute held.
Feedback never counts against your error events; `X-Probara-Rate-Limits` stops it under the
`feedback` category.

## Errors during test runs

When the page runs under a Probara Playwright or Cypress reporter with its test context
(`@probara/playwright-reporter/test-context`, `@probara/cypress-reporter/test-context`), the
reporter sets `globalThis.__PROBARA_TEST_CONTEXT__ = { runUlid, automationKey }` before the page
loads. Every event built while it is set carries it as `contexts.probara_test` (`run_ulid`,
`automation_key`), and Probara shows the error on that test's result in the run. A value that is
not a run ULID and an automation key of at most 1024 characters is ignored. Nothing to configure.

## Source maps

Run `probara sourcemaps inject` on the build output before you deploy it, and
`probara sourcemaps upload` for the `release` you pass to `init`
([source maps](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#source-maps)): the frames of your errors then show the original source. An injected
file registers its debug ID when it loads, and each event lists the debug IDs of the files its
frames are in, so no URL has to match.

## Replay

`replayIntegration` records what the visitor saw as a session replay: the page as it changes, the
clicks, the console, the requests, the navigations, the web vitals and the memory used. An app that
does not import it does not carry its code, and the recorder loads only once a replay records.

```js
import * as Probara from '@probara/browser';

Probara.init({
  dsn,
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1,
  integrations: [Probara.replayIntegration()],
});
```

`replaysSessionSampleRate` is the share of sessions whose replay is sent from their start. In the
others, `replaysOnErrorSampleRate` is the share of errors that send the replay: the SDK holds the
last minute of the page in memory, sends it with the first error drawn, and goes on recording. Both
are 0 unless given. Feedback sends the minute held too.

The replay is sent every 5 seconds, and when the page is hidden. It goes on after a reload of the
tab. It ends after an hour, or after 15 minutes without anything the visitor does, and another one
starts when they come back.

With the script-tag build there is no integration to import: give `init` one of the two rates, or
add `Probara.replayIntegration(options)` to `integrations` to change its options.

Errors, spans, logs and feedback carry the id of the replay. A session replay also travels in the
`baggage` header of the requests that [carry the trace](#trace). On a page where Probara Vis records
its instant replay, both read the same recording: nothing is recorded twice.

### What is hidden

Every text and every input is replaced with `*`, and images, videos and other media with an empty
box, before anything is sent. Password fields are never recorded, whatever the options say, and
secrets in URLs, console lines and bodies are redacted.

| Option           | Meaning                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `maskAllText`    | `false` shows the texts of the page.                                                                         |
| `maskAllInputs`  | `false` shows what is typed or chosen.                                                                       |
| `blockAllMedia`  | `false` shows images, videos and other media.                                                                |
| `mask`           | CSS selectors of what is always masked. `.sentry-mask` and `[data-sentry-mask]` always are.                  |
| `unmask`         | CSS selectors of what is shown. `.sentry-unmask` and `[data-sentry-unmask]` always are.                      |
| `block`          | CSS selectors of what becomes an empty box, besides `.sentry-block` and `[data-sentry-block]`.               |
| `unblock`        | CSS selectors of media that is shown, besides `.sentry-unblock` and `[data-sentry-unblock]`.                 |
| `ignore`         | CSS selectors of fields whose changes are not recorded, besides `.sentry-ignore` and `[data-sentry-ignore]`. |
| `maskAttributes` | The attributes masked. `title`, `placeholder` and `aria-label` unless given.                                 |
| `maskFn`         | Masks a text its own way.                                                                                    |

### Requests

Each request is recorded with its method, URL, status and duration. Its headers and bodies are
recorded only for the URLs you allow:

```js
Probara.replayIntegration({
  networkDetailAllowUrls: ['https://api.shop.example/'],
  networkDetailDenyUrls: [/\/payments\//],
  networkRequestHeaders: ['x-request-id'],
  networkResponseHeaders: ['x-request-id'],
});
```

`content-length`, `content-type` and `accept` are recorded without naming them. A body is kept up to
64 KiB, and `networkCaptureBodies: false` leaves bodies out.

### Dead and rage clicks

A click on a button or link that changes nothing on the page within 7 seconds (`slowClickTimeout`,
which can only be shorter) is a dead click, and repeated clicks on it are a rage click. List in
`slowClickIgnoreSelectors` what may be clicked without the page changing, such as a download button.

### Start, send and stop by code

`getReplay()` returns the integration of the SDK that runs:

- `start()` starts a replay sent from now on, whatever the rates;
- `startBuffering()` starts holding the last minute;
- `flush()` sends what was recorded. A replay that waited for an error goes on recording, unless
  `continueRecording` is `false`;
- `stop()` ends the replay and sends what was left, unless `flush` is `false` or it waited for an
  error;
- `getReplayId()` and `getRecordingMode()` (`session` or `buffer`) tell what records now.

### Other options

| Option                    | Meaning                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `stickySession`           | `false` starts another replay on each page load.                                                          |
| `minReplayDuration`       | How long a replay lasts before it is sent, in ms. 4999 unless given, at most 50,000.                      |
| `maxReplayDuration`       | How long a replay may last, in ms. An hour unless given, and at most that.                                |
| `flushMinDelay`           | How long the page is recorded before each part is sent, in ms. 5000 unless given.                         |
| `flushMaxDelay`           | The longest that wait may be, in ms. 5500 unless given.                                                   |
| `useCompression`          | `false` sends the replay uncompressed.                                                                    |
| `workerUrl`               | Where your site serves the compression worker ([below](#content-security-policy)).                        |
| `mutationBreadcrumbLimit` | Marks in the replay a change of more nodes than this at once. 750 unless given.                           |
| `mutationLimit`           | Stops the replay at a change of more nodes than this at once, to keep the page fast. 10,000 unless given. |
| `beforeAddRecordingEvent` | Changes what the SDK adds to the recording, such as console lines and requests, or drops it with `null`.  |
| `beforeErrorSampling`     | Returns `false` for an error that must not send the replay.                                               |
| `onError`                 | Called with what fails inside the replay.                                                                 |

### Canvas

`replayCanvasIntegration`, beside `replayIntegration`, records the canvases of the page as images: 1,
2 or 4 a second with `quality` `low`, `medium` (unless given) or `high`, of at most 1280 by 1280
pixels (`maxCanvasSize`). What a canvas draws cannot be masked: `block` those that show something
private. For a WebGL canvas that comes out empty, set `enableManualSnapshot: true` and call
`snapshot(canvas)` of the integration right after drawing.

### Content Security Policy

The replay is compressed in a web worker made from a `blob:` URL. When your policy refuses it, the
replay is sent uncompressed. To compress it there too, serve the file `@probara/browser/replay-worker`
(`dist/replay-worker.js`) from your own site and give its address:

```js
Probara.replayIntegration({ workerUrl: '/assets/replay-worker.js' });
```

The bundle then has no use for the worker it carries: `bundleSizeOptimizations: { excludeReplayWorker:
true }` of the bundler plugins leaves it out.

## Privacy

- Secrets in the page URL, request URLs, messages and breadcrumbs (tokens, passwords, API keys) are
  redacted before anything leaves the page, with the redaction of `@probara/vis-capture`.
- No IP address or email is collected.
- Events are sent with `fetch` (`keepalive`, a `text/plain` body, no cookies), and with
  `sendBeacon` once the page is being hidden.

## License

Apache-2.0
