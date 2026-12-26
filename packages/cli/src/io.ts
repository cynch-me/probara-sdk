/** Where the CLI writes: logs on stderr, machine output on stdout. The token never reaches either. */
import { redact, type GitReader, type Logger } from '@probara/core';

export interface Writable {
  write(text: string): unknown;
}

/** The process around one run of the CLI: tests pass their own. */
export interface CliIO {
  /** The environment `PROBARA_*` and CI variables are read from. */
  env: Readonly<Record<string, string | undefined>>;
  /** The directory relative paths and globs start at. */
  cwd: string;
  /** Machine output only: `--json`, `--dry-run` entries, `run create`'s ULID, help and version. */
  stdout: Writable;
  /** Every log line. */
  stderr: Writable;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Reads the checkout the reports come from. Defaults to git itself. */
  git?: GitReader;
  /** Reads the tests of an Xcode result bundle. Defaults to `xcrun xcresulttool`. */
  xcresult?: (bundle: string) => Promise<string>;
  /** Waits between retries. Defaults to a timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The clock of the default run name. */
  now?: () => Date;
  /**
   * Asks the person at the terminal `question` and resolves their answer; none when stdin is not
   * a terminal, so a command that needs a confirmation asks for its flag instead.
   */
  prompt?: (question: string) => Promise<string>;
}

const PREFIX = '[probara] ';

/** A logger on stderr with core's prefix, whose debug lines show once debug is turned on. */
export interface CliLogger extends Logger {
  debugEnabled: boolean;
}

/** The secrets to keep out of every output: the tokens of the environment. */
export function secretsOf(env: CliIO['env']): string[] {
  return [env.PROBARA_API_TOKEN, env.PROBARA_GITHUB_TOKEN, env.GITHUB_TOKEN]
    .map((token) => token?.trim() ?? '')
    .filter((token) => token !== '');
}

export function createCliLogger(stderr: Writable, secrets: readonly string[]): CliLogger {
  const write = (message: string) => {
    stderr.write(`${PREFIX}${redact(message, secrets)}\n`);
  };
  const logger: CliLogger = {
    debugEnabled: false,
    // Core hands every debug line to a custom logger: the level is filtered here.
    debug: (message) => {
      if (logger.debugEnabled) write(message);
    },
    info: write,
    warn: write,
    error: write,
  };
  return logger;
}

/** Writes machine output on stdout, without the token. */
export function createOutput(stdout: Writable, secrets: readonly string[]) {
  const jsonText = (value: unknown) => `${redact(JSON.stringify(value, null, 2), secrets)}\n`;
  return {
    /** What `json` writes, for a file. */
    jsonText,
    line(text: string): void {
      stdout.write(`${redact(text, secrets)}\n`);
    },
    json(value: unknown): void {
      stdout.write(jsonText(value));
    },
  };
}

export type Output = ReturnType<typeof createOutput>;
