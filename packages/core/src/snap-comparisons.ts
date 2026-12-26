import type { SnapDiffItem, SnapDiffPage } from './api.js';
import type { ProbaraClient } from './client.js';

const PAGE_SIZE = 200;

/** Every comparison of a Snap build, read a page at a time. */
export async function snapComparisonsOf(
  client: ProbaraClient,
  projectId: string,
  buildUlid: string,
): Promise<SnapDiffItem[]> {
  const items: SnapDiffItem[] = [];
  let cursor: string | null = null;
  do {
    const page: SnapDiffPage = await client.listSnapBuildDiffs(projectId, buildUlid, {
      limit: PAGE_SIZE,
      ...(cursor === null ? {} : { cursor }),
    });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}
