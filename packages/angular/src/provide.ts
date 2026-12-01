/**
 * `provideProbara(options)`: starts `@probara/browser` when the app starts, outside Angular's zone so
 * its listeners, timers and replay never run change detection, sends what Angular's ErrorHandler
 * gets, tags events with their route, and hands `probaraHttpInterceptor` its rules.
 */
import {
  DestroyRef,
  ErrorHandler,
  NgZone,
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
      inject(NgZone).runOutsideAngular(() => {
        init(options);
      });
      if (inject(ROUTES, { optional: true }) === null) return;
      watchRouter(inject(Router), inject(DestroyRef));
    }),
  ]);
}
