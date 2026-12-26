/**
 * How Cucumber's step and scenario statuses become result statuses, for every adapter that reads
 * Cucumber output: the Cucumber JSON report (lowercase names) and the Cucumber Messages (uppercase
 * names) alike.
 */
import type { ResultStatus } from './api.js';
import { STATUS_ANNOTATION } from './metadata.js';
import { isStatusSlug } from './result-statuses.js';

const PASSED: ReadonlySet<unknown> = new Set(['passed', 'PASSED']);
const FAILED: ReadonlySet<unknown> = new Set(['failed', 'FAILED', 'ambiguous', 'AMBIGUOUS']);

/**
 * A Cucumber step's status as a result status: `passed` passes; `failed` and `ambiguous` fail; every
 * other status (`skipped`, `pending`, `undefined`, `unknown`, or none) did not run, so it is skipped.
 */
export function cucumberStepStatus(status: unknown): ResultStatus {
  if (PASSED.has(status)) return 'passed';
  if (FAILED.has(status)) return 'failed';
  return 'skipped';
}

/**
 * A scenario's status from the statuses of its steps and of its failed hooks (each a failure): failed
 * if any failed, else skipped if any did not run, else passed.
 */
export function scenarioStatus(statuses: readonly ResultStatus[]): ResultStatus {
  if (statuses.includes('failed')) return 'failed';
  if (statuses.includes('skipped')) return 'skipped';
  return 'passed';
}

/** Cucumber's statuses from best to worst, as its `getWorstTestStepResult` orders them. */
const FROM_BEST_TO_WORST = [
  'unknown',
  'passed',
  'skipped',
  'pending',
  'undefined',
  'ambiguous',
  'failed',
];

/**
 * Cucumber's own name of the status of a scenario, in lowercase (`undefined`, `pending`,
 * `ambiguous`): the worst of its steps and hooks that ended like the scenario; `undefined` when none
 * has a name.
 */
export function nativeScenarioStatus(statuses: readonly unknown[]): string | undefined {
  const ended = scenarioStatus(statuses.map(cucumberStepStatus));
  return statuses
    .filter((status) => typeof status === 'string')
    .filter((status) => cucumberStepStatus(status) === ended)
    .map((status) => status.toLowerCase())
    .sort((a, b) => FROM_BEST_TO_WORST.indexOf(b) - FROM_BEST_TO_WORST.indexOf(a))[0];
}

/**
 * The status a scenario sets for itself with a `@probara_status:known_issue` tag, among the tags of
 * the scenario and of what holds it, outermost first: the last one wins. A tag without a slug is a
 * problem.
 */
export function ownStatusOfTags(tags: readonly string[]): {
  ownStatus?: string;
  problems: string[];
} {
  const prefix = `${STATUS_ANNOTATION}:`;
  const problems: string[] = [];
  let ownStatus: string | undefined;
  for (const tag of tags) {
    const name = tag.replace(/^@/, '');
    if (!name.startsWith(prefix)) continue;
    const slug = name.slice(prefix.length).trim();
    if (isStatusSlug(slug)) ownStatus = slug;
    else {
      problems.push(
        `ignored the tag "${tag}": it does not name the slug of a result status, such as known_issue`,
      );
    }
  }
  return { ...(ownStatus === undefined ? {} : { ownStatus }), problems };
}
