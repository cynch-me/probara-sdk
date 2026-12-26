/**
 * What a JUnit report says failed besides its tests: a hook, a file that could not run, a build. A
 * report has no element for them, so each tool writes a testcase that is no test, or only counts
 * them. Quarantine never excuses one.
 */
import type { JUnitDialect } from './dialects.js';
import type { JUnitDocument, JUnitOutcome, JUnitSuite, JUnitTestCase } from './model.js';

const MOCHA_HOOK = /"(?:before|after) (?:all|each)" hook/;
const PYTEST_PHASE = /^failed on (?:setup|teardown)\b/;
/** The names JUnit 4, JUnit 5 and Gradle give a class whose set-up failed. */
const JAVA_CLASS_FAILURES: ReadonlySet<string> = new Set([
  'initializationError',
  'executionError',
  'classMethod',
]);
/** A package that could not be built or ended by itself: go-junit-report, then gotestsum. */
const GO_PACKAGE_FAILURE = /^(?:\[(?:build|setup) failed\]|TestMain)$/;

function isFailure({ kind }: JUnitOutcome): boolean {
  return kind === 'failure' || kind === 'error';
}

/** Whether the outcome of the testcase is a failure. */
export function isFailedCase(testcase: JUnitTestCase): boolean {
  return testcase.outcomes.some(isFailure);
}

/** Why a failed testcase is not the failure of a test; `undefined` when it is one. */
export function outsideFailureOf(
  testcase: JUnitTestCase,
  suite: JUnitSuite,
  dialect: JUnitDialect,
): string | undefined {
  if (!isFailedCase(testcase)) return undefined;
  const name = testcase.name?.trim() ?? '';
  const where = testcase.classname?.trim() || suite.name?.trim() || 'a suite';
  if (name === '') return `${where} failed outside its tests`;
  if (MOCHA_HOOK.test(name)) return `${name} failed`;
  if (GO_PACKAGE_FAILURE.test(name)) return `${where} failed outside its tests (${name})`;
  if (JAVA_CLASS_FAILURES.has(name) || (dialect === 'surefire' && name === where)) {
    return `${where} failed outside its tests (${name})`;
  }
  switch (dialect) {
    case 'jest':
      return where === 'Test suite failed to run' || name.includes('Test execution failed')
        ? `${name} could not run`
        : undefined;
    case 'vitest':
      return name === suite.name ? `${name} could not run` : undefined;
    case 'pytest': {
      const message = testcase.outcomes.find(isFailure)?.message?.trim() ?? '';
      if (message === 'collection failure') return `${name} could not be collected`;
      return PYTEST_PHASE.test(message)
        ? `${name} ${message.split(' with ')[0] ?? message}`
        : undefined;
    }
    default:
      return undefined;
  }
}

function countOf(attributes: Readonly<Record<string, string>>, name: string): number | undefined {
  const text = attributes[name]?.trim() ?? '';
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

/** The suite at `index` and those inside it: the deeper ones that follow. */
function withNested(suites: readonly JUnitSuite[], index: number): readonly JUnitSuite[] {
  const depth = suites[index]?.depth ?? 0;
  let end = index + 1;
  while ((suites[end]?.depth ?? 0) > depth) end += 1;
  return suites.slice(index, end);
}

/**
 * Where the counts of a report promise more than it holds, one line each: failures no testcase
 * has, or tests that are not there because the tool stopped before it wrote them.
 */
export function missingFromReport(document: JUnitDocument): string[] {
  const problems: string[] = [];
  const check = (
    label: string,
    attributes: Readonly<Record<string, string>>,
    suites: readonly JUnitSuite[],
  ) => {
    const testcases = suites.flatMap((suite) => suite.testcases);
    const failed = testcases.flatMap(({ outcomes }) => outcomes).filter(isFailure).length;
    const failures = (countOf(attributes, 'failures') ?? 0) + (countOf(attributes, 'errors') ?? 0);
    if (failures > failed) {
      problems.push(
        `${label} counts ${failures} ${failures === 1 ? 'failure' : 'failures'} and holds ${failed}: something failed outside a test`,
      );
    }
    const tests = countOf(attributes, 'tests') ?? 0;
    if (tests > testcases.length) {
      problems.push(
        `${label} counts ${tests} ${tests === 1 ? 'test' : 'tests'} and holds ${testcases.length}: the report is not complete`,
      );
    }
  };
  document.suites.forEach((suite, index) => {
    check(
      `the suite "${suite.name ?? '(no name)'}"`,
      suite.attributes,
      withNested(document.suites, index),
    );
  });
  // A total of what a suite already counts says nothing new.
  if (problems.length === 0 && document.root === 'testsuites') {
    check('the report', document.attributes, document.suites);
  }
  return problems;
}
