/**
 * `provideProbara(options)`: starts `@probara/browser` when the app starts, outside Angular's zone so
 * its listeners, timers and replay never run change detection, sends what Angular's ErrorHandler
 * gets, tags events with their route, and hands `probaraHttpInterceptor` its rules.
 */
import { Location, isPlatformBrowser } from '@angular/common';
import {
  DestroyRef,
  ErrorHandler,
  NgZone,
  PLATFORM_ID,
  inject,
  makeEnvironmentProviders,
  provideAppInitializer,
  type EnvironmentProviders,
} from '@angular/core';
import { ROUTES, Router } from '@angular/router';
import { init, type BrowserOptions } from '@probara/browser';
import { ProbaraErrorHandler } from './error-handler.js';
import { PROBARA_HTTP_ERRORS, type AngularHttpErrors } from './http.js';
import { watchRouter } from './router.js';
import { startWithRouter, traceRouter } from './tracing.js';
import { VERSION } from './version.js';

/** The SDK name Angular events carry. */
export const SDK_NAME = 'probara.javascript.angular';

export interface ProbaraAngularOptions extends Omit<BrowserOptions, 'httpErrors' | 'sdk'> {
  /** Logs each error to the console as Angular does: on unless false. */
  logErrors?: boolean;
  /**
   * HttpClient failures sent as events by `probaraHttpInterceptor`: HTTP 5xx are only breadcrumbs
   * unless their URL is one of `targets`; 400, 401 and 404 are never sent.
   */
  httpErrors?: AngularHttpErrors;
}

export function provideProbara(options: ProbaraAngularOptions): EnvironmentProviders {
  const { logErrors, httpErrors, replay, ...browserOptions } = options;
  const propagationTargets = replay?.propagationTargets ?? httpErrors?.targets;
  return makeEnvironmentProviders([
    {
      provide: ErrorHandler,
      useFactory: () => new ProbaraErrorHandler(logErrors === undefined ? {} : { logErrors }),
    },
    { provide: PROBARA_HTTP_ERRORS, useValue: httpErrors ?? null },
    provideAppInitializer(() => {
      // A server that renders the app has no page to watch.
      if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
      const options = {
        ...browserOptions,
        ...(replay === undefined
          ? {}
          : {
              replay: {
                ...replay,
                ...(propagationTargets === undefined ? {} : { propagationTargets }),
              },
            }),
        sdk: {
          name: SDK_NAME,
          version: VERSION,
          packages: [{ name: 'npm:@probara/angular', version: VERSION }],
        },
      };
      const zone = inject(NgZone);
      const start = (): void => {
        zone.runOutsideAngular(() => {
          init(options);
        });
      };
      if (inject(ROUTES, { optional: true }) === null) {
        start();
        return;
      }
      const traced = startWithRouter(start);
      const location = inject(Location);
      watchRouter(
        inject(Router),
        inject(DestroyRef),
        traced ? traceRouter((url) => location.prepareExternalUrl(url)) : undefined,
      );
    }),
  ]);
}
