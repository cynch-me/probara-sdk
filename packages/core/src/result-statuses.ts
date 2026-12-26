/**
 * The statuses of a result: the five every organization has, and the slugs of its own. An adapter
 * says how its framework ended a test ({@link ResultStatus}, and the framework's own name for it);
 * `statusMapping` and the test itself may ask for any slug of the organization's catalog. What a
 * status means is its outcome, never its slug. Nothing here needs Node.
 */
import { MAX_RESULT_STATUS_LENGTH, RESULT_STATUS_PATTERN } from './limits.js';

/**
 * How a test ended, as an adapter says it: the statuses every organization has. The `status` of a
 * report entry may be the slug of any other status of the organization.
 */
export type ResultStatus = 'passed' | 'failed' | 'skipped' | 'blocked' | 'invalid';

/** What a status means for a run: `success`, `failure` or `none` (neither). */
export type StatusOutcome = 'success' | 'failure' | 'none';

const BUILT_IN_OUTCOMES: Readonly<Record<ResultStatus, StatusOutcome>> = {
  passed: 'success',
  failed: 'failure',
  skipped: 'none',
  blocked: 'failure',
  invalid: 'failure',
};

/** The statuses every organization has, in the order messages list them. */
export const RESULT_STATUSES = Object.keys(BUILT_IN_OUTCOMES) as readonly ResultStatus[];

/** Whether `status` is one of the statuses every organization has. */
export function isResultStatus(status: unknown): status is ResultStatus {
  return typeof status === 'string' && Object.hasOwn(BUILT_IN_OUTCOMES, status);
}

/** The outcome of a status every organization has. */
export function outcomeOf(status: ResultStatus): StatusOutcome {
  return BUILT_IN_OUTCOMES[status];
}

/**
 * The names the frameworks and formats Probara reads give a status besides those of
 * {@link RESULT_STATUSES}, in lowercase. A JUnit file may hold others, so a mapping of one that is not
 * here is suspicious, not wrong.
 */
const NATIVE_STATUSES: ReadonlySet<string> = new Set([
  'ambiguous',
  'disabled',
  'error',
  'expected_failure',
  'failure',
  'incomplete',
  'interrupted',
  'notrun',
  'pending',
  'retry',
  'timedout',
  'timeout',
  'todo',
  'undefined',
  'unknown',
]);

/** Whether `name`, in lowercase, is a status every organization has or one a framework gives. */
export function isKnownStatusName(name: string): boolean {
  return isResultStatus(name) || NATIVE_STATUSES.has(name);
}

/** Whether `value` can be the slug of a status, whether an organization has it or not. */
export function isStatusSlug(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_RESULT_STATUS_LENGTH &&
    RESULT_STATUS_PATTERN.test(value)
  );
}

/**
 * The `nativeStatus` field of a result, to spread into it: the framework's own name of its status
 * (`timedOut`), when that is not one of the statuses already.
 */
export function nativeStatusField(name: string | undefined): { nativeStatus?: string } {
  return name === undefined || isResultStatus(name.toLowerCase()) ? {} : { nativeStatus: name };
}
