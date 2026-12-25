import { describe, expect, it } from 'vitest';
import { caseFieldWarnings, createRunIssues, reportIssues } from './report-contract.js';

const entry = { automationKey: 'cart.spec.ts > pays', status: 'passed' };

function report(extra: Record<string, unknown> = {}, run: unknown = { name: 'Nightly' }) {
  return { run, results: [{ ...entry, ...extra }] };
}

function chain(levels: number): unknown[] {
  let steps: unknown[] | undefined;
  for (let level = levels; level >= 1; level -= 1) {
    steps = [{ action: `level ${level}`, status: 'passed', ...(steps ? { steps } : {}) }];
  }
  return steps ?? [];
}

describe('reportIssues', () => {
  it('accepts a report with every field of an entry within the contract', () => {
    expect(
      reportIssues(
        report({
          parameters: { ' browser ': 'chromium' },
          steps: [
            {
              action: 'Pay',
              status: 'failed',
              durationMs: 3,
              error: 'x',
              expected: 'Paid',
              data: 'visa',
              steps: [{ action: 'Click', status: 'passed' }],
            },
          ],
          case: {
            description: null,
            tags: ['smoke'],
            fields: { Priority: 'high' },
            steps: [{ action: 'Pay', expected: null, data: 'visa' }],
          },
        }),
      ),
    ).toEqual([]);
    expect(reportIssues(report({ steps: chain(10) }))).toEqual([]);
  });

  it('refuses unknown keys, and parameters the server refuses', () => {
    expect(reportIssues(report({ extra: 1 }))).toEqual(['results[0]: unrecognized keys extra']);
    expect(reportIssues(report({ output: 'hello' }))).toEqual([]);
    expect(reportIssues(report({ output: 1 }))).toEqual(['results[0].output: must be a string']);
    expect(reportIssues(report({ parameters: { a: '1', ' a ': '2' } }))).toEqual([
      'results[0].parameters. a : repeats another name once trimmed',
    ]);
    expect(
      reportIssues(report({ parameters: JSON.parse('{"__proto__":"x"}') as unknown })),
    ).toEqual(['results[0].parameters: a name cannot be __proto__']);
    expect(reportIssues(report({ parameters: { ['n'.repeat(101)]: 'v' } }))[0]).toMatch(
      /a name has 1–100 characters once trimmed$/,
    );
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`p${index}`, 'v']));
    expect(reportIssues(report({ parameters: many }))).toEqual([
      'results[0].parameters: must hold at most 20 names',
    ]);
  });

  it('accepts the Gherkin keyword of a step, and refuses any other', () => {
    expect(
      reportIssues(
        report({
          steps: [
            { action: 'Pay', status: 'passed', keyword: 'When' },
            { action: 'Each', status: 'passed', keyword: '*' },
          ],
        }),
      ),
    ).toEqual([]);
    expect(
      reportIssues(report({ steps: [{ action: 'Pay', status: 'passed', keyword: 'Soit' }] })),
    ).toEqual(['results[0].steps[0].keyword: is not a Gherkin keyword']);
  });

  it('refuses steps nested too deep, too many, blank or of an unknown status', () => {
    expect(reportIssues(report({ steps: chain(11) }))).toEqual([
      'results[0].steps[0].steps[0].steps[0].steps[0].steps[0].steps[0].steps[0].steps[0].steps[0].steps[0]: unrecognized keys steps',
    ]);
    const steps = Array.from({ length: 101 }, () => ({
      action: 'a',
      status: 'passed',
      steps: [{ action: 'b', status: 'passed' }],
    }));
    expect(reportIssues(report({ steps }))).toEqual([
      'results[0].steps: each result carries at most 200 steps across all levels',
    ]);
    expect(reportIssues(report({ steps: [{ action: ' ', status: 'timedOut' }] }))).toEqual([
      'results[0].steps[0].action: must have at least 1 characters',
      'results[0].steps[0].status: is not a status',
    ]);
  });

  it('refuses case fields repeated ignoring case, and parts over their limits', () => {
    expect(reportIssues(report({ case: { fields: { Priority: 'a', priority: 'b' } } }))).toEqual([
      'results[0].case.fields.priority: repeats another name once trimmed',
    ]);
    expect(reportIssues(report({ case: { tags: ['t'.repeat(81)] } }))).toEqual([
      'results[0].case.tags[0]: must have at most 80 characters',
    ]);
    expect(reportIssues(report({ case: { steps: [{ action: 'x', note: 'y' }] } }))).toEqual([
      'results[0].case.steps[0]: unrecognized keys note',
    ]);
  });

  it('accepts links within the contract and refuses those the server refuses', () => {
    expect(
      reportIssues(
        report({
          links: [
            { url: ' https://jira.example.com/browse/PRB-7 ', name: ' PRB-7 ' },
            { url: 'http://ci.example.com/12' },
          ],
        }),
      ),
    ).toEqual([]);
    expect(
      reportIssues(
        report({
          links: [
            { url: 'javascript:alert(1)' },
            { url: '/browse/PRB-7' },
            { url: `https://example.com/${'a'.repeat(2048)}` },
            { url: 'https://example.com', name: ' ' },
            { url: 'https://example.com', title: 'x' },
            { url: 'http:example.com' },
            { url: ' https:/ci.example.com/x' },
          ],
        }),
      ),
    ).toEqual([
      'results[0].links[0].url: must be an absolute http or https URL',
      'results[0].links[1].url: must be an absolute http or https URL',
      'results[0].links[2].url: must have at most 2048 characters',
      'results[0].links[3].name: must have at least 1 characters',
      'results[0].links[4]: unrecognized keys title',
      'results[0].links[5].url: must be an absolute http or https URL',
      'results[0].links[6].url: must be an absolute http or https URL',
    ]);
    const many = Array.from({ length: 21 }, (_, index) => ({ url: `https://e.io/${index}` }));
    expect(reportIssues(report({ links: many }))).toEqual([
      'results[0].links: must hold at most 20 items',
    ]);
  });

  it('checks the options of a report, assignFailedTo included', () => {
    const withOptions = (options: unknown) => ({ ...report(), options });
    expect(
      reportIssues(
        withOptions({ createMissingCases: false, close: true, assignFailedTo: [' Ana@x.io '] }),
      ),
    ).toEqual([]);
    expect(reportIssues(withOptions({ assign: ['a@x.io'] }))).toEqual([
      'options: unrecognized keys assign',
    ]);
    expect(reportIssues(withOptions({ assignFailedTo: [] }))).toEqual([
      'options.assignFailedTo: must hold at least 1 item',
    ]);
    expect(reportIssues(withOptions({ assignFailedTo: ['ana@x.io', 'ana', 7] }))).toEqual([
      'options.assignFailedTo[1]: is not an email',
      'options.assignFailedTo[2]: is not an email',
    ]);
    const many = Array.from({ length: 21 }, (_, index) => `m${index}@x.io`);
    expect(reportIssues(withOptions({ assignFailedTo: many }))).toEqual([
      'options.assignFailedTo: must hold at most 20 items',
    ]);
  });

  it('refuses a report over a per-report total, counted over every entry', () => {
    const tags = Array.from({ length: 50 }, (_, index) => `tag ${index}`);
    const results = Array.from({ length: 21 }, (_, index) => ({
      automationKey: `key ${index}`,
      status: 'passed',
      case: { tags },
    }));
    expect(reportIssues({ run: { name: 'Nightly' }, results })).toEqual([
      'results: a report carries at most 1000 case tag names',
    ]);
    expect(reportIssues({ run: { name: 'Nightly' }, results: results.slice(0, 20) })).toEqual([]);
  });

  it('refuses both forms of one run reference, and malformed configurations', () => {
    expect(
      reportIssues(report({}, { name: 'Nightly', environment: 'staging', environmentId: null })),
    ).toEqual([]);
    expect(
      reportIssues(
        report(
          {},
          {
            name: 'Nightly',
            milestone: 'M-1',
            milestoneId: '01J9Z3K4M5N6P7Q8R9S0T1V2W3',
            configurations: [
              { group: 'OS', name: 'Linux' },
              { group: 'OS', name: 'macOS' },
            ],
          },
        ),
      ),
    ).toEqual([
      'run.configurations: names a group twice',
      'run.milestone: not together with milestoneId',
    ]);
    // A report's run takes the plan by name only.
    expect(
      reportIssues(report({}, { name: 'Nightly', planUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2W3' })),
    ).toEqual(['run: unrecognized keys planUlid']);
  });
});

describe('createRunIssues', () => {
  it('checks the references of a run to create, planUlid and plan included', () => {
    expect(createRunIssues({ name: 'Nightly', plan: 'Smoke', automated: true })).toEqual([]);
    expect(
      createRunIssues({ name: 'Nightly', plan: 'Smoke', planUlid: '01J9Z3K4M5N6P7Q8R9S0T1V2W3' }),
    ).toEqual(['body.plan: not together with planUlid']);
    expect(createRunIssues({ name: 'Nightly', environment: 'e'.repeat(81) })).toEqual([
      'body.environment: must have at most 80 characters',
    ]);
  });
});

describe('reportIssues, contextParameters', () => {
  it('accepts the names of its parameters that are reporter context', () => {
    expect(
      reportIssues(
        report({
          parameters: { project: 'chromium', locale: 'es' },
          contextParameters: ['project'],
        }),
      ),
    ).toEqual([]);
  });

  it('refuses a context name that is not a key of parameters', () => {
    expect(
      reportIssues(report({ parameters: { locale: 'es' }, contextParameters: ['project'] })),
    ).toEqual(['results[0].contextParameters.project: must name a key of parameters']);
    expect(reportIssues(report({ contextParameters: ['project'] }))).toEqual([
      'results[0].contextParameters.project: must name a key of parameters',
    ]);
  });

  it('refuses more than 20 names, a repeated name, a name that is not text, and a value that is not a list', () => {
    const twenty = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`p${index}`, 'v']));
    expect(
      reportIssues(
        report({ parameters: twenty, contextParameters: [...Object.keys(twenty), 'p0'] }),
      ),
    ).toEqual([
      'results[0].contextParameters: must hold at most 20 names',
      'results[0].contextParameters.p0: repeats another name',
    ]);
    expect(reportIssues(report({ parameters: { a: '1' }, contextParameters: ['a', 'a'] }))).toEqual(
      ['results[0].contextParameters.a: repeats another name'],
    );
    expect(reportIssues(report({ parameters: { a: '1' }, contextParameters: [1] }))).toEqual([
      'results[0].contextParameters[0]: must be a string',
    ]);
    expect(reportIssues(report({ parameters: { a: '1' }, contextParameters: 'a' }))).toEqual([
      'results[0].contextParameters: must be a list of names',
    ]);
  });
});

describe('caseFieldWarnings', () => {
  it('skips the fields that are neither system fields nor known custom fields, ignoring case', () => {
    expect(
      caseFieldWarnings({ Priority: 'high', Sevrity: 'x', ' Browser ': 'y' }, ['browser']),
    ).toEqual(['Unknown field "Sevrity" was skipped']);
  });
});
