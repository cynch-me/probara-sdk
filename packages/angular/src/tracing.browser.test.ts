/**
 * The tracing of a real Angular application in a real Chromium page: the router names the load of
 * the page and its navigations, and components and methods are spans inside them.
 */
import '@angular/compiler';
import { Component, type ApplicationRef, type OnInit } from '@angular/core';
import { provideLocationMocks } from '@angular/common/testing';
import { createApplication } from '@angular/platform-browser';
import { Router, RouterOutlet, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TraceClass,
  TraceDirective,
  TraceMethod,
  TraceModule,
  browserTracingIntegration,
  captureMessage,
  close,
  flush,
  provideProbara,
  startSpan,
  type BrowserTracingOptions,
  type ProbaraAngularOptions,
} from './index.js';

type Json = Record<string, unknown>;
type Sent = Json & { name: string; span_id: string; trace_id: string; parent_span_id?: string };

const originalFetch = globalThis.fetch;
const originalUrl = location.href;

let items: { type: unknown; payload: Json }[] = [];
let app: ApplicationRef | undefined;
let hosts: HTMLElement[] = [];

beforeEach(() => {
  items = [];
  globalThis.fetch = (_input: RequestInfo | URL, given: RequestInit = {}) => {
    const lines = new TextDecoder()
      .decode(given.body as Uint8Array)
      .split('\n')
      .slice(1);
    for (let index = 0; index + 1 < lines.length; index += 2) {
      const header = JSON.parse(lines[index] ?? '{}') as Json;
      items.push({ type: header['type'], payload: JSON.parse(lines[index + 1] ?? '{}') as Json });
    }
    return Promise.resolve(Response.json({}));
  };
});

afterEach(async () => {
  app?.destroy();
  app = undefined;
  for (const host of hosts) host.remove();
  hosts = [];
  await close();
  globalThis.fetch = originalFetch;
  history.replaceState(null, '', originalUrl);
  vi.restoreAllMocks();
});

const spans = (): Sent[] =>
  items.flatMap(({ type, payload }) => (type === 'span' ? (payload['items'] as Sent[]) : []));
const attributesOf = (span: Json | undefined): Json =>
  Object.fromEntries(
    Object.entries((span?.['attributes'] ?? {}) as Record<string, Json>).map(([key, value]) => [
      key,
      value['value'],
    ]),
  );
const withOp = (op: string): Sent[] =>
  spans().filter((span) => attributesOf(span)['sentry.op'] === op);
const seconds = (span: Json | undefined): number =>
  (span?.['end_timestamp'] as number) - (span?.['start_timestamp'] as number);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function sent(op: string, count = 1): Promise<Sent[]> {
  for (let turn = 0; turn < 150; turn += 1) {
    await flush();
    if (withOp(op).length >= count) return withOp(op);
    await wait(20);
  }
  throw new Error(
    `no ${op} among ${spans()
      .map((span) => String(attributesOf(span)['sentry.op']))
      .join()}`,
  );
}

/** A component with `template` that does nothing else. */
function component(selector: string, template: string, imports: Component['imports'] = []) {
  return Component({ selector, template, imports })(
    class {
      readonly selector = selector;
    },
  );
}

const Page = component('probara-page', '<p>page</p>');
const Shell = component('probara-shell', '<router-outlet />', [RouterOutlet]);

let resolver: () => unknown = () => null;

function place(selector: string): HTMLElement {
  const host = document.createElement(selector);
  document.body.append(host);
  hosts.push(host);
  return host;
}

/** Starts an application that opens `/` and the router of which has loaded it. */
async function start(
  tracing: BrowserTracingOptions = {},
  options: Partial<ProbaraAngularOptions> = {},
): Promise<Router> {
  app = await createApplication({
    providers: [
      provideProbara({
        dsn: 'https://pek_angular@ingest.probara.test/',
        autoSessionTracking: false,
        tracesSampleRate: 1,
        integrations: [
          browserTracingIntegration({ idleTimeout: 60, detectRedirects: false, ...tracing }),
        ],
        ...options,
      }),
      provideRouter([
        { path: '', pathMatch: 'full', component: Page },
        {
          path: 'orders/:id',
          resolve: { order: () => resolver() },
          children: [{ path: 'lines/:line', component: Page }],
        },
        { path: 'old', redirectTo: 'orders/9/lines/1' },
        { path: 'refused', canActivate: [() => false], component: Page },
      ]),
      provideLocationMocks(),
    ],
  });
  const router = app.injector.get(Router);
  app.bootstrap(Shell, place('probara-shell'));
  await vi.waitFor(() => {
    expect(router.navigated).toBe(true);
  });
  return router;
}

afterEach(() => {
  resolver = () => null;
});

describe('browserTracingIntegration in an app with a router', () => {
  it('names the load of the page after the route the router opens, in the same span', async () => {
    await start();
    const [load] = await sent('pageload');
    expect(load?.name).toBe('/');
    expect(attributesOf(load)).toMatchObject({
      'sentry.origin': 'auto.pageload.angular',
      'sentry.segment.name.source': 'route',
      'url.template': '/',
      'url.path': '/',
      'url.full': `${location.origin}/`,
    });
    const [routing] = await sent('router');
    expect(routing?.parent_span_id).toBe(load?.span_id);
    expect(withOp('navigation')).toEqual([]);
  });

  it('makes each navigation a trace named after its route, with the work of the router inside', async () => {
    const router = await start();
    const [load] = await sent('pageload');
    resolver = () => wait(120);
    await router.navigateByUrl('/orders/7/lines/2?token=s3cr3t-value#top');
    captureMessage('routed');
    const [navigation] = await sent('navigation');
    expect(navigation).toMatchObject({ name: '/orders/:id/lines/:line' });
    expect(navigation?.trace_id).not.toBe(load?.trace_id);
    const attributes = attributesOf(navigation);
    expect(attributes).toMatchObject({
      'sentry.origin': 'auto.navigation.angular',
      'sentry.segment.name.source': 'route',
      'url.template': '/orders/:id/lines/:line',
      'url.path': '/orders/7/lines/2',
    });
    expect(attributes['url.full']).not.toContain('s3cr3t-value');
    const routing = withOp('router').at(-1);
    expect(routing).toMatchObject({ name: 'Router', parent_span_id: navigation?.span_id });
    expect(attributesOf(routing)).toMatchObject({
      'sentry.origin': 'auto.ui.angular',
      'url.full': '/orders/7/lines/2',
      navigationTrigger: 'imperative',
    });
    expect(seconds(routing)).toBeGreaterThan(0.1);
    const event = items.find(({ type }) => type === 'event')?.payload;
    expect(event).toMatchObject({
      transaction: '/orders/:id/lines/:line',
      contexts: { trace: { trace_id: navigation?.trace_id } },
    });
  });

  it('names a redirected navigation after where it ends, and ends the work of one refused', async () => {
    const router = await start();
    await sent('pageload');
    await router.navigateByUrl('/old');
    const [redirected] = await sent('navigation');
    expect(redirected?.name).toBe('/orders/:id/lines/:line');
    expect(attributesOf(redirected)['url.path']).toBe('/orders/9/lines/1');
    await router.navigateByUrl('/refused');
    await sent('navigation', 2);
    expect(withOp('router')).toHaveLength(3);
  });

  it('keeps the name beforeStartSpan gives', async () => {
    await start({
      beforeStartSpan: (options) => ({
        ...options,
        name: 'mine',
        attributes: { ...options.attributes, 'sentry.segment.name.source': 'custom' },
      }),
    });
    const [load] = await sent('pageload');
    expect(load?.name).toBe('mine');
    expect(attributesOf(load)['sentry.segment.name.source']).toBe('custom');
  });

  it('leaves the navigations alone with instrumentNavigation: false, or without it', async () => {
    const router = await start({ instrumentNavigation: false });
    const [load] = await sent('pageload');
    expect(load?.name).toBe('Pageload');
    await router.navigateByUrl('/orders/7/lines/2');
    await wait(100);
    await flush();
    expect([...withOp('navigation'), ...withOp('router')]).toEqual([]);
    app?.destroy();
    await close();
    items = [];
    const other = await start({}, { integrations: [] });
    await other.navigateByUrl('/orders/7/lines/2');
    captureMessage('untraced');
    await flush();
    expect(spans()).toEqual([]);
    const event = items.find(({ type }) => type === 'event')?.payload;
    expect(event?.['transaction']).not.toBe('/orders/:id/lines/:line');
  });

  it('follows the history of the page in an app without a router', async () => {
    app = await createApplication({
      providers: [
        provideProbara({
          dsn: 'https://pek_angular@ingest.probara.test/',
          autoSessionTracking: false,
          tracesSampleRate: 1,
          integrations: [browserTracingIntegration({ idleTimeout: 60, detectRedirects: false })],
        }),
      ],
    });
    history.pushState(null, '', '/plain');
    const [navigation] = await sent('navigation');
    expect(attributesOf(navigation)).toMatchObject({
      'sentry.origin': 'auto.navigation.browser',
      'url.path': '/plain',
    });
  });
});

/** Opens a component with `template` inside a span, or outside any. */
async function render(
  template: string,
  { within = true, imports = [TraceModule] as Component['imports'] } = {},
): Promise<HTMLElement> {
  await start({}, { integrations: [] });
  const Host = component('probara-host', template, imports);
  const host = place('probara-host');
  const open = (): void => {
    app?.bootstrap(Host, host);
  };
  if (within) startSpan({ name: 'open', op: 'test' }, open);
  else open();
  return host;
}

describe('TraceDirective', () => {
  it('makes the mount of an element a span, named as told or after its tag', async () => {
    const host = await render('<p trace="price">3</p><section trace>cart</section>');
    const mounts = await sent('ui.mount', 2);
    const [open] = withOp('test');
    expect(mounts.map(({ name, parent_span_id }) => [name, parent_span_id])).toEqual([
      ['price', open?.span_id],
      ['section', open?.span_id],
    ]);
    expect(attributesOf(mounts[0])).toMatchObject({
      'sentry.origin': 'auto.ui.angular.trace_directive',
      'sentry.description': '<price>',
      'ui.component_name': 'price',
    });
    expect(host.textContent).toBe('3cart');
  });

  it('is standalone too, takes a bound name, and records nothing outside a span', async () => {
    const host = await render(`<p [trace]="'price'">3</p>`, {
      within: false,
      imports: [TraceDirective],
    });
    await flush();
    expect(host.textContent).toBe('3');
    expect(spans()).toEqual([]);
  });
});

describe('TraceClass and TraceMethod', () => {
  it('make the mount of a component and each call of a method spans, and change nothing else', async () => {
    const calls: unknown[] = [];
    class Cart implements OnInit {
      total = 5;
      ngOnInit(): void {
        calls.push(['init', this.total, this.add(2)]);
      }
      add(amount: number): number {
        return this.total + amount;
      }
    }
    const { add } = Object.getOwnPropertyDescriptors(Cart.prototype);
    Object.defineProperty(Cart.prototype, 'add', TraceMethod()(Cart.prototype, 'add', add));
    TraceClass({ name: 'cart' })(Cart);
    const CartComponent = Component({ selector: 'probara-cart', template: 'cart' })(Cart);
    await render('<probara-cart />', { imports: [CartComponent] });
    const [mount] = await sent('ui.mount');
    expect(calls).toEqual([['init', 5, 7]]);
    expect(mount).toMatchObject({ name: 'cart', parent_span_id: withOp('test')[0]?.span_id });
    expect(attributesOf(mount)).toMatchObject({
      'sentry.origin': 'auto.ui.angular.trace_class_decorator',
      'sentry.description': '<cart>',
      'ui.component_name': 'cart',
    });
    const [call] = withOp('function');
    expect(call?.name).toBe('Function execution');
    expect(seconds(call)).toBe(0);
    expect(attributesOf(call)).toMatchObject({
      'sentry.origin': 'auto.ui.angular.trace_method_decorator',
      'sentry.description': '<unnamed>',
      'code.function.name': 'add',
    });
  });

  it('keep the error a method throws, and record nothing outside a span', async () => {
    await start({}, { integrations: [] });
    const target = {
      fail(): void {
        throw new TypeError('no total');
      },
    };
    const given = Object.getOwnPropertyDescriptor(target, 'fail');
    const traced = TraceMethod({ name: 'fail' })(target, 'fail', given ?? {});
    expect(() => {
      (traced.value as () => void).call(target);
    }).toThrow('no total');
    await flush();
    expect(spans()).toEqual([]);
  });
});
