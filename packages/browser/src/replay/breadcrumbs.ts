import type { Breadcrumb } from '@probara/error-core';
import type { ConsoleEntry } from '@probara/vis-capture';
import { CONSOLE_LEVELS, breadcrumbOf } from '../breadcrumbs.js';

const MAX_ARGUMENT_LENGTH = 5000;

const OWN_CATEGORIES = /^(?:console|navigation|fetch|xhr|http|ui\.|sentry\.(?!feedback\.open$))/;

export function isOfTheApp({ category }: Breadcrumb): boolean {
  return category === undefined || !OWN_CATEGORIES.test(category);
}

export function consoleBreadcrumb(entry: ConsoleEntry): Breadcrumb | null {
  if (breadcrumbOf({ stream: 'console', entry }, '') === null) return null;
  const cut = entry.args.some((argument) => argument.length > MAX_ARGUMENT_LENGTH);
  const args = entry.args.map((argument) =>
    argument.length > MAX_ARGUMENT_LENGTH ? `${argument.slice(0, MAX_ARGUMENT_LENGTH)}…` : argument,
  );
  return {
    type: 'default',
    category: 'console',
    level: entry.level === 'log' ? 'log' : CONSOLE_LEVELS[entry.level],
    message: args.join(' '),
    data: {
      arguments: args,
      logger: 'console',
      ...(cut ? { _meta: { warnings: ['CONSOLE_ARG_TRUNCATED'] } } : {}),
    },
  } as Breadcrumb;
}

export function keyOf(shortcut: string): Record<string, unknown> {
  const held = (key: string): boolean =>
    shortcut.startsWith(`${key}+`) || shortcut.includes(`+${key}+`);
  return {
    key: /(?:^|\+)(\+|[^+]+)$/.exec(shortcut)?.[1] ?? shortcut,
    metaKey: held('Meta'),
    shiftKey: held('Shift'),
    ctrlKey: held('Control'),
    altKey: held('Alt'),
  };
}

const HYDRATION_FAILED =
  /(?:does not match server-rendered HTML|Hydration failed because|(?:reactjs\.org\/docs\/error-decoder\.html\?invariant=|react\.dev\/errors\/|Minified React error #)(?:418|419|422|423|425)\b)/i;

export const isHydrationError = (messages: readonly string[]): boolean =>
  messages.some((message) => HYDRATION_FAILED.test(message));
