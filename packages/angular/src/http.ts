/**
 * The HttpClient interceptor: requests to the page's origin, or to `tracePropagationTargets`, get the
 * `sentry-trace` and `baggage` headers, and failed responses of the URLs `httpErrors` names are sent as events
 * titled `<METHOD> <path> → <status>`, linked to that trace, and the ErrorHandler then leaves them
 * out. A response naming the event its server already sent (`probara-replay-event`) is never sent
 * again. Every request is already a breadcrumb: the browser SDK records the fetch or XHR request
 * underneath, so the interceptor adds none.
 */
import {
  HttpErrorResponse,
  type HttpEvent,
  type HttpHandlerFn,
  type HttpRequest,
} from '@angular/common/http';
import { InjectionToken, inject } from '@angular/core';
import {
  REPLAY_EVENT_HEADER,
  TRACE_HEADER,
  captureHttpError,
  parseReplayLinkId,
  traceHeadersFor,
} from '@probara/browser';
import { tap, type Observable } from 'rxjs';
import { markReported } from './errors.js';

export interface AngularHttpErrors {
  /** URLs whose failed responses are sent as events: prefixes or regular expressions. */
  targets: readonly (string | RegExp)[];
  /** Statuses or ranges sent: 500–599 unless given. 400, 401 and 404 never are. */
  statuses?: readonly (number | readonly [number, number])[];
  /**
   * Adds an excerpt of the response body to the event as `contexts.response.data`: a text body as
   * it is, a JSON body serialized, never a Blob or an ArrayBuffer; redacted, at most 4096
   * characters. Off unless true.
   */
  captureResponseBody?: boolean;
}

export const PROBARA_HTTP_ERRORS = new InjectionToken<AngularHttpErrors | null>(
  'PROBARA_HTTP_ERRORS',
);

function isTarget(url: string, targets: readonly (string | RegExp)[]): boolean {
  return targets.some((target) => {
    if (typeof target === 'string') return url.startsWith(target);
    target.lastIndex = 0;
    return target.test(url);
  });
}

function statusMatches(
  status: number,
  statuses: readonly (number | readonly [number, number])[],
): boolean {
  return statuses.some((rule) =>
    typeof rule === 'number' ? rule === status : status >= rule[0] && status <= rule[1],
  );
}

function absolute(url: string): string {
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }
}

/** The body of a failed response as text: a string as it is, a plain object or array as JSON. */
function bodyText(body: unknown): string | undefined {
  if (typeof body === 'string') return body;
  if (typeof body !== 'object' || body === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(body);
  if (!Array.isArray(body) && prototype !== Object.prototype && prototype !== null) {
    return undefined;
  }
  try {
    return JSON.stringify(body);
  } catch {
    return undefined;
  }
}

/** `request` with the headers of the current trace when its URL is a propagation target. */
function traced(request: HttpRequest<unknown>): HttpRequest<unknown> {
  try {
    const added = Object.entries(
      traceHeadersFor(
        absolute(request.urlWithParams),
        (name) => request.headers.getAll(name)?.join(',') ?? undefined,
      ),
    ) as [string, string][];
    const headers = added.reduce((all, [name, value]) => all.append(name, value), request.headers);
    return added.length === 0 ? request : request.clone({ headers });
  } catch {
    return request;
  }
}

/** `provideHttpClient(withInterceptors([probaraHttpInterceptor]))`. */
export function probaraHttpInterceptor(
  original: HttpRequest<unknown>,
  next: HttpHandlerFn,
): Observable<HttpEvent<unknown>> {
  const rules = inject(PROBARA_HTTP_ERRORS, { optional: true });
  const request = traced(original);
  return next(request).pipe(
    tap({
      error: (error: unknown) => {
        if (!(error instanceof HttpErrorResponse)) return;
        if (parseReplayLinkId(error.headers.get(REPLAY_EVENT_HEADER)) !== undefined) {
          markReported(error);
          return;
        }
        if (rules === null) return;
        const url = error.url ?? request.urlWithParams;
        if (!statusMatches(error.status, rules.statuses ?? [[500, 599]])) return;
        if (!isTarget(url, rules.targets)) return;
        const responseBody = rules.captureResponseBody === true ? bodyText(error.error) : undefined;
        const trace = request.headers.get(TRACE_HEADER);
        const id = captureHttpError(
          {
            url,
            method: request.method,
            status: error.status,
            ...(responseBody === undefined ? {} : { responseBody }),
            ...(trace === null ? {} : { trace }),
          },
          'angular.http',
        );
        if (id !== '') markReported(error);
      },
    }),
  );
}
