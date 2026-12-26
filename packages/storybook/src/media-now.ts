import type { MediaRequest } from './parameters.js';

/** What the media queries of the page say. The test runner evaluates its source: it refers to nothing outside of it. */
export function mediaNow(): Required<MediaRequest> {
  const says = (query: string) => window.matchMedia(query).matches;
  return {
    colorScheme: says('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    reducedMotion: says('(prefers-reduced-motion: reduce)') ? 'reduce' : 'no-preference',
  };
}
