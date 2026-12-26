/**
 * The parts of a result the `probara.*` metadata of an attempt decides, for every adapter alike: the
 * linked cases, the title and suites of a created case, the comment, the parameters and the case.
 */
import { extractCaseIds, parseCaseIdList } from './case-ids.js';
import { issueLink, type ResultLink } from './links.js';
import type { AttemptMetadata, CaseStep } from './metadata.js';
import type { TestCaseInput, TestResultInput } from './result.js';

/**
 * The cases an attempt links, each once: the ids of the explicit lists first (`probara_case`
 * annotations or properties, `probara.id()`; each a comma-separated list), then the ids found in its
 * titles.
 */
export function linkedCaseIds(explicit: readonly string[], titleIds: readonly string[]): string[] {
  const ids = [...explicit.flatMap(parseCaseIdList), ...titleIds];
  return ids.filter((id, index) => ids.indexOf(id) === index);
}

/** What Probara reads from a tag itself: `probara_no_repeat`, and `probara:SHOP-12` in Gherkin. */
const OWN_TAG = /^probara[:_]/i;

/** A tag as Probara keeps it: the `@` of Gherkin and Playwright is not part of the name. */
function tagName(tag: string): string {
  return tag.trim().replace(/^@/, '').trim();
}

/** The given tags, in order, once each: names are matched ignoring case and their `@`. */
function distinctTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  return tags.filter((tag) => {
    const name = tagName(tag).toLowerCase();
    if (name === '' || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

/**
 * The tags a test has in its own tool as tags of its case, without their `@`. The ones that say
 * something to Probara are left out: its own (`@probara_no_repeat`, `@probara:SHOP-12`) and the case
 * ids of `projectCodes` (`@SHOP-41`).
 */
export function nativeTagsOf(tags: readonly string[], projectCodes: readonly string[]): string[] {
  const isCaseId = (name: string): boolean => {
    const { ids, text } = extractCaseIds(name, projectCodes);
    return ids.length > 0 && text === '';
  };
  return distinctTags(tags.map(tagName)).filter((name) => !OWN_TAG.test(name) && !isCaseId(name));
}

/** The field `probara.fields()` takes the description of a created case from, in any case. */
const DESCRIPTION_FIELD = 'description';

/**
 * The case of the attempt, which a report creates or adds the tags to: the tags and fields of `probara.tags()` and
 * `probara.fields()` (its `description` field is the case description), and the case steps the
 * adapter found declared; `undefined` when there is none of them.
 */
export function caseOf(
  metadata: AttemptMetadata,
  caseSteps: readonly CaseStep[],
): TestCaseInput | undefined {
  const fields: Record<string, string> = {};
  let description: string | undefined;
  for (const [name, value] of Object.entries(metadata.fields)) {
    if (name.toLowerCase() === DESCRIPTION_FIELD) description = value;
    else fields[name] = value;
  }
  const created: TestCaseInput = {
    ...(description === undefined || description === '' ? {} : { description }),
    ...(metadata.tags.length === 0 ? {} : { tags: metadata.tags }),
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
    ...(caseSteps.length === 0 ? {} : { steps: [...caseSteps] }),
  };
  return Object.keys(created).length === 0 ? undefined : created;
}

/** The fields of a `TestResultInput` that {@link metadataResultFields} fills. */
export type MetadataResultFields = Pick<
  TestResultInput,
  | 'caseDisplayId'
  | 'caseDisplayIds'
  | 'title'
  | 'suitePath'
  | 'comment'
  | 'ownStatus'
  | 'parameters'
  | 'case'
  | 'links'
>;

/** What {@link metadataResultFields} needs besides the metadata. */
export interface MetadataResultOptions {
  /** The cases the attempt links (see {@link linkedCaseIds}). */
  caseIds?: readonly string[];
  /** The case steps the adapter found declared. */
  caseSteps?: readonly CaseStep[];
  /** The tags the test has in its own tool ({@link nativeTagsOf}), after those of the helpers. */
  nativeTags?: readonly string[];
  /**
   * The URL an issue id of `probara.issue()` becomes (`https://jira.example.com/browse/%s`): each
   * `%s` is the URL-encoded id, and the link is named by the id. Without one, issues are dropped.
   */
  issueUrlTemplate?: string | undefined;
  /** Told why something the helpers said is not sent (issues without a template). */
  warn?: ((message: string) => void) | undefined;
}

const ISSUES_WITHOUT_TEMPLATE =
  'Dropped the issues of probara.issue(): no issueUrlTemplate turns their ids into links';

/** The links of an attempt in call order, each issue id linked with `template`. */
function linksOf(
  metadata: AttemptMetadata,
  template: string | undefined,
  warn: ((message: string) => void) | undefined,
): ResultLink[] {
  const links: ResultLink[] = [];
  let dropped = false;
  for (const link of metadata.links) {
    if (!('issue' in link)) links.push({ ...link });
    else if (template !== undefined) links.push(issueLink(link.issue, template));
    else dropped = true;
  }
  if (dropped) warn?.(ISSUES_WITHOUT_TEMPLATE);
  return links;
}

/**
 * The parts of an attempt's result its metadata decides, to spread into the `TestResultInput`: the
 * linked cases (`caseIds`, see {@link linkedCaseIds}) as `caseDisplayId` or `caseDisplayIds`, the
 * title, suite path, comment and status, the parameters, the case with its tags ({@link caseOf}), and the links
 * (issues linked with `issueUrlTemplate`). What the metadata does not say is left out.
 */
export function metadataResultFields(
  metadata: AttemptMetadata,
  {
    caseIds = [],
    caseSteps = [],
    nativeTags = [],
    issueUrlTemplate,
    warn,
  }: MetadataResultOptions = {},
): MetadataResultFields {
  const tags = distinctTags([...metadata.tags, ...nativeTags]);
  const created = caseOf({ ...metadata, tags }, caseSteps);
  const parameters = { ...metadata.parameters };
  const links = linksOf(metadata, issueUrlTemplate, warn);
  return {
    ...(caseIds.length === 1 ? { caseDisplayId: caseIds[0] } : {}),
    ...(caseIds.length > 1 ? { caseDisplayIds: [...caseIds] } : {}),
    ...(metadata.title === undefined ? {} : { title: metadata.title }),
    ...(metadata.suitePath === undefined ? {} : { suitePath: metadata.suitePath }),
    ...(metadata.comment === undefined ? {} : { comment: metadata.comment }),
    ...(metadata.status === undefined ? {} : { ownStatus: metadata.status }),
    ...(Object.keys(parameters).length === 0 ? {} : { parameters }),
    ...(created === undefined ? {} : { case: created }),
    ...(links.length === 0 ? {} : { links }),
  };
}
