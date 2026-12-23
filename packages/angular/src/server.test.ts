/**
 * An application rendered on a server by Angular itself, where there is no page: `provideProbara`
 * starts nothing, and what traces components leaves them as they are.
 */
import '@angular/compiler';
import { Component, provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication, type BootstrapContext } from '@angular/platform-browser';
import { provideServerRendering, renderApplication } from '@angular/platform-server';
import { RouterOutlet, provideRouter } from '@angular/router';
import { expect, it, vi } from 'vitest';
import {
  TraceClass,
  TraceModule,
  browserTracingIntegration,
  consoleLoggingIntegration,
  provideProbara,
  replayIntegration,
  startSpan,
} from './index.js';

it('renders the app with the SDK, its tracing and its components, and starts nothing', async () => {
  const fetched = vi.spyOn(globalThis, 'fetch');
  const { log } = console;
  class Cart {
    readonly price = 3;
  }
  TraceClass({ name: 'cart' })(Cart);
  const Page = Component({
    selector: 'probara-cart',
    imports: [TraceModule],
    template: '<p trace="price">{{ price }}</p>',
  })(Cart);
  const Shell = Component({
    selector: 'probara-shell',
    imports: [RouterOutlet],
    template: '<router-outlet />',
  })(
    class {
      readonly name = 'shell';
    },
  );
  const html = await renderApplication(
    (context: BootstrapContext) =>
      bootstrapApplication(
        Shell,
        {
          providers: [
            provideZonelessChangeDetection(),
            provideServerRendering(),
            provideProbara({
              dsn: 'https://pek_angular@ingest.probara.test/',
              tracesSampleRate: 1,
              integrations: [
                browserTracingIntegration(),
                consoleLoggingIntegration(),
                replayIntegration(),
              ],
              replaysSessionSampleRate: 1,
            }),
            provideRouter([{ path: 'cart/:id', component: Page }]),
          ],
        },
        context,
      ),
    { document: '<probara-shell></probara-shell>', url: '/cart/3' },
  );
  expect(html).toMatch(/<p[^>]*>3<\/p>/);
  expect(startSpan({ name: 'after' }, (span) => span.isRecording())).toBe(false);
  expect(console.log).toBe(log);
  expect(fetched).not.toHaveBeenCalled();
});
