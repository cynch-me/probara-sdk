/** The Chromium flags that make the text of a screenshot the same on every machine. */
import type { FullConfig } from '@playwright/test/reporter';

const FLAGS = ['--disable-lcd-text', '--font-render-hinting=none'];

const listOf = new Intl.ListFormat('en', { type: 'conjunction' });

/** What to say of the Chromium projects that lack a flag, if any does. */
export function textRenderingWarning(projects: FullConfig['projects'] = []): string | undefined {
  const missing = new Set<string>();
  const names: string[] = [];
  for (const { name, use } of projects) {
    if ((use.browserName ?? use.defaultBrowserType ?? 'chromium') !== 'chromium') continue;
    const args = use.launchOptions?.args ?? [];
    const lacking = FLAGS.filter((flag) => !args.includes(flag));
    if (lacking.length === 0) continue;
    names.push(`"${name}"`);
    for (const flag of lacking) missing.add(flag);
  }
  if (names.length === 0) return undefined;
  const flags = listOf.format(FLAGS.filter((flag) => missing.has(flag)));
  const where =
    names.length === 1 && names[0] === '""'
      ? 'Chromium'
      : `the Chromium ${names.length === 1 ? 'project' : 'projects'} ${listOf.format(names)}`;
  return `The text of Snap screenshots may differ between machines: add ${flags} to the launchOptions.args of ${where}`;
}
