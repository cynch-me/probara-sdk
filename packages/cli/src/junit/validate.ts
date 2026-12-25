/** What a JUnit report lacks to be of use in Probara: problems it can be imported with. */
import { timeOf, timestampWarnings } from '../timestamps.js';
import { detectDialect, DIALECT_MAPPINGS, startedAtOf, type JUnitDialect } from './dialects.js';
import { missingFromReport } from './outside.js';
import { parseJUnit } from './parse.js';

export interface JUnitValidation {
  dialect: JUnitDialect;
  tests: number;
  warnings: string[];
}

const MAX_EXAMPLES = 3;

function examples(names: readonly string[]): string {
  const shown = names.slice(0, MAX_EXAMPLES).map((name) => `"${name}"`);
  const more = names.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

function plural(count: number): string {
  return `${count} ${count === 1 ? 'testcase' : 'testcases'}`;
}

/**
 * Checks a JUnit report.
 *
 * @throws JUnitParseError when it cannot be imported at all.
 */
export function validateJUnit(xml: string, filePath: string, now: Date): JUnitValidation {
  const document = parseJUnit(xml, filePath);
  const dialect = detectDialect(document);
  const mapping = DIALECT_MAPPINGS[dialect];
  const warnings: string[] = [];
  const names = new Map<string, number>();
  let tests = 0;
  let nameless = 0;
  let undated = 0;
  const times: number[] = [];
  let untimed = 0;
  let fileless = 0;
  for (const suite of document.suites) {
    for (const testcase of mapping.testcases(suite)) {
      tests += 1;
      const name = testcase.name?.trim() ?? '';
      if (name === '') {
        nameless += 1;
        continue;
      }
      const time = timeOf(startedAtOf(mapping, testcase, suite, document));
      if (time === undefined) undated += 1;
      else times.push(time);
      if (testcase.time === undefined) untimed += 1;
      const identity = mapping.identity({ ...testcase, name }, suite, document);
      const file = identity.file ?? testcase.file ?? suite.attributes.file;
      if (file === undefined || file.trim() === '') fileless += 1;
      const key = [identity.file, ...identity.context, ...identity.name]
        .filter((part) => part !== undefined && part !== '')
        .concat(Object.values(identity.parameters ?? {}))
        .join(' > ');
      names.set(key, (names.get(key) ?? 0) + 1);
    }
  }
  if (tests === 0) warnings.push('it holds no test');
  if (nameless > 0) {
    warnings.push(`${plural(nameless)} without a name: the import skips them`);
  }
  const repeated =
    mapping.repeatsTestcases === true
      ? []
      : [...names].filter(([, count]) => count > 1).map(([name]) => name);
  if (repeated.length > 0) {
    warnings.push(
      `several testcases have the same name, so their results mix in one case: ${examples(repeated)}`,
    );
  }
  if (undated > 0) {
    warnings.push(`${plural(undated)} without a timestamp: the time of the import is used`);
  }
  warnings.push(...timestampWarnings(times, now, plural));
  if (untimed > 0) warnings.push(`${plural(untimed)} without a time: no duration is reported`);
  if (fileless > 0) {
    warnings.push(
      `${plural(fileless)} without a file: they have no owners and no link to the code`,
    );
  }
  warnings.push(...missingFromReport(document));
  return { dialect, tests, warnings };
}
