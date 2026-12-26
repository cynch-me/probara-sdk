/** How a value becomes the text of a snapshot: as Vitest prints it in its own snapshots. */
import { format, plugins } from '@vitest/pretty-format';

const PLUGINS = [
  plugins.DOMElement,
  plugins.DOMCollection,
  plugins.Immutable,
  plugins.ReactElement,
  plugins.ReactTestComponent,
  plugins.Error,
  plugins.AsymmetricMatcher,
];

export function serializeSnapshot(content: unknown): string {
  return format(content, { plugins: PLUGINS });
}
