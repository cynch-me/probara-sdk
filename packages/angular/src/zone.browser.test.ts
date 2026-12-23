/**
 * `provideProbara` in an app on zone.js change detection, as NgModule apps with zone.js run: the
 * SDK and its replay work outside Angular's zone, so neither the page's DOM changes nor its events
 * make Angular check the app again. A template that touches the DOM on every check would otherwise
 * never let the page rest.
 */
import 'zone.js';
import '@angular/compiler';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  NgZone,
  inject,
  provideZoneChangeDetection,
  type AfterViewChecked,
  type ApplicationRef,
} from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { provideLocationMocks } from '@angular/common/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, expect, it, vi } from 'vitest';
import {
  TraceMethod,
  browserTracingIntegration,
  close,
  flush,
  getReplay,
  provideProbara,
  replayIntegration,
} from './index.js';

const DSN = 'https://pek_angular@ingest.probara.test/';
/** Bounds the checks a page that never rests would run, so the test ends either way. */
const MOST_CHECKS = 100;

let checks = 0;

const AssetPage = Component({
  selector: 'probara-asset-page',
  template: '<p>asset</p>',
  changeDetection: ChangeDetectionStrategy.Eager,
})(
  class implements AfterViewChecked {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    ngAfterViewChecked(): void {
      checks += 1;
      if (checks < MOST_CHECKS) this.host.nativeElement.setAttribute('data-checks', String(checks));
    }
  },
);

let app: ApplicationRef | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  app?.destroy();
  app = undefined;
  host?.remove();
  host = undefined;
  checks = 0;
  await close();
});

it('never makes Angular check the app again with the tracing of the page, its router and its components', async () => {
  host = document.createElement('probara-asset-page');
  document.body.append(host);
  app = await createApplication({
    providers: [
      provideZoneChangeDetection(),
      provideProbara({
        dsn: DSN,
        tracesSampleRate: 1,
        integrations: [browserTracingIntegration({ idleTimeout: 30 })],
      }),
      provideRouter([
        { path: '', pathMatch: 'full', children: [] },
        { path: 'next', children: [] },
      ]),
      provideLocationMocks(),
    ],
  });
  app.bootstrap(AssetPage, host);
  const method = TraceMethod()({}, 'save', { value: () => undefined });
  const zone = app.injector.get(NgZone);
  const router = app.injector.get(Router);
  await vi.waitFor(() => {
    expect(router.navigated).toBe(true);
  });
  await zone.run(() => router.navigateByUrl('/next'));
  zone.run(() => {
    (method.value as () => void)();
  });
  const rested = checks;
  await wait(200);
  expect(checks).toBe(rested);
  expect(zone.hasPendingMacrotasks).toBe(false);
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('never makes Angular check the app again, with the replay on, when the page changes or gets events', async () => {
  host = document.createElement('probara-asset-page');
  document.body.append(host);
  app = await createApplication({
    providers: [
      provideZoneChangeDetection(),
      provideProbara({
        dsn: DSN,
        beforeSend: () => null,
        httpErrors: { targets: ['https://api.probara.test/'] },
        replaysSessionSampleRate: 1,
        integrations: [replayIntegration({ flushMinDelay: 20, minReplayDuration: 0 })],
      }),
    ],
  });
  app.bootstrap(AssetPage, host);
  const bootstrapped = checks;
  await flush();
  await wait(50);
  document.body.append(Object.assign(document.createElement('p'), { textContent: 'loaded' }));
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  window.dispatchEvent(new Event('scroll'));
  await wait(100);
  expect(getReplay()?.getRecordingMode()).toBe('session');
  expect(bootstrapped).toBeGreaterThan(0);
  expect(checks).toBe(bootstrapped);
});
