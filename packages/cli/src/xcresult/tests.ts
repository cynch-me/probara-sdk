/**
 * The tests of an Xcode result bundle, from the JSON of
 * `xcrun xcresulttool get test-results tests` (Xcode 16 or later).
 */
import {
  fanOutByCase,
  extractTitlePathCaseIds,
  nativeStatusField,
  type ResultStatus,
  type TestResultInput,
} from '@probara/core';

type Json = Readonly<Record<string, unknown>>;

interface Node {
  type: string;
  name: string;
  result?: string;
  durationMs?: number;
  file?: string;
  children: Node[];
}

export class XcresultError extends Error {
  override readonly name = 'XcresultError';
}

export interface XcresultReading {
  results: TestResultInput[];
  finals: TestResultInput[];
  outsideFailures: string[];
  outsideResults: ReadonlySet<TestResultInput>;
  warnings: string[];
}

const BUNDLES: ReadonlySet<string> = new Set(['Unit test bundle', 'UI test bundle']);
const SUITE = 'Test Suite';
const TEST_CASE = 'Test Case';
const REPETITION = 'Repetition';
const FAILURE = 'Failure Message';
const SKIP = 'Skip Message';
/** Nodes that split a test by where it ran, and the parameter that tells them apart. */
const PLACES: Readonly<Record<string, string>> = {
  Device: 'device',
  'Test Plan Configuration': 'configuration',
};
/** The suite Xcode puts what failed outside any test in, such as a crash before the first one. */
const SYSTEM_FAILURES = 'System Failures';

function recordOf(value: unknown): Json | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

/** `1m 3s`, `0,0012s` or `2s` in ms. */
function durationOf(text: unknown): number | undefined {
  if (typeof text !== 'string') return undefined;
  const parts = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(ms|d|h|m|s)/g)];
  if (parts.length === 0) return undefined;
  const units: Readonly<Record<string, number>> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return Math.round(
    parts.reduce(
      (sum, [, amount = '0', unit = 's']) =>
        sum + Number(amount.replace(',', '.')) * (units[unit] ?? 0),
      0,
    ),
  );
}

function nodeOf(value: unknown): Node | undefined {
  const node = recordOf(value);
  if (node === undefined || typeof node.nodeType !== 'string') return undefined;
  const seconds = node.durationInSeconds;
  const durationMs =
    typeof seconds === 'number' ? Math.round(seconds * 1000) : durationOf(node.duration);
  const file = recordOf(node.sourceLocation)?.filePath;
  return {
    type: node.nodeType,
    name: typeof node.name === 'string' ? node.name : '',
    ...(typeof node.result === 'string' ? { result: node.result } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(typeof file === 'string' ? { file } : {}),
    children: nodesOf(node.children),
  };
}

function nodesOf(value: unknown): Node[] {
  return Array.isArray(value) ? value.map(nodeOf).filter((node) => node !== undefined) : [];
}

function statusOf(result: string | undefined): ResultStatus {
  switch (result) {
    case 'Passed':
      return 'passed';
    case 'Expected Failure':
      // A failure the test said it expects (XCTExpectFailure, withKnownIssue).
      return 'passed';
    case 'Skipped':
      return 'skipped';
    case 'Failed':
      return 'failed';
    default:
      return 'blocked';
  }
}

/** Xcode's own name of a result as the key of a status mapping: `Expected Failure` as `expected_failure`. */
function nativeNameOf(result: string | undefined): string | undefined {
  return result?.trim().toLowerCase().replaceAll(/\s+/g, '_');
}

/** Every message of a kind under a node, once each. */
function messagesOf(node: Node, kind = FAILURE): string[] {
  const own = node.type === kind && node.name !== '' ? [node.name] : [];
  return [...new Set([...own, ...node.children.flatMap((child) => messagesOf(child, kind))])];
}

interface Execution {
  parameters: Record<string, string>;
  status: ResultStatus;
  nativeStatus?: string;
  messages: string[];
  attempt?: number;
  durationMs?: number;
  last: boolean;
}

/** The executions of a test case: one per device and configuration, and per repetition there. */
function executionsOf(
  node: Node,
  parameters: Record<string, string>,
  result?: string,
): Execution[] {
  const ended = node.result ?? result;
  const places = node.children.filter(({ type }) => type in PLACES);
  if (places.length > 0) {
    return places.flatMap((place) =>
      executionsOf(
        place,
        places.length === 1
          ? parameters
          : { ...parameters, [PLACES[place.type] ?? place.type]: place.name },
        ended,
      ),
    );
  }
  const repetitions = node.children.filter(({ type }) => type === REPETITION);
  if (repetitions.length > 1) {
    return repetitions.map((repetition, index) => ({
      parameters,
      status: statusOf(repetition.result),
      ...nativeStatusField(nativeNameOf(repetition.result)),
      messages: messagesOf(repetition),
      attempt: index + 1,
      ...(repetition.durationMs === undefined ? {} : { durationMs: repetition.durationMs }),
      last: index === repetitions.length - 1,
    }));
  }
  return [
    {
      parameters,
      status: statusOf(ended),
      ...nativeStatusField(nativeNameOf(ended)),
      messages: messagesOf(node),
      ...(node.durationMs === undefined ? {} : { durationMs: node.durationMs }),
      last: true,
    },
  ];
}

/**
 * Converts the tests of a result bundle. The class is `<target>.<suite>`, as `swift test` writes it
 * in its xUnit files, so both name a test the same way.
 *
 * @throws XcresultError when the text is not that JSON.
 */
export function readXcresultTests(
  text: string,
  options: { filePath: string; projectCodes?: readonly string[] | undefined },
): XcresultReading {
  let root: Json | undefined;
  try {
    root = recordOf(JSON.parse(text));
  } catch {
    root = undefined;
  }
  if (root === undefined || !Array.isArray(root.testNodes)) {
    throw new XcresultError(
      'is not what xcresulttool get test-results tests writes: it has no testNodes',
    );
  }
  const reading = { results: [], finals: [], outsideFailures: [], warnings: [] } as Pick<
    XcresultReading,
    'results' | 'finals' | 'outsideFailures' | 'warnings'
  >;
  const outsideResults = new Set<TestResultInput>();

  const convert = (node: Node, path: readonly string[]) => {
    const titled = extractTitlePathCaseIds([node.name], options.projectCodes);
    const className = path.join('.');
    const outside = path.includes(SYSTEM_FAILURES);
    const [skipped] = messagesOf(node, SKIP);
    for (const execution of executionsOf(node, {})) {
      const { parameters, status, nativeStatus, messages, attempt, durationMs } = execution;
      const failed = status === 'failed' || status === 'blocked';
      const results = fanOutByCase({
        identity: {
          titlePath: [...(className === '' ? [] : [className]), ...titled.titlePath],
          ...(Object.keys(parameters).length === 0 ? {} : { parameters }),
        },
        status,
        ...(nativeStatus === undefined ? {} : { nativeStatus }),
        ...(path.length === 0 ? {} : { suitePath: path }),
        ...(attempt === undefined ? {} : { attempt }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(node.file === undefined ? {} : { file: node.file }),
        ...(status === 'skipped' && skipped !== undefined ? { notes: `Skipped: ${skipped}` } : {}),
        ...(messages.length === 0 || !failed
          ? {}
          : { error: messages.map((message) => ({ message })) }),
        caseDisplayIds: titled.ids,
      });
      reading.results.push(...results);
      if (!execution.last) continue;
      reading.finals.push(...results);
      if (outside && failed) {
        reading.outsideFailures.push(`${options.filePath}: ${node.name}`);
        for (const result of results) outsideResults.add(result);
      }
    }
  };

  /** Whether the node, or anything in it, has a failed test. */
  const walk = (node: Node, path: readonly string[]): boolean => {
    if (node.type === TEST_CASE) {
      if (node.name.trim() === '') {
        reading.warnings.push(`${options.filePath}: skipped a test without a name`);
        return false;
      }
      convert(node, path);
      return statusOf(node.result) === 'failed';
    }
    const within = BUNDLES.has(node.type) || node.type === SUITE ? [...path, node.name] : path;
    const explained = node.children.map((child) => walk(child, within)).includes(true);
    if (node.result === 'Failed' && !explained && node.type !== FAILURE) {
      const [message] = messagesOf(node);
      reading.outsideFailures.push(
        `${options.filePath}: ${node.name === '' ? node.type : node.name} failed outside its tests${message === undefined ? '' : `: ${message}`}`,
      );
      return true;
    }
    return explained;
  };
  for (const node of nodesOf(root.testNodes)) walk(node, []);
  return { ...reading, outsideResults };
}
