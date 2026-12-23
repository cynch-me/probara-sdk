/**
 * The components the bundler plugins name in the page with `reactComponentAnnotation`. The attribute
 * names are those of Sentry's plugins, so a page either of them built is read the same.
 */
export const COMPONENT_ATTRIBUTE = 'data-sentry-component';

/**
 * The name of the component `element` is of: that of the closest annotated element. One with only
 * `data-sentry-element` is itself a component, such as one of a library, inside another.
 */
export function componentNameOf(element: Element | null | undefined): string | undefined {
  const names = element?.closest<HTMLElement>(
    '[data-sentry-component],[data-sentry-element]',
  )?.dataset;
  return names?.['sentryComponent'] || names?.['sentryElement'] || undefined;
}
