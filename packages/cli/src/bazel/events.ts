/**
 * The build event protocol of Bazel: what `--build_event_json_file` and
 * `--build_event_binary_file` write. Only the events that say how the tests ended are read; an
 * event or a field this does not know is left alone, as the protocol asks.
 */
import {
  messageField,
  messageFields,
  numberField,
  readDelimited,
  readFields,
  textField,
  type ProtoFields,
} from './protobuf.js';

/** One attempt of a test target. */
export interface BazelAttempt {
  label: string;
  configuration: string;
  run: number;
  shard: number;
  attempt: number;
  /** `PASSED`, `FLAKY`, `TIMEOUT`, `FAILED`, ... */
  status: string;
  /** Whether the result comes from a cache: the test did not run in this build. */
  cached: boolean;
  /** The `test.xml` of the attempt: where it is, or what it says. */
  report?: { uri: string } | { text: string };
  startedAt?: string;
  durationMs?: number;
}

export interface BazelBuild {
  attempts: BazelAttempt[];
  /** How each target ended, over all its attempts. */
  targets: { label: string; status: string }[];
  /** What Bazel gave up on, and the targets that did not build: one line each. */
  aborted: string[];
  /** How the build ended; none in a file that stops before it did. */
  finished?: { name: string; code: number };
  /** Whether the file ends in the middle of an event. */
  cut: boolean;
}

export class BazelEventsError extends Error {
  override readonly name = 'BazelEventsError';
}

/** One event, in the shape both encodings are read into. */
interface BazelEvent {
  attempt?: BazelAttempt;
  target?: { label: string; status: string };
  aborted?: string;
  finished?: { name: string; code: number };
}

const TEST_REPORT = 'test.xml';
const TEST_STATUSES = [
  'NO_STATUS',
  'PASSED',
  'FLAKY',
  'TIMEOUT',
  'FAILED',
  'INCOMPLETE',
  'REMOTE_FAILURE',
  'FAILED_TO_BUILD',
  'TOOL_HALTED_BEFORE_TESTING',
] as const;
const ABORT_REASONS: Readonly<Record<number, string>> = {
  0: 'UNKNOWN',
  1: 'USER_INTERRUPTED',
  2: 'TIME_OUT',
  3: 'REMOTE_ENVIRONMENT_FAILURE',
  4: 'INTERNAL',
  5: 'LOADING_FAILURE',
  6: 'ANALYSIS_FAILURE',
  7: 'SKIPPED',
  8: 'NO_ANALYZE',
  9: 'NO_BUILD',
  10: 'INCOMPLETE',
  11: 'OUT_OF_MEMORY',
};
/** Reasons that are no failure: a target left out on purpose. */
const LEFT_OUT: ReadonlySet<string> = new Set(['SKIPPED', 'NO_ANALYZE', 'NO_BUILD']);

function abortedLine(
  label: string | undefined,
  reason: string,
  description: string | undefined,
): string | undefined {
  if (LEFT_OUT.has(reason)) return undefined;
  const text = description?.trim().split('\n')[0] ?? '';
  return `${label ?? 'the build'} was aborted: ${reason}${text === '' ? '' : ` (${text})`}`;
}

type Json = Readonly<Record<string, unknown>>;

function recordOf(value: unknown): Json | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** A number, which the JSON of protocol buffers may write as text. */
function numberOf(value: unknown): number | undefined {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

/** `0.043s` in ms. */
function durationOf(value: unknown): number | undefined {
  const match = /^(\d+(?:\.\d+)?)s$/.exec(textOf(value) ?? '');
  return match === null ? undefined : Math.round(Number(match[1]) * 1000);
}

function enumOf(value: unknown, names: readonly string[]): string {
  return typeof value === 'number'
    ? (names[value] ?? String(value))
    : (textOf(value) ?? 'NO_STATUS');
}

function jsonReportOf(outputs: unknown): BazelAttempt['report'] {
  const files = Array.isArray(outputs) ? outputs.map(recordOf) : [];
  const file = files.find((output) => output?.name === TEST_REPORT);
  const uri = textOf(file?.uri);
  const contents = textOf(file?.contents);
  if (uri !== undefined) return { uri };
  return contents === undefined
    ? undefined
    : { text: Buffer.from(contents, 'base64').toString('utf8') };
}

function eventOfJson(event: Json): BazelEvent {
  const id = recordOf(event.id) ?? {};
  const testResultId = recordOf(id.testResult);
  const result = recordOf(event.testResult);
  const aborted = recordOf(event.aborted);
  if (aborted !== undefined) {
    const label = Object.values(id)
      .map((value) => textOf(recordOf(value)?.label))
      .find((text) => text !== undefined);
    const line = abortedLine(
      label,
      textOf(aborted.reason) ?? 'UNKNOWN',
      textOf(aborted.description),
    );
    return line === undefined ? {} : { aborted: line };
  }
  if (testResultId !== undefined && result !== undefined) {
    const report = jsonReportOf(result.testActionOutput);
    const startedAt = textOf(result.testAttemptStart);
    const durationMs =
      durationOf(result.testAttemptDuration) ?? numberOf(result.testAttemptDurationMillis);
    return {
      attempt: {
        label: textOf(testResultId.label) ?? '',
        configuration: textOf(recordOf(testResultId.configuration)?.id) ?? '',
        run: numberOf(testResultId.run) ?? 1,
        shard: numberOf(testResultId.shard) ?? 1,
        attempt: numberOf(testResultId.attempt) ?? 1,
        status: enumOf(result.status, TEST_STATUSES),
        cached:
          result.cachedLocally === true || recordOf(result.executionInfo)?.cachedRemotely === true,
        ...(report === undefined ? {} : { report }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(durationMs === undefined ? {} : { durationMs }),
      },
    };
  }
  const summary = recordOf(event.testSummary);
  if (summary !== undefined) {
    const label = textOf(recordOf(id.testSummary)?.label) ?? '';
    return { target: { label, status: enumOf(summary.overallStatus, TEST_STATUSES) } };
  }
  const completed = recordOf(event.completed);
  if (completed !== undefined && completed.success !== true) {
    return {
      aborted: `${textOf(recordOf(id.targetCompleted)?.label) ?? 'a target'} did not build`,
    };
  }
  const finished = recordOf(event.finished);
  if (finished !== undefined) {
    const exitCode = recordOf(finished.exitCode);
    // The JSON of protocol buffers leaves out a zero.
    const code = numberOf(exitCode?.code) ?? 0;
    return { finished: { name: textOf(exitCode?.name) ?? String(code), code } };
  }
  return {};
}

/** The fields of `build_event_stream.proto` read here, by message. */
const FIELDS = {
  event: { id: 1, aborted: 4, completed: 8, testSummary: 9, testResult: 10, finished: 14 },
  id: { targetCompleted: 5, testSummary: 7, testResult: 8 },
  labelled: { label: 1 },
  testResultId: { label: 1, run: 2, shard: 3, attempt: 4, configuration: 5 },
  aborted: { reason: 1, description: 2 },
  completed: { success: 1 },
  testSummary: { overallStatus: 5 },
  finished: { exitCode: 3 },
  exitCode: { name: 1, code: 2 },
  testResult: {
    output: 2,
    durationMs: 3,
    cachedLocally: 4,
    status: 5,
    executionInfo: 8,
    start: 10,
    duration: 11,
  },
  executionInfo: { cachedRemotely: 6 },
  file: { name: 1, uri: 2, contents: 3 },
  time: { seconds: 1, nanos: 2 },
} as const;

/** A `Timestamp` or a `Duration` in ms. */
function msOf(time: ProtoFields | undefined): number | undefined {
  if (time === undefined) return undefined;
  const seconds = numberField(time, FIELDS.time.seconds) ?? 0;
  return seconds * 1000 + Math.round((numberField(time, FIELDS.time.nanos) ?? 0) / 1_000_000);
}

function protoReportOf(result: ProtoFields): BazelAttempt['report'] {
  const file = messageFields(result, FIELDS.testResult.output).find(
    (output) => textField(output, FIELDS.file.name) === TEST_REPORT,
  );
  const uri = textField(file, FIELDS.file.uri);
  const text = textField(file, FIELDS.file.contents);
  if (uri !== undefined) return { uri };
  return text === undefined ? undefined : { text };
}

function eventOfProto(event: ProtoFields): BazelEvent {
  const id = messageField(event, FIELDS.event.id);
  const aborted = messageField(event, FIELDS.event.aborted);
  if (aborted !== undefined) {
    const label = [FIELDS.id.targetCompleted, FIELDS.id.testSummary, FIELDS.id.testResult]
      .map((field) => textField(messageField(id, field), FIELDS.labelled.label))
      .find((text) => text !== undefined);
    const line = abortedLine(
      label,
      ABORT_REASONS[numberField(aborted, FIELDS.aborted.reason) ?? 0] ?? 'UNKNOWN',
      textField(aborted, FIELDS.aborted.description),
    );
    return line === undefined ? {} : { aborted: line };
  }
  const result = messageField(event, FIELDS.event.testResult);
  if (result !== undefined) {
    const testId = messageField(id, FIELDS.id.testResult);
    const field = FIELDS.testResultId;
    const report = protoReportOf(result);
    const start = msOf(messageField(result, FIELDS.testResult.start));
    const durationMs =
      msOf(messageField(result, FIELDS.testResult.duration)) ??
      numberField(result, FIELDS.testResult.durationMs);
    const info = messageField(result, FIELDS.testResult.executionInfo);
    return {
      attempt: {
        label: textField(testId, field.label) ?? '',
        configuration: textField(messageField(testId, field.configuration), 1) ?? '',
        run: numberField(testId, field.run) ?? 1,
        shard: numberField(testId, field.shard) ?? 1,
        attempt: numberField(testId, field.attempt) ?? 1,
        status: enumOf(numberField(result, FIELDS.testResult.status) ?? 0, TEST_STATUSES),
        cached:
          numberField(result, FIELDS.testResult.cachedLocally) === 1 ||
          numberField(info, FIELDS.executionInfo.cachedRemotely) === 1,
        ...(report === undefined ? {} : { report }),
        ...(start === undefined ? {} : { startedAt: new Date(start).toISOString() }),
        ...(durationMs === undefined ? {} : { durationMs }),
      },
    };
  }
  const summary = messageField(event, FIELDS.event.testSummary);
  if (summary !== undefined) {
    return {
      target: {
        label: textField(messageField(id, FIELDS.id.testSummary), FIELDS.labelled.label) ?? '',
        status: enumOf(numberField(summary, FIELDS.testSummary.overallStatus) ?? 0, TEST_STATUSES),
      },
    };
  }
  const completed = messageField(event, FIELDS.event.completed);
  if (completed !== undefined && numberField(completed, FIELDS.completed.success) !== 1) {
    const label = textField(messageField(id, FIELDS.id.targetCompleted), FIELDS.labelled.label);
    return { aborted: `${label ?? 'a target'} did not build` };
  }
  const finished = messageField(event, FIELDS.event.finished);
  if (finished !== undefined) {
    const exitCode = messageField(finished, FIELDS.finished.exitCode);
    const code = numberField(exitCode, FIELDS.exitCode.code) ?? 0;
    return { finished: { name: textField(exitCode, FIELDS.exitCode.name) ?? String(code), code } };
  }
  return {};
}

function buildOf(events: readonly BazelEvent[], cut: boolean): BazelBuild {
  const finished = events.findLast((event) => event.finished !== undefined)?.finished;
  return {
    attempts: events.flatMap(({ attempt }) => (attempt === undefined ? [] : [attempt])),
    targets: events.flatMap(({ target }) => (target === undefined ? [] : [target])),
    aborted: [
      ...new Set(events.flatMap(({ aborted }) => (aborted === undefined ? [] : [aborted]))),
    ],
    ...(finished === undefined ? {} : { finished }),
    cut,
  };
}

const NEW_LINE = 0x0a;
const OPEN_BRACE = 0x7b;

/** The lines of a JSON file, decoded one by one: a file may be longer than any string. */
function* linesOf(bytes: Uint8Array): Generator<string> {
  const decoder = new TextDecoder();
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(NEW_LINE, start);
    const line = decoder.decode(bytes.subarray(start, end === -1 ? undefined : end)).trim();
    if (line !== '') yield line;
    if (end === -1) return;
    start = end + 1;
  }
}

function readJsonEvents(bytes: Uint8Array): BazelBuild {
  const events: BazelEvent[] = [];
  let read = 0;
  for (const line of linesOf(bytes)) {
    let event: Json | undefined;
    try {
      event = recordOf(JSON.parse(line));
    } catch {
      event = undefined;
    }
    if (event?.id === undefined) {
      if (read === 0)
        throw new BazelEventsError('is not a build event file: its first line is no event');
      return buildOf(events, true);
    }
    read += 1;
    events.push(eventOfJson(event));
  }
  return buildOf(events, false);
}

function readProtoEvents(bytes: Uint8Array): BazelBuild {
  const { messages, cut } = readDelimited(bytes);
  const events: BazelEvent[] = [];
  try {
    for (const message of messages) {
      const fields = readFields(message);
      if (messageField(fields, FIELDS.event.id) === undefined) {
        throw new BazelEventsError('an event has no id');
      }
      events.push(eventOfProto(fields));
    }
  } catch {
    throw new BazelEventsError('is not a build event file, neither JSON nor binary');
  }
  if (events.length === 0) {
    throw new BazelEventsError('is not a build event file, neither JSON nor binary');
  }
  return buildOf(events, cut);
}

/**
 * Reads a build event file, in either encoding.
 *
 * @throws BazelEventsError when it is not one.
 */
export function readBazelEvents(bytes: Uint8Array): BazelBuild {
  const first = bytes.find((byte) => byte !== 0x20 && byte !== NEW_LINE && byte !== 0x0d);
  if (first === undefined) throw new BazelEventsError('is empty');
  return first === OPEN_BRACE ? readJsonEvents(bytes) : readProtoEvents(bytes);
}
