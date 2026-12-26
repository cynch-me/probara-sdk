import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BazelEventsError, readBazelEvents } from './events.js';
import { readBazelBuild } from './reports.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'probara-bazel-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const PASSES =
  '<testsuites><testsuite name="s"><testcase classname="Cart" name="pays"/></testsuite></testsuites>';
const FAILS = PASSES.replace(
  '/></testsuite>',
  '><failure message="broke"/></testcase></testsuite>',
);

interface AttemptOptions {
  attempt?: number;
  run?: number;
  shard?: number;
  status?: string;
  xml?: string;
  uri?: string;
  cached?: 'locally' | 'remotely';
}

let files = 0;
function testResult(label: string, options: AttemptOptions = {}) {
  const { attempt = 1, run = 1, shard = 1, status = 'PASSED', xml, cached } = options;
  let { uri } = options;
  if (xml !== undefined) {
    files += 1;
    const path = join(dir, `test-${files}.xml`);
    writeFileSync(path, xml);
    uri = pathToFileURL(path).href;
  }
  return {
    id: { testResult: { label, run, shard, attempt, configuration: { id: 'c1' } } },
    testResult: {
      status,
      testAttemptStart: '2026-07-01T10:00:00.000Z',
      testAttemptDuration: '1.500s',
      ...(cached === 'locally' ? { cachedLocally: true } : {}),
      ...(cached === 'remotely' ? { executionInfo: { cachedRemotely: true } } : {}),
      testActionOutput: [
        { name: 'test.log', uri: 'file:///log' },
        ...(uri === undefined ? [] : [{ name: 'test.xml', uri }]),
      ],
    },
  };
}
const testSummary = (label: string, overallStatus: string) => ({
  id: { testSummary: { label } },
  testSummary: { overallStatus },
});
const finished = (name = 'SUCCESS', code = 0) => ({
  id: { buildFinished: {} },
  finished: { exitCode: { name, code } },
});

const read = (events: readonly object[], text = events.map((e) => JSON.stringify(e)).join('\n')) =>
  readBazelBuild(readBazelEvents(Buffer.from(text)), { filePath: 'bep.json', cwd: dir });

describe('readBazelBuild', () => {
  it('names how Bazel ended a target without a test.xml, for the status mapping', async () => {
    const { results } = await read([
      testResult('//shop:slow_test', { status: 'TIMEOUT' }),
      testSummary('//shop:slow_test', 'TIMEOUT'),
      testResult('//shop:cart_test', { status: 'FAILED' }),
      testSummary('//shop:cart_test', 'FAILED'),
      finished('TESTS_FAILED', 3),
    ]);
    expect(results.map(({ status, nativeStatus }) => [status, nativeStatus])).toEqual([
      ['failed', 'timeout'],
      ['failed', undefined],
    ]);
  });

  it('reads the test.xml of a target, whose label is the file of the tests without one', async () => {
    const { results, outsideFailures } = await read([
      testResult('//shop:cart_test', { xml: PASSES }),
      testSummary('//shop:cart_test', 'PASSED'),
      finished(),
    ]);
    expect(results).toMatchObject([
      {
        identity: { file: 'shop:cart_test', titlePath: ['Cart', 'pays'] },
        status: 'passed',
        startedAt: '2026-07-01T10:00:00.000Z',
      },
    ]);
    expect(outsideFailures).toEqual([]);
  });

  it('reports each attempt of a flaky target, and counts the last one', async () => {
    const { results, finals, outsideFailures } = await read([
      testResult('//shop:cart_test', { xml: FAILS, status: 'FAILED' }),
      testResult('//shop:cart_test', { xml: PASSES, attempt: 2 }),
      testSummary('//shop:cart_test', 'FLAKY'),
      finished(),
    ]);
    expect(results.map(({ status, attempt }) => [status, attempt])).toEqual([
      ['failed', 1],
      ['passed', 2],
    ]);
    expect(finals.map(({ status }) => status)).toEqual(['passed']);
    expect(outsideFailures).toEqual([]);
  });

  it('counts every shard and every run', async () => {
    const { finals } = await read([
      testResult('//shop:cart_test', { xml: FAILS, status: 'FAILED', shard: 1 }),
      testResult('//shop:cart_test', { xml: PASSES, shard: 2 }),
      testResult('//shop:cart_test', { xml: PASSES, run: 2 }),
      testSummary('//shop:cart_test', 'FAILED'),
      finished('TESTS_FAILED', 3),
    ]);
    expect(finals.map(({ status }) => status)).toEqual(['failed', 'passed', 'passed']);
  });

  it.each(['locally', 'remotely'] as const)(
    'does not report a target cached %s',
    async (cached) => {
      const { results, notes } = await read([
        testResult('//shop:cart_test', { xml: PASSES, cached }),
        finished(),
      ]);
      expect(results).toEqual([]);
      expect(notes).toEqual([
        'bep.json: 1 target comes from the cache and did not run: not reported',
      ]);
    },
  );

  it('reports a target whose test.xml is not here as one test that quarantine cannot excuse', async () => {
    const { results, outsideFailures, warnings } = await read([
      testResult('//shop:cart_test', { uri: 'bytestream://cache/1/2', status: 'FAILED' }),
      testSummary('//shop:cart_test', 'FAILED'),
      finished('TESTS_FAILED', 3),
    ]);
    expect(results).toMatchObject([
      { identity: { file: 'shop:cart_test', titlePath: ['//shop:cart_test'] }, status: 'failed' },
    ]);
    expect(outsideFailures).toHaveLength(1);
    expect(warnings[0]).toContain('--remote_download_regex=.*/test.xml');
  });

  it.each<[string, () => object[], string]>([
    [
      'a target that did not build',
      () => [testSummary('//shop:cart_test', 'FAILED_TO_BUILD'), finished('BUILD_FAILURE', 1)],
      '//shop:cart_test ended FAILED_TO_BUILD',
    ],
    [
      'a build error',
      () => [
        {
          id: { targetCompleted: { label: '//shop:app' } },
          aborted: { reason: 'ANALYSIS_FAILURE', description: 'no such package' },
        },
        finished('PARSING_FAILURE', 1),
      ],
      '//shop:app was aborted: ANALYSIS_FAILURE (no such package)',
    ],
    [
      'a target that failed while its tests passed',
      () => [
        testResult('//shop:cart_test', { xml: PASSES, status: 'FAILED' }),
        testSummary('//shop:cart_test', 'FAILED'),
        finished('TESTS_FAILED', 3),
      ],
      '//shop:cart_test ended FAILED although none of its tests failed',
    ],
    [
      'a build that never finished',
      () => [testResult('//shop:cart_test', { xml: PASSES })],
      'the build events stop before the end of the build',
    ],
  ])('says %s failed outside the tests', async (_what, events, line) => {
    const { outsideFailures } = await read(events());
    expect(outsideFailures.join('\n')).toContain(line);
  });

  it('reads the events before a cut line, and says the file is cut', async () => {
    const events = [testResult('//shop:cart_test', { xml: PASSES }), finished()];
    const text = events.map((event) => JSON.stringify(event)).join('\n');
    const { results, outsideFailures } = await read([], text.slice(0, -5));
    expect(results).toHaveLength(1);
    expect(outsideFailures).toHaveLength(1);
  });

  it('refuses a file that is not a build event file', () => {
    expect(() => readBazelEvents(Buffer.from('<testsuites/>'))).toThrow(BazelEventsError);
    expect(() => readBazelEvents(Buffer.from(''))).toThrow(BazelEventsError);
  });
});

/** Protocol buffer wire format, enough for the events below. */
function varint(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 127) {
    bytes.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  return [...bytes, rest];
}
const number = (field: number, value: number) => [...varint(field * 8), ...varint(value)];
const bytes = (field: number, value: string | readonly number[]) => {
  const content = typeof value === 'string' ? [...Buffer.from(value)] : value;
  return [...varint(field * 8 + 2), ...varint(content.length), ...content];
};

describe('readBazelEvents of --build_event_binary_file', () => {
  it('reads the same events as the JSON file', async () => {
    writeFileSync(join(dir, 'test.xml'), FAILS);
    const uri = pathToFileURL(join(dir, 'test.xml')).href;
    // The field numbers of build_event_stream.proto.
    const events = [
      [
        ...bytes(
          1,
          bytes(8, [
            ...bytes(1, '//shop:cart_test'),
            ...number(2, 1),
            ...number(3, 1),
            ...number(4, 1),
          ]),
        ),
        ...bytes(10, [...bytes(2, [...bytes(1, 'test.xml'), ...bytes(2, uri)]), ...number(5, 4)]),
      ],
      [
        ...bytes(1, bytes(9, [])),
        ...bytes(14, bytes(3, [...bytes(1, 'TESTS_FAILED'), ...number(2, 3)])),
      ],
    ];
    const file = Uint8Array.from(events.flatMap((event) => [...varint(event.length), ...event]));
    const build = readBazelEvents(file);
    expect(build).toMatchObject({ finished: { name: 'TESTS_FAILED', code: 3 }, cut: false });
    const { results } = await readBazelBuild(build, { filePath: 'bep.bin', cwd: dir });
    expect(results).toMatchObject([{ identity: { file: 'shop:cart_test' }, status: 'failed' }]);
    expect(readBazelEvents(file.slice(0, -3)).cut).toBe(true);
  });
});
