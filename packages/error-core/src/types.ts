/**
 * The event the Probara error ingest reads: Sentry's field names (snake_case), with Probara's
 * platforms and an opaque user only.
 */

export type Level = 'fatal' | 'error' | 'warning' | 'info' | 'debug';

export type Platform = 'browser' | 'node';

/** The SDK that sent an event, and the npm packages it is made of. */
export interface SdkInfo {
  name: string;
  version: string;
  /** The names of the integrations the SDK runs. */
  integrations?: string[];
  packages?: { name: string; version: string }[];
}

export interface StackFrame {
  filename?: string;
  function?: string;
  module?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
  /** The absolute path of the file, when `filename` is shortened. */
  abs_path?: string;
  /** The source lines before the frame's line, its line, and the lines after it. */
  pre_context?: string[];
  context_line?: string;
  post_context?: string[];
  /** The frame's local variables, with `includeLocalVariables`. */
  vars?: Record<string, unknown>;
}

export interface Mechanism {
  /** How the error was caught: `generic` for `captureException`, `onerror`, `onunhandledrejection`… */
  type: string;
  /** `false` when nothing in the app caught it. */
  handled?: boolean;
  /** The exception was made up from a value that is not an error. */
  synthetic?: boolean;
  /** Where a linked error was found on the error that links to it: `cause` or `errors[<index>]`. */
  source?: string;
  /** The position of the exception in its chain: 0 for the error captured. */
  exception_id?: number;
  /** The `exception_id` of the error that links to this one. */
  parent_id?: number;
  /** The error holds a group of errors, as an `AggregateError` does. */
  is_exception_group?: boolean;
  data?: Record<string, unknown>;
}

export interface ExceptionValue {
  type?: string;
  value?: string;
  mechanism?: Mechanism;
  stacktrace?: { frames: StackFrame[] };
}

export interface Breadcrumb {
  /** Seconds since the epoch; set when added unless given. */
  timestamp?: number;
  type?: string;
  category?: string;
  message?: string;
  level?: Level;
  data?: Record<string, unknown>;
}

/** Opaque identifiers; `email` and `ip_address` are sent only with `sendDefaultPii`. */
export interface User {
  id?: string;
  username?: string;
  segment?: string;
  email?: string;
  ip_address?: string;
}

export interface RequestInfo {
  /** The URL without its query string and fragment. */
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  /** The query string, without the `?`. */
  query_string?: string;
  /** The request body, as parsed by the framework, or its text. */
  data?: unknown;
}

export interface ProbaraEvent {
  event_id?: string;
  /** Seconds since the epoch. */
  timestamp?: number;
  platform?: Platform;
  /** The host the event happened on (Node). */
  server_name?: string;
  level?: Level;
  release?: string;
  dist?: string;
  environment?: string;
  message?: string;
  /** What the event happened in, such as `POST /orders/{id}`: the culprit when there are no frames. */
  transaction?: string;
  logger?: string;
  modules?: Record<string, string>;
  exception?: { values: ExceptionValue[] };
  breadcrumbs?: { values: Breadcrumb[] };
  tags?: Record<string, string>;
  contexts?: Record<string, Record<string, unknown>>;
  user?: User;
  request?: RequestInfo;
  sdk?: SdkInfo;
  extra?: Record<string, unknown>;
  fingerprint?: string[];
  /** The source maps of the files the frames are in, by the debug IDs injected into them. */
  debug_meta?: { images: DebugImage[] };
}

/** A file built with a source map: its frames are symbolicated with the map of `debug_id`. */
export interface DebugImage {
  type: 'sourcemap';
  /** The file name the frames carry. */
  code_file: string;
  debug_id: string;
}

/** A file sent with an event, as an envelope `attachment` item. */
export interface Attachment {
  filename: string;
  data: string | Uint8Array;
  /** `application/octet-stream` on the server unless given. */
  contentType?: string;
}

/** What came with an event: the value captured, how it was caught, and the files sent with it. */
export interface EventHint {
  originalException?: unknown;
  mechanism?: Mechanism;
  syntheticException?: Error;
  /** Files sent with this event only, after those of the scope. */
  attachments?: Attachment[];
}
