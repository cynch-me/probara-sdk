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
  inject,
  provideZoneChangeDetection,
  type AfterViewChecked,
  type ApplicationRef,
} from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { afterEach, expect, it } from 'vitest';
import { close, flush, provideProbara } from './index.js';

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
        replay: { enabled: true },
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
  expect(bootstrapped).toBeGreaterThan(0);
  expect(checks).toBe(bootstrapped);
});
