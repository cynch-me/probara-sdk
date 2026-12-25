/** What each JUnit writer means by its attributes: detection and identity per dialect. */
import type { JUnitDocument, JUnitOutcome, JUnitSuite, JUnitTestCase } from './model.js';

export const JUNIT_DIALECTS = [
  'jest',
  'pytest',
  'playwright',
  'surefire',
  'gotestsum',
  'cypress-junit',
  'vitest',
  'generic',
] as const;

export type JUnitDialect = (typeof JUNIT_DIALECTS)[number];

/** How one testcase is identified, before case ids are taken out of its name. */
export interface IdentityParts {
  file?: string;
  /** Title segments before the name (a class, a package). Never scanned for case ids. */
  context: string[];
  /** Title segments that come from the test name. Case ids are found and removed here. */
  name: string[];
  parameters?: Record<string, string>;
  suitePath?: string[];
}

/** The testcases of a suite that a dialect leaves out because they are not tests of the run. */
export interface LeftOut {
  /** How many testcases were left out. Each one fails `--fail-on-failed-tests`. */
  count: number;
  /** The notice the import prints once per file, after the file's name. */
  notice: string;
}

export interface DialectMapping {
  /** Whether the tool writes a test it runs again as one more testcase with the same name. */
  repeatsTestcases?: true;
  /** Whether the `line` of a testcase counts from 0. */
  linesFromZero?: true;
  /** The testcases that are tests of their own, in document order. */
  testcases(suite: JUnitSuite): JUnitTestCase[];
  /**
   * What `testcases` leaves out of a suite whose testcases are not tests of the run (Vitest 5's
   * unhandled errors): their count, and the notice for them.
   */
  leftOut?(suite: JUnitSuite): LeftOut | undefined;
  /**
   * How one testcase of `suite` is identified. `document` is the whole report: a dialect whose
   * identity is not in the testcase's own suite (cypress-junit names the spec file in the root
   * suite, a sibling of the describe suites) reads it there.
   */
  identity(
    testcase: JUnitTestCase & { name: string },
    suite: JUnitSuite,
    document: JUnitDocument,
  ): IdentityParts;
  startedAt(suite: JUnitSuite): string | undefined;
  error(outcome: JUnitOutcome): { message?: string; stack?: string; type?: string } | undefined;
  skipReason(testcase: JUnitTestCase, outcome: JUnitOutcome): string | undefined;
}

const PLAYWRIGHT_SEPARATOR = ' › ';
const UTC_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function hasProperty(suite: JUnitSuite, name: string): boolean {
  return suite.properties.some((property) => property.name === name);
}

/** A path Cypress would run as a spec: under its `cypress/` folder, or named `*.cy.js|jsx|ts|tsx`. */
const CYPRESS_SPEC = /(?:^|\/)cypress\/|\.cy\.(?:jsx?|tsx?)$/;

/** Whether `file`, as a report writes it, is the path of a Cypress spec. */
function isCypressSpec(file: string | undefined): boolean {
  return file !== undefined && CYPRESS_SPEC.test(file);
}

/**
 * Whether the document is what `cypress-junit` writes. Every condition is required, so a report of
 * another tool keeps its own keys:
 *
 * - a `<testsuites>` root: cypress-junit wraps the suites of a spec in the title it gives them
 *   (`testsuitesTitle`, `Mocha Tests` by default); a Surefire report has no wrapper.
 * - that root named `Mocha Tests`: the default title of every mocha-junit reporter, which no other
 *   supported tool writes. A project that renames it must pass `--dialect cypress-junit`.
 * - every testcase's classname is its title, which its name (the full title) ends with, or equals
 *   outside any describe: the shape of cypress-junit, and not of a writer that fills a classname of
 *   its own.
 * - exactly one suite names a file: the root suite of the spec (`Root Suite`). Two would be another
 *   writer, or a document holding several specs.
 * - that file is a Cypress spec: a `cypress/` path segment, or a `.cy.js|jsx|ts|tsx` name. This is
 *   what keeps a mocha-junit report of a different tool, or one of another framework that happens to
 *   name one file and repeat its classnames, out.
 */
function isCypressJUnit(document: JUnitDocument): boolean {
  if (document.root !== 'testsuites' || document.attributes.name !== 'Mocha Tests') return false;
  const testcases = document.suites.flatMap((suite) =>
    suite.testcases.map((testcase) => ({ suite, testcase })),
  );
  if (testcases.length === 0) return false;
  if (
    !testcases.every(
      ({ testcase }) =>
        typeof testcase.name === 'string' &&
        (testcase.classname === testcase.name ||
          (testcase.classname !== undefined && testcase.name.endsWith(` ${testcase.classname}`))),
    )
  ) {
    return false;
  }
  const files = document.suites.flatMap((suite) =>
    suite.attributes.file === undefined ? [] : [suite.attributes.file],
  );
  return files.length === 1 && isCypressSpec(files[0]);
}

/** Which tool wrote the report, from the marks each one leaves. */
export function detectDialect(document: JUnitDocument): JUnitDialect {
  const { suites, attributes } = document;
  if (suites.some((suite) => hasProperty(suite, 'go.version'))) return 'gotestsum';
  if (attributes.name === 'pytest tests' || suites.some((suite) => suite.name === 'pytest')) {
    return 'pytest';
  }
  if (attributes.name === 'jest tests') return 'jest';
  // Vitest's built-in junit reporter names its root after the tool. Checked before playwright, since
  // a Vitest test title may hold " › " and every classname equals its file (the suite name).
  if (attributes.name === 'vitest tests') return 'vitest';
  if (
    document.root === 'testsuite' &&
    (Object.values(attributes).some((value) => value.includes('surefire')) ||
      suites.some((suite) => suite.properties.some(({ name }) => name.startsWith('surefire.'))))
  ) {
    return 'surefire';
  }
  const testcases = suites.flatMap((suite) =>
    suite.testcases.map((testcase) => ({ suite, testcase })),
  );
  if (
    testcases.length > 0 &&
    testcases.every(({ suite, testcase }) => testcase.classname === suite.name) &&
    ('id' in attributes ||
      testcases.some(({ testcase }) => testcase.name?.includes(PLAYWRIGHT_SEPARATOR) === true))
  ) {
    return 'playwright';
  }
  if (isCypressJUnit(document)) return 'cypress-junit';
  return 'generic';
}

/** When a test ran: its own timestamp, else that of its suite, else that of the report. */
export function startedAtOf(
  mapping: DialectMapping,
  testcase: JUnitTestCase,
  suite: JUnitSuite,
  document: JUnitDocument,
): string | undefined {
  const timestamp =
    nonBlank(testcase.timestamp) ??
    nonBlank(suite.timestamp) ??
    nonBlank(document.attributes.timestamp);
  return timestamp === undefined ? undefined : mapping.startedAt({ ...suite, timestamp });
}

function nonBlank(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

/** What may follow a classname the name repeats: `Cart adds`, `Cart.adds`, `Cart::adds`, … */
const CLASSNAME_SEPARATORS = [' ', '.', '::', '/', '#'];

/** Whether `name` is `classname`, or starts with it followed by a separator (` › ` included). */
function repeatsClassname(name: string, classname: string): boolean {
  if (name === classname) return true;
  if (!name.startsWith(classname)) return false;
  const rest = name.slice(classname.length);
  return CLASSNAME_SEPARATORS.some((separator) => rest.startsWith(separator));
}

/**
 * `[classname, name]`, without a classname that is empty or that the name already repeats (`Cart`
 * for `Cart adds`, never for `CartTest adds`, so the two keep their own keys).
 */
function classAndName(
  testcase: JUnitTestCase & { name: string },
): Pick<IdentityParts, 'context' | 'name'> {
  const classname = testcase.classname?.trim() ?? '';
  const skipClass = classname === '' || repeatsClassname(testcase.name, classname);
  return { context: skipClass ? [] : [classname], name: [testcase.name] };
}

function errorOf(outcome: JUnitOutcome): ReturnType<DialectMapping['error']> {
  const message = nonBlank(outcome.message);
  const type = nonBlank(outcome.type);
  const stack = outcome.body ?? outcome.stackTrace;
  if (message === undefined && stack === undefined) return undefined;
  return {
    ...(type === undefined ? {} : { type }),
    ...(message === undefined ? {} : { message }),
    ...(stack === undefined ? {} : { stack }),
  };
}

const base: DialectMapping = {
  testcases: (suite) => suite.testcases,
  identity(testcase) {
    const parts = classAndName(testcase);
    const classname = parts.context[0];
    return { ...parts, ...(classname === undefined ? {} : { suitePath: [classname] }) };
  },
  startedAt: (suite) => nonBlank(suite.timestamp),
  error: errorOf,
  skipReason: (_testcase, outcome) => nonBlank(outcome.message),
};

const jest: DialectMapping = {
  ...base,
  identity(testcase, suite) {
    const name = testcase.name.trim();
    const classname = testcase.classname?.trim() ?? '';
    const file = nonBlank(testcase.file);
    const suiteName = nonBlank(suite.name);
    // A file without a describe is a suite named "undefined".
    const suitePath =
      file !== undefined
        ? [file]
        : suiteName !== undefined && suiteName !== 'undefined'
          ? [suiteName]
          : undefined;
    return {
      ...(file === undefined ? {} : { file }),
      // Both default templates are "{classname} {title}": the classname repeats the name.
      context: classname === '' || classname === name ? [] : classname.split(PLAYWRIGHT_SEPARATOR),
      name: name.split(PLAYWRIGHT_SEPARATOR),
      ...(suitePath === undefined ? {} : { suitePath }),
    };
  },
  startedAt(suite) {
    const timestamp = nonBlank(suite.timestamp);
    // jest-junit writes UTC without an offset.
    return timestamp === undefined || UTC_OFFSET.test(timestamp) ? timestamp : `${timestamp}Z`;
  },
};

const pytest: DialectMapping = {
  ...base,
  linesFromZero: true,
  // The classname is the module path: the `file` attribute of xunit1 would change every key.
  identity(testcase) {
    const parts = classAndName(testcase);
    const classname = parts.context[0];
    return { ...parts, ...(classname === undefined ? {} : { suitePath: classname.split('.') }) };
  },
};

const surefire: DialectMapping = {
  ...base,
  identity(testcase) {
    const parts = classAndName(testcase);
    const classname = parts.context[0];
    // `LoginTest$Session$Refresh`: the top-level class, then the nested ones.
    return { ...parts, ...(classname === undefined ? {} : { suitePath: classname.split('$') }) };
  },
};

const playwright: DialectMapping = {
  ...base,
  identity(testcase, suite) {
    const project = nonBlank(suite.hostname);
    const prefix = project === undefined ? undefined : `[${project}] `;
    const name =
      prefix !== undefined && testcase.name.startsWith(prefix)
        ? testcase.name.slice(prefix.length)
        : testcase.name;
    const file = nonBlank(testcase.classname);
    return {
      ...(file === undefined ? {} : { file }),
      context: [],
      name: name.split(PLAYWRIGHT_SEPARATOR),
      ...(project === undefined ? {} : { parameters: { project } }),
    };
  },
  skipReason: (testcase, outcome) =>
    nonBlank(outcome.message) ??
    nonBlank(testcase.properties.find((property) => property.name === 'skip')?.value),
};

const GO_OUTPUT_MARKER = /^(?:===|---) /;
const GO_LOCATION = /^\s*\S+\.go:\d+: ?/;

function isFailed(testcase: JUnitTestCase): boolean {
  return testcase.outcomes.some(({ kind }) => kind === 'failure' || kind === 'error');
}

/**
 * Whether the output of a failed Go test holds an error of its own: a line of `t.Error` (one of
 * `t.Log` looks the same) or a panic. gotestsum leaves the output of the subtests to them.
 */
function hasGoError({ outcomes }: JUnitTestCase): boolean {
  return outcomes.some(({ body = '' }) =>
    body.split('\n').some((line) => GO_LOCATION.test(line) || line.startsWith('panic: ')),
  );
}

const gotestsum: DialectMapping = {
  ...base,
  // `gotestsum --rerun-fails` adds the testcases of each new run to the suite of the package.
  repeatsTestcases: true,
  // A parent test is a testcase too, that of its subtests: it is a test of its own when it failed by
  // itself, which its output says, or with no subtest that failed.
  testcases(suite) {
    // Every ancestor name of each testcase: whether it has subtests, and whether one failed.
    const parents = new Map<string, { failedSubtest: boolean }>();
    for (const testcase of suite.testcases) {
      const segments = testcase.name?.split('/') ?? [];
      for (let depth = 1; depth < segments.length; depth += 1) {
        const parent = segments.slice(0, depth).join('/');
        const entry = parents.get(parent) ?? { failedSubtest: false };
        entry.failedSubtest ||= isFailed(testcase);
        parents.set(parent, entry);
      }
    }
    const parentOf = ({ name }: JUnitTestCase) =>
      name === undefined ? undefined : parents.get(name);
    // Every run of such a parent stays: it may have passed when it ran again.
    const kept = new Set(
      suite.testcases
        .filter(
          (testcase) =>
            isFailed(testcase) &&
            (parentOf(testcase)?.failedSubtest !== true || hasGoError(testcase)),
        )
        .map(({ name }) => name),
    );
    return suite.testcases.filter(
      (testcase) => parentOf(testcase) === undefined || kept.has(testcase.name),
    );
  },
  identity(testcase) {
    const classname = testcase.classname?.trim() ?? '';
    return { context: classname === '' ? [] : [classname], name: testcase.name.split('/') };
  },
  // The message is always "Failed"; the body is the test's output.
  error: (outcome) => (outcome.body === undefined ? undefined : { stack: outcome.body }),
  // The message holds the whole `=== RUN` / `x_test.go:22: <reason>` / `--- SKIP` output.
  skipReason(_testcase, outcome) {
    const lines = (outcome.message ?? '')
      .split('\n')
      .filter((line) => line.trim() !== '' && !GO_OUTPUT_MARKER.test(line))
      .map((line) => line.replace(GO_LOCATION, '').trim());
    return nonBlank(lines.join('\n'));
  },
};

/** The first `file` attribute of the suites of `document`, or `undefined` when none holds one. */
function fileOf(document: JUnitDocument): string | undefined {
  return document.suites.flatMap((suite) => {
    const file = nonBlank(suite.attributes.file);
    return file === undefined ? [] : [file];
  })[0];
}

const cypressJunit: DialectMapping = {
  ...base,
  /**
   * The file is the spec: the `file` of the root suite of the document, the only suite with one.
   * The title is the whole `name`, one segment: cypress-junit writes `test.fullTitle()`, its
   * suites and its title joined by a space, which no reader can split back into describes. The
   * Cypress reporter keys its results the same way, so both paths link the same cases.
   */
  identity(testcase, _suite, document) {
    const file = fileOf(document);
    return { ...(file === undefined ? {} : { file }), context: [], name: [testcase.name] };
  },
  startedAt(suite) {
    const timestamp = nonBlank(suite.timestamp);
    // cypress-junit writes UTC without an offset, as jest-junit does.
    return timestamp === undefined || UTC_OFFSET.test(timestamp) ? timestamp : `${timestamp}Z`;
  },
};

/** The separator Vitest puts between the describes of a test and its own title. */
const VITEST_SEPARATOR = ' > ';

/** The suite Vitest 5 writes its unhandled errors to: errors of the run that no file owns. */
const VITEST_UNHANDLED_SUITE = 'vitest unhandled errors';

/** Whether `suite` is the suite of Vitest 5's unhandled errors, which holds no test. */
const isVitestUnhandled = (suite: JUnitSuite): boolean => suite.name === VITEST_UNHANDLED_SUITE;

const vitest: DialectMapping = {
  ...base,
  testcases: (suite) => (isVitestUnhandled(suite) ? [] : suite.testcases),
  leftOut(suite) {
    if (!isVitestUnhandled(suite)) return undefined;
    const count = suite.testcases.length;
    const label = `the "${VITEST_UNHANDLED_SUITE}" suite`;
    // --fail-on-failed-tests counts them as failed results, and the notice says so.
    const notice =
      count === 1
        ? `left out 1 unhandled error (${label}), which is not a test; --fail-on-failed-tests exits 3 for it`
        : `left out ${count} unhandled errors (${label}), which are not tests; --fail-on-failed-tests exits 3 for them`;
    return { count, notice };
  },
  /**
   * The file is the testcase's `file` attribute (addFileAttribute), else the suite's name, the path
   * relative to the root that Vitest always writes. The classname repeats the file and is not read.
   * The name holds the describes and the title joined by ` > `: its segments are the title path.
   */
  identity(testcase, suite) {
    const file = nonBlank(testcase.file) ?? nonBlank(suite.name);
    return {
      ...(file === undefined ? {} : { file }),
      context: [],
      name: testcase.name.split(VITEST_SEPARATOR),
    };
  },
};

export const DIALECT_MAPPINGS: Readonly<Record<JUnitDialect, DialectMapping>> = {
  jest,
  pytest,
  playwright,
  surefire,
  gotestsum,
  'cypress-junit': cypressJunit,
  vitest,
  generic: base,
};
