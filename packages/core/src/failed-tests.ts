/** The failed tests of a run, as its summary lists them: each with its case and the link to it. */
import type { ProbaraClient } from './client.js';
import { MAX_RUN_CASE_KEYS_PAGE } from './limits.js';
import type { QuarantineFailure } from './quarantine.js';

/** A test that failed in the end, whose result Probara recorded. */
export interface FailedTest extends QuarantineFailure {
  /** Whether the result was recorded as quarantined. */
  quarantined: boolean;
}

/** 20,000 cases: the links of a longer run are not worth holding its end for. */
const MAX_PAGES = 100;

/**
 * The display ID of the case of each of `keys` in the run `runUlid`, as many as the run has.
 * It stops at the page that has the last one. Rejects when a page cannot be read.
 */
export async function findRunCases(
  client: ProbaraClient,
  runUlid: string,
  keys: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let cursor: string | undefined;
  for (let pages = 0; pages < MAX_PAGES && found.size < keys.size; pages += 1) {
    const page = await client.listRunCaseKeys(runUlid, {
      limit: MAX_RUN_CASE_KEYS_PAGE,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const { automationKey, caseDisplayId } of page.items) {
      if (automationKey !== null && keys.has(automationKey))
        found.set(automationKey, caseDisplayId);
    }
    if (page.nextCursor === null || page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }
  return found;
}
