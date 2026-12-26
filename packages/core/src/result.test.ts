import { describe, expect, it } from 'vitest';
import type { ReportResultEntry } from './api.js';
import { fanOutByCase, toReportEntry, type TestResultInput } from './result.js';

const loginIdentity = {
  file: 'e2e/login.spec.ts',
  titlePath: ['Login', 'logs in'],
  parameters: { browser: 'chromium' },
};

function entryOf(input: TestResultInput): ReportResultEntry {
  return toReportEntry(input).entry;
}

describe('toReportEntry', () => {
  it('derives the key, title and suite path from the test identity', () => {
    expect(toReportEntry({ identity: loginIdentity, status: 'passed' })).toEqual({
      entry: {
        automationKey: 'e2e/login.spec.ts > Login > logs in',
        title: 'logs in',
        suitePath: ['e2e/login.spec.ts', 'Login'],
        parameters: { browser: 'chromium' },
        contextParameters: ['browser'],
        status: 'passed',
        file: 'e2e/login.spec.ts',
      },
      warnings: [],
    });
    expect(entryOf({ identity: { titlePath: ['works'] }, status: 'failed' })).toEqual({
      automationKey: 'works',
      title: 'works',
      status: 'failed',
    });
  });

  it('sends the identity parameters with the result, and keeps them out of the key', () => {
    const { entry, warnings } = toReportEntry({
      identity: {
        file: 'e2e/cart.spec.ts',
        titlePath: ['Cart', 'empties'],
        parameters: { project: 'chromium', retries: 2 },
      },
      status: 'passed',
      parameters: { locale: 'es', project: 'firefox' },
    });
    expect(entry.automationKey).toBe('e2e/cart.spec.ts > Cart > empties');
    expect(entry.title).toBe('empties');
    expect(entry.parameters).toEqual({ locale: 'es', project: 'chromium', retries: '2' });
    expect(warnings).toEqual([]);
  });

  it('lists the identity parameters as context: shown on the result, never a parameter of a new case', () => {
    const { entry, warnings } = toReportEntry({
      identity: {
        file: 'e2e/cart.spec.ts',
        titlePath: ['Cart', 'empties'],
        parameters: { project: 'chromium' },
      },
      status: 'passed',
      parameters: { locale: 'es' },
    });
    expect(entry.parameters).toEqual({ locale: 'es', project: 'chromium' });
    expect(entry.contextParameters).toEqual(['project']);
    expect(warnings).toEqual([]);
  });

  it('keeps the parameters a test sets as data: none is listed as context', () => {
    expect(
      entryOf({
        identity: { titlePath: ['works'] },
        status: 'passed',
        parameters: { locale: 'es' },
      }),
    ).toEqual({
      automationKey: 'works',
      title: 'works',
      status: 'passed',
      parameters: { locale: 'es' },
    });
  });

  it('lets the identity win a shared name, and lists that name as context', () => {
    const { entry } = toReportEntry({
      identity: { titlePath: ['works'], parameters: { project: 'chromium' } },
      status: 'passed',
      parameters: { project: 'firefox', locale: 'es' },
    });
    expect(entry.parameters).toEqual({ project: 'chromium', locale: 'es' });
    expect(entry.contextParameters).toEqual(['project']);
  });

  it('lists only the context names that the 20-parameter limit keeps', () => {
    const own = Object.fromEntries(Array.from({ length: 19 }, (_, index) => [`p${index}`, 'v']));
    const { entry, warnings } = toReportEntry({
      identity: { titlePath: ['works'], parameters: { a: 'x', b: 'y' } },
      status: 'passed',
      parameters: own,
    });
    expect(Object.keys(entry.parameters ?? {})).toHaveLength(20);
    expect(entry.contextParameters).toEqual(['a']);
    expect(warnings).toEqual(['Dropped the parameters beyond the first 20 of a result']);
  });

  it('makes the file of the key and the suite path relative to the root directory', () => {
    const entry = toReportEntry(
      { identity: { file: '/ci/repo/e2e/cart.spec.ts', titlePath: ['empties'] }, status: 'passed' },
      { rootDir: '/ci/repo' },
    ).entry;
    expect(entry.automationKey).toBe('e2e/cart.spec.ts > empties');
    expect(entry.suitePath).toEqual(['e2e/cart.spec.ts']);
  });

  it('accepts every contract status and rejects any other with a TypeError', () => {
    for (const status of ['passed', 'failed', 'skipped', 'blocked'] as const) {
      expect(entryOf({ identity: loginIdentity, status }).status).toBe(status);
    }
    const unknown = { identity: loginIdentity, status: 'timedOut' } as unknown as TestResultInput;
    expect(() => toReportEntry(unknown)).toThrow(TypeError);
    expect(() => toReportEntry(unknown)).toThrow('Unknown result status "timedOut"');
  });

  describe('what stability reads', () => {
    const of = (input: Partial<TestResultInput>) =>
      entryOf({ identity: loginIdentity, status: 'failed', ...input });

    it('sends the message and the type of the error of a failure, only of a failure', () => {
      expect(
        of({ error: { message: "\u001b[31mTypeError: Cannot read 'id'\u001b[0m", stack: 'at x' } })
          .error,
      ).toEqual({ message: "TypeError: Cannot read 'id'", type: 'TypeError', timedOut: false });
      expect(of({ error: 'boom' }).error).toEqual({ message: 'boom', timedOut: false });
      expect(of({ error: { stack: 'AssertionError: no\n    at a.ts:1:2' } }).error).toEqual({
        message: 'AssertionError: no',
        type: 'AssertionError',
        timedOut: false,
      });
      expect(of({ error: [{ message: 'first' }, 'second'] }).error?.message).toBe('first');
      expect(of({ status: 'passed', error: 'boom' })).not.toHaveProperty('error');
      expect(of({})).not.toHaveProperty('error');
      expect(of({ error: 'x'.repeat(5000) }).error?.message.length).toBe(4000);
    });

    it.each([
      'Test timeout of 30000ms exceeded.',
      'Test timed out in 5000ms.',
      'thrown: "Exceeded timeout of 5000 ms for a test.',
      'function timed out, ensure the promise resolves within 5000 milliseconds',
      'Timeout of 2000ms exceeded.',
    ])('knows a timeout from the message %j', (message) => {
      expect(of({ error: { message } }).error?.timedOut).toBe(true);
    });

    it('takes the word of the adapter on a timeout', () => {
      expect(of({ error: 'boom', timedOut: true }).error?.timedOut).toBe(true);
    });

    it('sends the attempt and why the test was repeated', () => {
      expect(of({ attempt: 3, repeat: 'new_test' })).toMatchObject({
        attempt: 3,
        repeat: 'new_test',
      });
      const { entry, warnings } = toReportEntry({
        identity: loginIdentity,
        status: 'passed',
        attempt: 0,
      });
      expect(entry).not.toHaveProperty('attempt');
      expect(warnings).toEqual(['Ignored an attempt that is not an integer from 1 to 1000']);
    });

    it('sends the file relative to the repository, with its owners', () => {
      const context = {
        rootDir: '/ci/repo/apps/web',
        repositoryRoot: '/ci/repo',
        ownersOf: (file: string) => (file.startsWith('apps/web/') ? ['@acme/web'] : []),
      };
      const inRepository = toReportEntry({ identity: loginIdentity, status: 'passed' }, context);
      expect(inRepository.entry.file).toBe('apps/web/e2e/login.spec.ts');
      expect(inRepository.entry.owners).toEqual(['@acme/web']);
      expect(inRepository.entry.automationKey).toBe('e2e/login.spec.ts > Login > logs in');

      const own = { identity: { titlePath: ['adds'] }, status: 'passed' as const };
      const named = toReportEntry({ ...own, file: '/ci/repo/src/a.test.ts' }, context).entry;
      expect(named).toMatchObject({ file: 'src/a.test.ts', automationKey: 'adds' });
      expect(named).not.toHaveProperty('owners');
      expect(toReportEntry({ ...own, file: '/tmp/a.test.ts' }, context).entry).not.toHaveProperty(
        'file',
      );
    });
  });

  it('looks up the owners by ownersPath, which is never sent', () => {
    const { entry } = toReportEntry(
      {
        identity: { file: 'cart:cart_test', titlePath: ['pays'] },
        status: 'passed',
        ownersPath: 'cart/cart_test',
      },
      {
        rootDir: '/ci/repo/shop',
        repositoryRoot: '/ci/repo',
        ownersOf: (file: string) =>
          file === 'shop/cart/cart_test' ? ['@acme/cart'] : ['@acme/all'],
      },
    );
    expect(entry).toMatchObject({
      automationKey: 'cart:cart_test > pays',
      file: 'shop/cart:cart_test',
      owners: ['@acme/cart'],
    });
    expect(entry).not.toHaveProperty('ownersPath');
  });

  describe('automationKey override', () => {
    it('is normalized and replaces the built key', () => {
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'passed',
          automationKey: '  custom\u0000\tkey ',
        }).automationKey,
      ).toBe('custom key');
    });

    it('is truncated with a hash when too long', () => {
      const key = entryOf({
        identity: loginIdentity,
        status: 'passed',
        automationKey: 'z'.repeat(1500),
      }).automationKey;
      expect(key).toHaveLength(1024);
      expect(key).toMatch(/^z{1006} #[0-9a-f]{16}$/);
    });

    it('falls back to the built key with a warning when it is blank', () => {
      const { entry, warnings } = toReportEntry({
        identity: loginIdentity,
        status: 'passed',
        automationKey: ' \u0007 ',
      });
      expect(entry.automationKey).toBe('e2e/login.spec.ts > Login > logs in');
      expect(warnings).toEqual(['Ignored a blank automationKey; used the key built from the test']);
    });
  });

  describe('caseDisplayId', () => {
    it('is trimmed', () => {
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', caseDisplayId: ' PRB-12 ' }),
      ).toMatchObject({ caseDisplayId: 'PRB-12' });
    });

    it('is dropped with a warning when blank or longer than 64', () => {
      const blank = toReportEntry({
        identity: loginIdentity,
        status: 'passed',
        caseDisplayId: '  ',
      });
      expect(blank.entry).not.toHaveProperty('caseDisplayId');
      expect(blank.warnings).toEqual(['Ignored a blank caseDisplayId']);

      const long = toReportEntry({
        identity: loginIdentity,
        status: 'passed',
        caseDisplayId: `PRB-${'1'.repeat(61)}`,
      });
      expect(long.entry).not.toHaveProperty('caseDisplayId');
      expect(long.warnings).toEqual(['Ignored a caseDisplayId longer than 64 characters']);
    });
  });

  describe('caseDisplayIds', () => {
    it('links the one case of a list like caseDisplayId', () => {
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', caseDisplayIds: [' PRB-3 '] }),
      ).toMatchObject({ caseDisplayId: 'PRB-3' });
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'passed',
          caseDisplayId: 'PRB-4',
          caseDisplayIds: ['PRB-4'],
        }),
      ).toMatchObject({ caseDisplayId: 'PRB-4' });
    });

    it('rejects an input that links several cases with a TypeError: fanOutByCase splits it', () => {
      const input: TestResultInput = {
        identity: loginIdentity,
        status: 'passed',
        caseDisplayId: 'PRB-1',
        caseDisplayIds: ['PRB-2'],
      };
      expect(() => toReportEntry(input)).toThrow(TypeError);
      expect(() => toReportEntry(input)).toThrow('links 2 cases');
      expect(fanOutByCase(input).map((one) => entryOf(one).caseDisplayId)).toEqual([
        'PRB-1',
        'PRB-2',
      ]);
    });

    it('ignores a caseDisplayIds that is not a list, with a warning, instead of splitting a string', () => {
      const conversion = toReportEntry({
        identity: loginIdentity,
        status: 'passed',
        caseDisplayId: 'PRB-4',
        caseDisplayIds: 'PRB-12' as unknown as string[],
      });
      expect(conversion.entry.caseDisplayId).toBe('PRB-4');
      expect(conversion.warnings).toEqual(['Ignored a caseDisplayIds that is not a list']);
    });

    it('ignores the items of caseDisplayIds that are not strings, with a warning', () => {
      const conversion = toReportEntry({
        identity: loginIdentity,
        status: 'passed',
        caseDisplayIds: [42, 'PRB-5', null] as unknown as string[],
      });
      expect(conversion.entry.caseDisplayId).toBe('PRB-5');
      expect(conversion.warnings).toEqual(['Ignored caseDisplayIds items that are not strings']);
    });
  });

  describe('title', () => {
    it('is normalized and truncated to 400 with an ellipsis', () => {
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', title: ' Custom \n title ' }).title,
      ).toBe('Custom title');
      const title = entryOf({
        identity: loginIdentity,
        status: 'passed',
        title: 't'.repeat(401),
      }).title;
      expect(title).toBe(`${'t'.repeat(399)}…`);
    });

    it('is omitted when the given title is blank', () => {
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', title: ' \t ' }),
      ).not.toHaveProperty('title');
    });
  });

  describe('suitePath', () => {
    it('normalizes the given segments, truncates them to 255 and drops empty ones', () => {
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'passed',
          suitePath: [' Checkout ', '', 'Card\tpayments', 's'.repeat(300)],
        }).suitePath,
      ).toEqual(['Checkout', 'Card payments', `${'s'.repeat(254)}…`]);
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', suitePath: [' '] }),
      ).not.toHaveProperty('suitePath');
    });

    it('merges the levels beyond 10 into the 10th', () => {
      const levels = Array.from({ length: 30 }, (_, index) => `L${index + 1}`);
      const suitePath = entryOf({
        identity: loginIdentity,
        status: 'passed',
        suitePath: levels,
      }).suitePath;
      expect(suitePath).toHaveLength(10);
      expect(suitePath?.slice(0, 9)).toEqual(levels.slice(0, 9));
      expect(suitePath?.[9]).toBe(levels.slice(9).join(' > '));
    });

    it('truncates a merged 10th level to 255', () => {
      const levels = Array.from({ length: 12 }, () => 'n'.repeat(200));
      const suitePath = entryOf({
        identity: loginIdentity,
        status: 'passed',
        suitePath: levels,
      }).suitePath;
      expect(suitePath?.[9]).toBe(`${'n'.repeat(200)} > ${'n'.repeat(51)}…`);
    });
  });

  it('rounds durationMs, clamps it at 0, and drops a non-finite one with a warning', () => {
    expect(
      entryOf({ identity: loginIdentity, status: 'passed', durationMs: 12.6 }).durationMs,
    ).toBe(13);
    expect(entryOf({ identity: loginIdentity, status: 'passed', durationMs: -5 }).durationMs).toBe(
      0,
    );
    const nan = toReportEntry({
      identity: loginIdentity,
      status: 'passed',
      durationMs: Number.NaN,
    });
    expect(nan.entry).not.toHaveProperty('durationMs');
    expect(nan.warnings).toEqual(['Ignored a durationMs that is not a finite number']);
  });

  describe('executedAt', () => {
    it('is the start time as an ISO timestamp with an offset', () => {
      const at = '2026-09-29T15:00:00.000Z';
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', startedAt: new Date(at) }).executedAt,
      ).toBe(at);
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', startedAt: Date.parse(at) })
          .executedAt,
      ).toBe(at);
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'passed',
          startedAt: '2026-09-29T10:00:00-05:00',
        }).executedAt,
      ).toBe(at);
    });

    it('is omitted with a warning when the start time is not a valid date', () => {
      for (const startedAt of ['not a date', 8.64e15, new Date(Number.NaN)]) {
        const { entry, warnings } = toReportEntry({
          identity: loginIdentity,
          status: 'passed',
          startedAt,
        });
        expect(entry).not.toHaveProperty('executedAt');
        expect(warnings).toEqual(['Ignored a startedAt that is not a valid date']);
      }
    });
  });

  describe('notes', () => {
    it('start with the comment, before the error and the notes', () => {
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'failed',
          comment: '\u001b[1mChecked by hand\u001b[22m\r\non staging',
          error: 'Expected 1',
          notes: 'retry 2',
        }).notes,
      ).toBe('Checked by hand\non staging\n\nExpected 1\n\nretry 2');
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', comment: 'Smoke only' }).notes,
      ).toBe('Smoke only');
      expect(
        entryOf({ identity: loginIdentity, status: 'passed', comment: ' \n ' }),
      ).not.toHaveProperty('notes');
    });

    it('hold the error message without ANSI codes', () => {
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'failed',
          error: '\u001b[31mExpected 1\u001b[39m',
        }).notes,
      ).toBe('Expected 1');
    });

    it('add the stack after the message unless the stack already carries it', () => {
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'failed',
          error: { message: 'boom', stack: 'Error: boom\n    at run (a.ts:1:1)' },
        }).notes,
      ).toBe('Error: boom\n    at run (a.ts:1:1)');
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'failed',
          error: { message: 'Expected 1', stack: '    at run (a.ts:1:1)' },
          notes: 'retry 2\r\nof 3',
        }).notes,
      ).toBe('Expected 1\n\n    at run (a.ts:1:1)\n\nretry 2\nof 3');
    });

    it('hold every error of a list in order, each one like a single error', () => {
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'failed',
          error: [
            { message: 'boom', stack: 'Error: boom\n    at run (a.ts:1:1)' },
            '\u001b[31mafterEach failed\u001b[39m',
            { message: 'Expected 1', stack: '    at check (b.ts:2:2)' },
          ],
          notes: 'retry 1',
        }).notes,
      ).toBe(
        'Error: boom\n    at run (a.ts:1:1)\n\nafterEach failed\n\nExpected 1\n\n    at check (b.ts:2:2)\n\nretry 1',
      );
    });

    it('are omitted for an empty list of errors', () => {
      expect(entryOf({ identity: loginIdentity, status: 'failed', error: [] })).not.toHaveProperty(
        'notes',
      );
    });

    it('are truncated to 4000 with a marker', () => {
      const notes = entryOf({
        identity: loginIdentity,
        status: 'failed',
        error: 'e'.repeat(5000),
      }).notes;
      expect(notes).toHaveLength(4000);
      expect(notes?.endsWith('e\n…[truncated]')).toBe(true);
    });

    it('are omitted when there is no text', () => {
      expect(
        entryOf({
          identity: loginIdentity,
          status: 'failed',
          error: { message: '\u001b[0m' },
          notes: ' ',
        }),
      ).not.toHaveProperty('notes');
    });

    it('treat error: null (untyped adapters) as no error', () => {
      const input = { identity: loginIdentity, status: 'passed', error: null };
      expect(entryOf(input as unknown as TestResultInput)).not.toHaveProperty('notes');
      expect(entryOf({ ...input, notes: 'flaky' } as unknown as TestResultInput).notes).toBe(
        'flaky',
      );
    });
  });

  it('replaces lone surrogates with U+FFFD in every text field', () => {
    const lone = '\ud800';
    const entry = entryOf({
      identity: {
        file: `e2e/${lone}.spec.ts`,
        titlePath: [`Suite ${lone}`, `test ${lone}`],
        parameters: { [`p${lone}`]: `v${lone}` },
      },
      status: 'failed',
      caseDisplayId: `PRB-${lone}`,
      title: `title ${lone}`,
      error: { message: `boom ${lone}`, stack: `at ${lone}` },
      notes: `note \udfff`,
    });
    // JSON.stringify escapes a lone surrogate as \udXXX; a well-formed entry has none.
    expect(JSON.stringify(entry)).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
    expect(entry.caseDisplayId).toBe('PRB-\ufffd');
    expect(entry.title).toBe('title \ufffd');
    expect(entry.suitePath).toEqual(['e2e/\ufffd.spec.ts', 'Suite \ufffd']);
    expect(entry.notes).toBe('boom \ufffd\n\nat \ufffd\n\nnote \ufffd');

    const override = entryOf({
      identity: loginIdentity,
      status: 'passed',
      automationKey: `key ${lone}`,
    });
    expect(override.automationKey).toBe('key \ufffd');
  });
});

// Every limit of a report entry: the server rejects the whole batch when one entry breaks one.
function expectWithinContract(entry: ReportResultEntry): void {
  const allowed = [
    'caseDisplayId',
    'automationKey',
    'title',
    'suitePath',
    'status',
    'durationMs',
    'notes',
    'executedAt',
    'parameters',
    'contextParameters',
    'error',
    'file',
  ];
  for (const key of Object.keys(entry)) expect(allowed).toContain(key);
  const wellFormed = (text: string): void => {
    expect(() => encodeURIComponent(text)).not.toThrow();
  };

  expect(entry.caseDisplayId ?? entry.automationKey).toBeDefined();
  if (entry.automationKey !== undefined) {
    expect(entry.automationKey.trim()).toBe(entry.automationKey);
    expect(entry.automationKey.length).toBeGreaterThanOrEqual(1);
    expect(entry.automationKey.length).toBeLessThanOrEqual(1024);
    // eslint-disable-next-line no-control-regex -- the control characters the server refuses
    expect(entry.automationKey).not.toMatch(/[\u0000-\u001f\u007f]/);
    wellFormed(entry.automationKey);
  }
  if (entry.caseDisplayId !== undefined) {
    expect(entry.caseDisplayId.trim()).toBe(entry.caseDisplayId);
    expect(entry.caseDisplayId.length).toBeGreaterThanOrEqual(1);
    expect(entry.caseDisplayId.length).toBeLessThanOrEqual(64);
  }
  if (entry.title !== undefined) {
    expect(entry.title.trim()).toBe(entry.title);
    expect(entry.title.length).toBeGreaterThanOrEqual(1);
    expect(entry.title.length).toBeLessThanOrEqual(400);
    wellFormed(entry.title);
  }
  if (entry.suitePath !== undefined) {
    expect(entry.suitePath.length).toBeLessThanOrEqual(10);
    for (const segment of entry.suitePath) {
      expect(segment.trim()).toBe(segment);
      expect(segment.length).toBeGreaterThanOrEqual(1);
      expect(segment.length).toBeLessThanOrEqual(255);
      wellFormed(segment);
    }
  }
  if (entry.notes !== undefined) {
    expect(entry.notes.length).toBeLessThanOrEqual(4000);
    wellFormed(entry.notes);
  }
  if (entry.contextParameters !== undefined) {
    expect(entry.contextParameters.length).toBeLessThanOrEqual(20);
    for (const name of entry.contextParameters) {
      expect(Object.keys(entry.parameters ?? {})).toContain(name);
    }
  }
  if (entry.parameters !== undefined) {
    const names = Object.keys(entry.parameters);
    expect(names.length).toBeGreaterThanOrEqual(1);
    expect(names.length).toBeLessThanOrEqual(20);
    for (const [name, value] of Object.entries(entry.parameters)) {
      expect(name.length).toBeLessThanOrEqual(100);
      expect(value.length).toBeLessThanOrEqual(500);
    }
  }
  if (entry.durationMs !== undefined) {
    expect(Number.isInteger(entry.durationMs)).toBe(true);
    expect(entry.durationMs).toBeGreaterThanOrEqual(0);
  }
  if (entry.executedAt !== undefined) {
    expect(entry.executedAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
    );
  }
}

describe('toReportEntry with pathological input', () => {
  it('keeps an entry of huge strings, deep paths, control characters and ANSI within the contract', () => {
    const { entry, warnings } = toReportEntry(
      {
        identity: {
          file: `/repo/${'dir/'.repeat(500)}x.spec.ts`,
          titlePath: Array.from(
            { length: 30 },
            (_, index) => `\u001b[31mLevel\u0000\u009b ${index}\u007f${'y'.repeat(300)}`,
          ),
          parameters: { ['p\n'.repeat(100)]: 'v'.repeat(2000), flag: true },
        },
        status: 'failed',
        caseDisplayId: 'x'.repeat(100),
        durationMs: Number.NaN,
        startedAt: 'garbage',
        error: { message: `\u001b[31m${'m'.repeat(5000)}`, stack: '\u{1f600}'.repeat(3000) },
        notes: '\r\n'.repeat(100),
      },
      { rootDir: '/repo' },
    );

    expectWithinContract(entry);
    expect(entry.suitePath).toHaveLength(10);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('keeps an entry made of surrogate pairs and non-finite numbers within the contract', () => {
    const { entry } = toReportEntry({
      identity: { titlePath: ['\u{1f600}'.repeat(700), '\u{1f680}'.repeat(700)] },
      status: 'skipped',
      automationKey: `${'\u0000'.repeat(10)}${'\u{1f600}'.repeat(600)}`,
      caseDisplayId: '  ',
      title: '\u{1f600}'.repeat(300),
      suitePath: [
        '\u{1f600}'.repeat(200),
        ...Array.from({ length: 20 }, () => '\u{1f680}'.repeat(50)),
      ],
      durationMs: Number.NEGATIVE_INFINITY,
      startedAt: 8.64e15,
      error: 'e'.repeat(10000),
    });

    expectWithinContract(entry);
    expect(entry.automationKey?.length).toBeLessThanOrEqual(1024);
  });
});

describe('fanOutByCase', () => {
  const attachments = [{ name: 'log', contentType: 'text/plain', body: 'boom' }];

  it('splits a result into one per linked case: caseDisplayId first, then the list, once each', () => {
    const input: TestResultInput = {
      identity: loginIdentity,
      status: 'failed',
      notes: 'boom',
      durationMs: 12,
      attachments,
      caseDisplayId: 'PRB-2',
      caseDisplayIds: ['PRB-1', ' PRB-2 ', 'PRB-3', 'PRB-1'],
    };
    const results = fanOutByCase(input);

    expect(results.map((result) => result.caseDisplayId)).toEqual(['PRB-2', 'PRB-1', 'PRB-3']);
    for (const result of results) {
      expect(result).not.toHaveProperty('caseDisplayIds');
      expect(result).toMatchObject({ status: 'failed', notes: 'boom', durationMs: 12 });
      // Every case gets the same files.
      expect(result.attachments).toBe(attachments);
    }
    expect(new Set(results.map((result) => entryOf(result).automationKey)).size).toBe(1);
  });

  it('ignores blank ids of the list', () => {
    expect(
      fanOutByCase({
        identity: loginIdentity,
        status: 'passed',
        caseDisplayIds: ['', 'PRB-5', '  '],
      }).map((result) => result.caseDisplayId),
    ).toEqual(['PRB-5']);
  });

  it('keeps a result without a case, or with a single one, as one result', () => {
    const plain: TestResultInput = { identity: loginIdentity, status: 'passed' };
    expect(fanOutByCase(plain)).toEqual([plain]);
    expect(fanOutByCase({ ...plain, caseDisplayIds: [] })).toEqual([plain]);
    expect(fanOutByCase({ ...plain, caseDisplayIds: [' '] })).toEqual([plain]);
    expect(fanOutByCase({ ...plain, caseDisplayId: 'PRB-7' })).toEqual([
      { ...plain, caseDisplayId: 'PRB-7' },
    ]);
    // A blank caseDisplayId stays, so toReportEntry warns about it as before.
    expect(fanOutByCase({ ...plain, caseDisplayId: ' ' })).toEqual([
      { ...plain, caseDisplayId: ' ' },
    ]);
  });

  it('ignores a caseDisplayIds string and items that are not strings, telling why in warnings', () => {
    const plain: TestResultInput = { identity: loginIdentity, status: 'passed' };
    const warnings: string[] = [];
    expect(
      fanOutByCase(
        { ...plain, caseDisplayId: 'PRB-7', caseDisplayIds: 'PRB-12' as unknown as string[] },
        warnings,
      ),
    ).toEqual([{ ...plain, caseDisplayId: 'PRB-7' }]);
    expect(
      fanOutByCase(
        {
          ...plain,
          caseDisplayIds: [7, 'PRB-8', { id: 'PRB-9' }, 'PRB-10'] as unknown as string[],
        },
        warnings,
      ).map((result) => result.caseDisplayId),
    ).toEqual(['PRB-8', 'PRB-10']);
    expect(warnings).toEqual([
      'Ignored a caseDisplayIds that is not a list',
      'Ignored caseDisplayIds items that are not strings',
    ]);
  });
});
