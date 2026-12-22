# @probara/angular

Error monitoring for Angular with [Probara](https://probara.net), on top of
[`@probara/browser`](../browser/README.md): the errors Angular's `ErrorHandler` gets are sent as
unhandled errors, each event carries the route it happened on, failed navigations become
breadcrumbs, and HttpClient failures of the URLs you choose are sent as events. It re-exports the
whole `@probara/browser` API (`captureException`, `setUser`, `withScope`…).

Requires Angular 19 or later. Events report the SDK `probara.javascript.angular` with this
package's version, and list `@probara/browser` among its packages.

## Install

```sh
npm install @probara/angular
```

## Start

Add `provideProbara` to your application's providers, with the DSN of your Probara project:

```ts
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { probaraHttpInterceptor, provideProbara } from '@probara/angular';

bootstrapApplication(AppComponent, {
  providers: [
    provideProbara({
      dsn: 'https://<public key>@<probara api host>/1',
      release: 'shop@2.4.0',
      environment: 'production',
      httpErrors: { targets: ['https://api.shop.example/payments'] },
    }),
    provideRouter(routes),
    provideHttpClient(withInterceptors([probaraHttpInterceptor])),
  ],
});
```

`provideProbara` starts `@probara/browser` when the app starts (it takes every
[`@probara/browser` option](../browser/README.md#options)), and replaces Angular's `ErrorHandler`
with `ProbaraErrorHandler`. Call either `provideProbara` or `init`, not both. With zone.js, it starts
`@probara/browser` outside Angular's zone, so its listeners, timers and replay never run change
detection; your `beforeSend` runs outside the zone too.

## What is sent

- **Errors.** Everything Angular's `ErrorHandler` gets, as unhandled errors (`mechanism: angular`).
  The error is still logged to the console as Angular does (`ERROR …`); pass `logErrors: false` to
  stop that. For an `HttpErrorResponse`, the error behind it is sent, or
  `Http failure response for <url>: <status> <body>`; a 400, 401 or 404 response is never sent.
- **Routes.** Each event is tagged `route` with the path of the route it happened on, such as
  `/projects/:projectId/errors/:issueId`.
- **Navigations.** Each router navigation is a `navigation` breadcrumb with the URL and the route
  paths it went `from` and `to`; failed navigations are `angular.router` breadcrumbs.
  `@probara/browser` also records the clicks, the console and every HttpClient request.
- **HttpClient failures.** With `probaraHttpInterceptor`, a failed response whose URL starts with
  one of `httpErrors.targets` (or matches a regular expression) and whose status is in
  `httpErrors.statuses` (500–599 unless given) is sent as an event, once: `ProbaraErrorHandler`
  leaves it out if it reaches it too. 400, 401 and 404 are never sent. A response whose server
  already sent the error with `@probara/node` (it names it in `probara-replay-event`) is never
  sent again. The event is titled `<METHOD> <path> → <status>` (`POST /pm_upload_bulk → 500`)
  and grouped by method, path and status ([how](../browser/README.md#breadcrumbs)). With
  `httpErrors.captureResponseBody: true`, it carries an excerpt of the error body as
  `contexts.response.data`: a text body as it is, a JSON body serialized, never a `Blob` or an
  `ArrayBuffer`; redacted, at most 4096 characters.
- **Trace.** The interceptor adds `sentry-trace` and `baggage` to requests to your own origin, or to
  `tracePropagationTargets` when given, and a failed response's event carries that request's span, so
  Probara links it to the server error `@probara/node` sent. A target on another origin must
  allow the headers (`Access-Control-Allow-Headers: sentry-trace, baggage`)
  ([how it works](../browser/README.md#trace)).
- **Tracing, logs and metrics.** [Pages, components and methods](#tracing) can be traced by
  themselves. `startSpan`, `logger` and `metrics` work as in `@probara/browser`
  ([tracing](../browser/README.md#tracing), [logs](../browser/README.md#logs),
  [metrics](../browser/README.md#metrics)).
- **Replays.** With `replay: { enabled: true }`, once Probara asks for the replay of an error, the
  tab keeps uploading its replay, and every later error of the tab links to it. Requests to
  `httpErrors.targets` (or `replay.propagationTargets`) carry `probara-replay-id`, so the server
  errors they cause show that replay too ([how it works](../browser/README.md#replay)).

## Tracing

`browserTracingIntegration` records the page load, its navigations and its requests, as in
[`@probara/browser`](../browser/README.md#what-a-page-does-by-itself). Under `provideProbara`, in an app
with a router, they are named after their route, such as `/projects/:projectId`, and hold a span for
the work of the router: its guards, resolvers and lazy routes.

```ts
provideProbara({
  dsn,
  tracesSampleRate: 0.2,
  integrations: [browserTracingIntegration()],
});
```

Inside those spans, or one of yours, a part of the app is one too:

```ts
@TraceClass({ name: 'CartComponent' }) // the mount of the component
@Component({
  selector: 'app-cart',
  imports: [TraceDirective, PriceList],
  template: `<app-price-list trace="price-list" />`, // the mount of an element of the template
})
export class CartComponent {
  @TraceMethod({ name: 'CartComponent.save' }) // each call, as a point in time
  save(): void {}
}
```

Give the decorators a `name`: a production build shortens those of classes. An app of NgModules imports
`TraceModule` for the directive. None of them makes Angular check the app again.

## Profiling

`browserProfilingIntegration` and `uiProfiler` work as in
[`@probara/browser`](../browser/README.md#profiling), with the same options in `provideProbara`.

## Server rendering

On a server that renders the app, `provideProbara` starts nothing and the traced components render as
they are. Use [`@probara/node`](../node/README.md) for the errors and spans of the server.

## Use your own ErrorHandler

`ProbaraErrorHandler` needs no injection: extend it, or create it yourself.

```ts
{ provide: ErrorHandler, useFactory: () => new ProbaraErrorHandler({ logErrors: false }) }
```

## License

Apache-2.0
