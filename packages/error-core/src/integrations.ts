/**
 * Optional integrations, platform-neutral: the own properties of errors, frame file names
 * rewritten, Zod validation errors, errors of third-party code, and feature flags.
 */
import type { Integration } from './integration.js';
import { normalize } from './normalize.js';
import { parseStackTrace } from './stack.js';
import type { ExceptionValue, StackFrame } from './types.js';

const ERROR_OWN_KEYS = new Set([
  'name',
  'message',
  'stack',
  'cause',
  'errors',
  'line',
  'column',
  'fileName',
  'lineNumber',
  'columnNumber',
  'toJSON',
]);

function isError(value: unknown): value is Error {
  return value instanceof Error;
}

/**
 * Adds the own properties of a captured error (its `code`, `status`, what `toJSON` returns…) to
 * `contexts[<error name>]`, `depth` levels deep (3 unless given), and its `cause` when
 * `captureErrorCause` is not false.
 */
export function extraErrorDataIntegration(
  options: { depth?: number; captureErrorCause?: boolean } = {},
): Integration {
  const depth = options.depth ?? 3;
  return {
    name: 'ExtraErrorData',
    processEvent(event, hint) {
      const error = hint.originalException;
      if (!isError(error)) return event;
      const data: Record<string, unknown> = {};
      for (const key of Object.keys(error)) {
        if (ERROR_OWN_KEYS.has(key)) continue;
        data[key] = (error as unknown as Record<string, unknown>)[key];
      }
      const toJson = (error as { toJSON?: unknown }).toJSON;
      if (typeof toJson === 'function') {
        try {
          const serialized: unknown = toJson.call(error);
          if (typeof serialized === 'object' && serialized !== null)
            Object.assign(data, serialized);
        } catch {
          data['toJSON'] = '[toJSON threw]';
        }
      }
      if (options.captureErrorCause !== false && error.cause !== undefined) {
        data['cause'] = isError(error.cause)
          ? `${error.cause.name}: ${error.cause.message}`
          : error.cause;
      }
      if (Object.keys(data).length === 0) return event;
      const name = error.name === '' ? 'Error' : error.name;
      return {
        ...event,
        contexts: { ...event.contexts, [name]: normalize(data, depth) as Record<string, unknown> },
      };
    },
  };
}

/**
 * Rewrites the file of each frame: `iteratee(frame)` when given; else a file under `root` becomes
 * `prefix` (`app:///` unless given) and its path from `root`, and without `root` a path becomes
 * `prefix` and its base name. Uploaded source maps then match frames whatever the machine.
 */
export function rewriteFramesIntegration(
  options: { root?: string; prefix?: string; iteratee?: (frame: StackFrame) => StackFrame } = {},
): Integration {
  const prefix = options.prefix ?? 'app:///';
  const root = options.root?.replace(/\\/g, '/').replace(/\/+$/, '');
  const rewrite =
    options.iteratee ??
    ((frame: StackFrame): StackFrame => {
      const filename = frame.filename;
      if (filename === undefined || !/^(?:\/|[a-z]:\\|file:\/\/)/i.test(filename)) return frame;
      const path = filename.replace(/^file:\/\//, '').replace(/\\/g, '/');
      if (root !== undefined) {
        return path.startsWith(`${root}/`)
          ? { ...frame, filename: `${prefix}${path.slice(root.length + 1)}` }
          : frame;
      }
      return { ...frame, filename: `${prefix}${path.slice(path.lastIndexOf('/') + 1)}` };
    });
  return {
    name: 'RewriteFrames',
    processEvent(event) {
      if (event.exception === undefined) return event;
      return {
        ...event,
        exception: {
          values: event.exception.values.map((value) =>
            value.stacktrace === undefined
              ? value
              : { ...value, stacktrace: { frames: value.stacktrace.frames.map(rewrite) } },
          ),
        },
      };
    },
  };
}

interface ZodIssue {
  path?: unknown;
  message?: unknown;
  code?: unknown;
}

function isZodError(value: unknown): value is Error & { issues: ZodIssue[] } {
  return (
    isError(value) &&
    value.name === 'ZodError' &&
    Array.isArray((value as { issues?: unknown }).issues)
  );
}

function issuePath(issue: ZodIssue): string {
  return Array.isArray(issue.path) && issue.path.length > 0
    ? issue.path.map(String).join('.')
    : '<root>';
}

/**
 * Titles a Zod validation error by the keys that failed (`Failed to validate keys: email, items.0`)
 * and adds its first `limit` issues (10 unless given) as `extra.zoderror_issues`.
 */
export function zodErrorsIntegration(options: { limit?: number } = {}): Integration {
  const limit = options.limit ?? 10;
  return {
    name: 'ZodErrors',
    processEvent(event, hint) {
      const error = hint.originalException;
      const values = event.exception?.values;
      if (!isZodError(error) || values === undefined || values.length === 0) return event;
      const issues = error.issues.slice(0, limit);
      const keys = [...new Set(issues.map(issuePath))];
      const last = values.length - 1;
      return {
        ...event,
        exception: {
          values: values.map((value, index) =>
            index === last
              ? { ...value, value: `Failed to validate keys: ${keys.join(', ')}` }
              : value,
          ),
        },
        extra: {
          ...event.extra,
          zoderror_issues: issues.map((issue) => ({
            path: issuePath(issue),
            code: issue.code,
            message: issue.message,
          })),
        },
      };
    },
  };
}

type ThirdPartyBehaviour =
  | 'drop-error-if-contains-third-party-frames'
  | 'drop-error-if-exclusively-contains-third-party-frames'
  | 'apply-tag-if-contains-third-party-frames'
  | 'apply-tag-if-exclusively-contains-third-party-frames';

type Registry = Record<string, unknown>;

/** The application keys the bundler plugins registered, by the file name its frames carry. */
function applicationKeysByFile(): Map<string, string> {
  const registry = (globalThis as { _probaraModuleMetadata?: unknown })._probaraModuleMetadata;
  const byFile = new Map<string, string>();
  if (typeof registry !== 'object' || registry === null) return byFile;
  for (const [stack, metadata] of Object.entries(registry as Registry)) {
    const key = (metadata as { applicationKey?: unknown } | null)?.applicationKey;
    const file = parseStackTrace(stack).at(-1)?.filename;
    if (typeof key === 'string' && file !== undefined) byFile.set(file, key);
  }
  return byFile;
}

function framesOf(values: readonly ExceptionValue[]): StackFrame[] {
  return values.flatMap((value) => value.stacktrace?.frames ?? []);
}

/**
 * Drops or tags (`third_party_code: true`) the errors whose frames are not in files built with one
 * of `filterKeys` as the bundler plugin's `applicationKey`: when any frame is not (`contains`) or
 * when none is (`exclusively-contains`). Frames of the runtime (no file) are ignored.
 */
export function thirdPartyErrorFilterIntegration(options: {
  filterKeys: readonly string[];
  behaviour: ThirdPartyBehaviour;
}): Integration {
  return {
    name: 'ThirdPartyErrorFilter',
    processEvent(event) {
      const frames = framesOf(event.exception?.values ?? []).filter(
        (frame) => frame.filename !== undefined && /^(?:https?:|file:|\/)/.test(frame.filename),
      );
      if (frames.length === 0) return event;
      const keys = applicationKeysByFile();
      const own = frames.map((frame) => {
        const key = keys.get(frame.filename ?? '');
        return key !== undefined && options.filterKeys.includes(key);
      });
      const exclusively = options.behaviour.includes('exclusively');
      const thirdParty = exclusively ? own.every((first) => !first) : own.some((first) => !first);
      if (!thirdParty) return event;
      if (options.behaviour.startsWith('drop')) return null;
      return { ...event, tags: { ...event.tags, third_party_code: 'true' } };
    },
  };
}

/** The most feature flags an event carries: the last evaluated. */
export const MAX_FEATURE_FLAGS = 100;

/** One evaluated flag, as `contexts.flags.values` lists it. */
export interface FeatureFlag {
  flag: string;
  result: boolean;
}

/** `flags` with `name` evaluated to `result` last, and the oldest past `MAX_FEATURE_FLAGS` left out. */
export function withFeatureFlag(
  flags: readonly FeatureFlag[],
  name: string,
  result: boolean,
): FeatureFlag[] {
  const next = flags.filter((entry) => entry.flag !== name);
  next.push({ flag: name, result });
  return next.length > MAX_FEATURE_FLAGS ? next.slice(next.length - MAX_FEATURE_FLAGS) : next;
}

/** What an OpenFeature hook receives: the flag key and its evaluated value or default. */
interface OpenFeatureHookContext {
  flagKey: string;
  defaultValue?: unknown;
}

/**
 * An OpenFeature hook (`OpenFeature.addHooks(openFeatureHook(addFeatureFlag))`): each boolean flag
 * evaluated is added to the next events, its default value when the evaluation failed.
 */
export function openFeatureHook(add: (name: string, result: boolean) => void): {
  after(context: OpenFeatureHookContext, details: { flagKey: string; value: unknown }): void;
  error(context: OpenFeatureHookContext): void;
} {
  return {
    after(_context, details) {
      if (typeof details.value === 'boolean') add(details.flagKey, details.value);
    },
    error(context) {
      if (typeof context.defaultValue === 'boolean') add(context.flagKey, context.defaultValue);
    },
  };
}
