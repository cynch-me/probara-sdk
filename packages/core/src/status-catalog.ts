/**
 * The result statuses of an organization, for the slugs that are not built in. Read once, and only
 * when a report would send one: a slug it does not have never reaches Probara, which would refuse
 * the whole report.
 */
import type { ResultStatusEntry } from './api.js';
import type { StatusOutcome } from './result-statuses.js';

/** The status an entry is sent with, and what it means. */
export interface SentStatus {
  readonly status: string;
  readonly outcome: StatusOutcome;
}

/** What the catalog says of a slug, or why the result keeps its original status. */
export type StatusLookup = SentStatus | { readonly problem: string };

/** Looks up a slug that is not built in; the catalog is read once, with the first of them. */
export type StatusCatalog = (slug: string) => Promise<StatusLookup>;

/**
 * The catalog `read` answers. `describeError` says why it could not be read: every lookup then has
 * that same problem.
 */
export function createStatusCatalog(
  read: () => Promise<readonly ResultStatusEntry[]>,
  describeError: (error: unknown) => string,
): StatusCatalog {
  let reading: Promise<readonly ResultStatusEntry[] | { problem: string }> | undefined;
  return async (slug) => {
    reading ??= read().catch((error: unknown) => ({ problem: describeError(error) }));
    const catalog = await reading;
    if ('problem' in catalog) return catalog;
    const found = catalog.find((entry) => entry.slug === slug);
    if (found !== undefined) return { status: found.slug, outcome: found.outcome };
    const available = catalog.filter((entry) => entry.visible).map((entry) => entry.slug);
    return {
      problem: `Unknown result status "${slug}": its results are sent with their original status. Available: ${available.join(', ')}`,
    };
  };
}
