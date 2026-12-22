/**
 * The tracing of an Angular app: its router starts and names the spans of the page, which
 * `browserTracingIntegration` of `@probara/browser` does from the history of the page alone.
 */
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  ResolveEnd,
  type Event,
} from '@angular/router';
import {
  browserTracingIntegration as pageTracingIntegration,
  getActiveSpan,
  getRootSpan,
  setBrowserTracingRoute,
  spanToJSON,
  startBrowserTracingNavigationSpan,
  startInactiveSpan,
  type BrowserTracingOptions,
  type Integration,
  type Span,
} from '@probara/browser';
import { routePath } from './router.js';
import { runOutsideAngular } from './zone.js';

/** Whether `provideProbara` starts the SDK in an app with a router, and whether it is traced. */
let starting = false;
let traced = false;

/** Runs `init`, with the navigations left to the router the app has; tells whether to trace it. */
export function startWithRouter(init: () => void): boolean {
  starting = true;
  traced = false;
  try {
    init();
  } finally {
    starting = false;
  }
  return traced;
}

/**
 * Traces the page by itself, as in `@probara/browser`; with `provideProbara` and a router, the page
 * load and the navigations are named after their route.
 */
export function browserTracingIntegration(options: BrowserTracingOptions = {}): Integration {
  return {
    name: 'BrowserTracing',
    setup(client) {
      const routed = starting && options.instrumentNavigation !== false;
      pageTracingIntegration(
        routed ? { ...options, instrumentNavigation: false } : options,
      ).setup?.(client);
      traced ||= routed;
    },
  };
}

/** What follows the events of the router; `hrefOf` gives the page's URL for one of the router. */
export function traceRouter(hrefOf: (url: string) => string): (event: Event) => void {
  let routing: Span | undefined;
  let first = true;

  function pageLoads(): boolean {
    const active = getActiveSpan();
    return active !== undefined && spanToJSON(getRootSpan(active)).op === 'pageload';
  }

  function started(event: NavigationStart): void {
    routing?.end();
    // The first navigation is the load of the page, unless that ended long before the app started.
    if (!first || !pageLoads()) {
      startBrowserTracingNavigationSpan(
        {
          name: 'Navigation',
          attributes: {
            'sentry.origin': 'auto.navigation.angular',
            'sentry.segment.name.source': 'url',
          },
        },
        { url: hrefOf(event.url) },
      );
    }
    first = false;
    routing = startInactiveSpan({
      name: 'Router',
      op: 'router',
      attributes: {
        'sentry.origin': 'auto.ui.angular',
        'url.full': event.url.split(/[?#]/, 1)[0],
        navigationTrigger: event.navigationTrigger,
      },
    });
  }

  return (event) => {
    runOutsideAngular(() => {
      if (event instanceof NavigationStart) {
        started(event);
      } else if (event instanceof ResolveEnd) {
        setBrowserTracingRoute(routePath(event.state.root), {
          url: hrefOf(event.urlAfterRedirects),
          router: 'angular',
        });
      } else if (
        event instanceof NavigationEnd ||
        event instanceof NavigationCancel ||
        event instanceof NavigationError
      ) {
        routing?.end();
        routing = undefined;
      }
    });
  };
}
