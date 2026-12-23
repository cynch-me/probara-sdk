/** Spans for the parts of an app: a directive for templates, and decorators for classes and methods. */
import * as i0 from '@angular/core';
import type { AfterViewInit, OnInit } from '@angular/core';
import { getActiveSpan, spanToJSON, startInactiveSpan, type Span } from '@probara/browser';
import { runOutsideAngular } from './zone.js';

function startMount(name: string, component: string, origin: string): Span | undefined {
  try {
    return runOutsideAngular(() =>
      startInactiveSpan({
        name,
        op: 'ui.mount',
        onlyIfParent: true,
        attributes: {
          'sentry.origin': `auto.ui.angular.${origin}`,
          'sentry.description': `<${component}>`,
          'ui.component_name': component,
        },
      }),
    );
  } catch {
    return undefined;
  }
}

function end(span: Span | undefined, at?: number): void {
  try {
    runOutsideAngular(() => {
      span?.end(at);
    });
  } catch {
    // Tracing never breaks the app.
  }
}

/**
 * Records the mount of an element or component as a span, while another is open:
 * `<app-cart trace="cart" />`, or `trace` alone for the name of its tag. Import it or `TraceModule`.
 */
export class TraceDirective implements OnInit, AfterViewInit {
  // Declared as the Angular compiler does for a library, since this package is built without it.
  static ɵfac: i0.ɵɵFactoryDeclaration<TraceDirective, never> =
    /* @__PURE__ */ i0.ɵɵngDeclareFactory({
      minVersion: '12.0.0',
      version: '19.0.0',
      ngImport: i0,
      type: TraceDirective,
      deps: [],
      target: i0.ɵɵFactoryTarget.Directive,
    } as never) as i0.ɵɵFactoryDeclaration<TraceDirective, never>;
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    TraceDirective,
    '[trace]',
    never,
    { name: { alias: 'trace'; required: false } },
    Record<string, never>,
    never,
    never,
    true
  > = /* @__PURE__ */ i0.ɵɵngDeclareDirective({
    minVersion: '14.0.0',
    version: '19.0.0',
    type: TraceDirective,
    isStandalone: true,
    selector: '[trace]',
    inputs: { name: ['trace', 'name'] },
    ngImport: i0,
  } as never);

  /** The name of the span: that of the tag unless given. */
  name?: string;
  readonly #element = i0.inject<i0.ElementRef<Element>>(i0.ElementRef);
  #span: Span | undefined;

  ngOnInit(): void {
    if (getActiveSpan() === undefined) return;
    const name = this.name || this.#element.nativeElement.tagName.toLowerCase();
    this.#span = startMount(name, name, 'trace_directive');
  }

  ngAfterViewInit(): void {
    end(this.#span);
  }
}

/** `TraceDirective` for an app of NgModules. */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- An NgModule is an empty class.
export class TraceModule {
  static ɵfac: i0.ɵɵFactoryDeclaration<TraceModule, never> = /* @__PURE__ */ i0.ɵɵngDeclareFactory({
    minVersion: '12.0.0',
    version: '19.0.0',
    ngImport: i0,
    type: TraceModule,
    deps: [],
    target: i0.ɵɵFactoryTarget.NgModule,
  } as never) as i0.ɵɵFactoryDeclaration<TraceModule, never>;
  static ɵmod: i0.ɵɵNgModuleDeclaration<
    TraceModule,
    never,
    [typeof TraceDirective],
    [typeof TraceDirective]
  > = /* @__PURE__ */ i0.ɵɵngDeclareNgModule({
    minVersion: '14.0.0',
    version: '19.0.0',
    ngImport: i0,
    type: TraceModule,
    imports: [TraceDirective],
    exports: [TraceDirective],
  } as never);
  static ɵinj: i0.ɵɵInjectorDeclaration<TraceModule> = /* @__PURE__ */ i0.ɵɵngDeclareInjector({
    minVersion: '12.0.0',
    version: '19.0.0',
    ngImport: i0,
    type: TraceModule,
  } as never);
}

export interface TraceDecoratorOptions {
  /** The name of the span, which a minified build does not change. */
  name?: string;
}

type Hook = (this: object, ...args: unknown[]) => unknown;

/** Records the mount of a component, from its first check to that of its view, as a span: `@TraceClass()`. */
export function TraceClass(options: TraceDecoratorOptions = {}): ClassDecorator {
  return (target) => {
    const hooks = target.prototype as { ngOnInit?: Hook; ngAfterViewInit?: Hook };
    const { ngOnInit, ngAfterViewInit } = hooks;
    const mounts = new WeakMap<object, Span>();
    const name = options.name || target.name || 'Component mount';
    hooks.ngOnInit = function (...args) {
      const span = startMount(name, options.name || 'unnamed', 'trace_class_decorator');
      if (span !== undefined) mounts.set(this, span);
      return ngOnInit?.apply(this, args);
    };
    hooks.ngAfterViewInit = function (...args) {
      end(mounts.get(this));
      return ngAfterViewInit?.apply(this, args);
    };
  };
}

/** Records when a method is called, as a span with no duration: `@TraceMethod()`. */
export function TraceMethod(options: TraceDecoratorOptions = {}) {
  return (
    _target: object,
    key: string | symbol,
    descriptor: PropertyDescriptor,
  ): PropertyDescriptor => {
    const original = descriptor.value as Hook;
    const traced: Hook = function (...args) {
      let span: Span | undefined;
      try {
        span = runOutsideAngular(() =>
          startInactiveSpan({
            name: options.name || 'Function execution',
            op: 'function',
            onlyIfParent: true,
            attributes: {
              'sentry.origin': 'auto.ui.angular.trace_method_decorator',
              'sentry.description': `<${options.name || 'unnamed'}>`,
              'code.function.name': options.name || String(key),
            },
          }),
        );
      } catch {
        // Tracing never breaks the app.
      }
      if (span !== undefined) end(span, spanToJSON(span).start_timestamp);
      return original.apply(this, args);
    };
    return { ...descriptor, value: traced };
  };
}
