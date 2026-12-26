/** Runs the command another command wraps, with its input and output untouched. */
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { constants } from 'node:os';
import { basename, extname, isAbsolute, resolve } from 'node:path';
import type { CommandIO } from './context.js';

export type Ended =
  { kind: 'exited'; code: number; signal?: string } | { kind: 'not-started'; reason: string };

const SIGNAL_EXIT_BASE = 128;

function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  const number = signal === null ? undefined : constants.signals[signal];
  return number === undefined ? 1 : SIGNAL_EXIT_BASE + number;
}

type Env = Readonly<Record<string, string | undefined>>;

interface Invocation {
  program: string;
  args: readonly string[];
  /** `cmd.exe` reads its command line as it is written. */
  verbatim?: true;
}

/** The value of a variable whose name has any case, as Windows reads it. */
function windowsVariable(env: Env, name: string): string | undefined {
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The file Windows would start for `program`: `npx` is `npx.cmd` in a folder of `PATH`. */
function windowsProgram(program: string, cwd: string, env: Env): string | undefined {
  const extensions = (windowsVariable(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';');
  const names = [
    ...(extname(program) === '' ? [] : [program]),
    ...extensions.map((extension) => `${program}${extension}`),
  ];
  const hasFolder = isAbsolute(program) || /[\\/]/.test(program);
  const folders = hasFolder ? [cwd] : (windowsVariable(env, 'PATH') ?? '').split(';');
  for (const folder of folders) {
    const found = names
      .map((name) => resolve(cwd, folder.replaceAll('"', ''), name))
      .find((path) => isFile(path));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** What `cmd.exe` gives a meaning to, quoted text included. */
const CMD_CHARACTERS = /[()\][%!^"`<>&|;, *?]/g;

/** An argument as a program started by `cmd.exe` gets it back whole. */
function cmdArgument(argument: string, times: number): string {
  let text = `"${argument.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  for (let pass = 0; pass < times; pass += 1) text = text.replace(CMD_CHARACTERS, '^$&');
  return text;
}

/** Scripts that hand their arguments to another program: `cmd.exe` reads them a second time. */
function isShim(script: string): boolean {
  return (
    /[\\/]node_modules[\\/]\.bin[\\/]/i.test(script) ||
    /^(?:npm|npx|pnpm|pnpx|yarn|corepack)\./i.test(basename(script))
  );
}

/**
 * Whether Windows would start `program` through a batch file that is no shim of npm: it reads its
 * arguments a second time, where a quote in one of them ends the quoting of `cmd.exe`.
 */
export function isBatchFile(
  program: string,
  cwd: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32') return false;
  const found = windowsProgram(program, cwd, env);
  return found !== undefined && /\.(?:cmd|bat)$/i.test(found) && !isShim(found);
}

/**
 * How to start a command. Windows starts a `.cmd` or `.bat` file (`npx`, `gradlew`, every program
 * of `node_modules/.bin`) only through `cmd.exe`.
 */
export function invocationOf(
  argv: readonly string[],
  cwd: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
): Invocation {
  const [program = '', ...args] = argv;
  if (platform !== 'win32') return { program, args };
  const found = windowsProgram(program, cwd, env);
  if (found === undefined || !/\.(?:cmd|bat)$/i.test(found))
    return { program: found ?? program, args };
  const passes = isShim(found) ? 2 : 1;
  const line = [
    found.replace(CMD_CHARACTERS, '^$&'),
    ...args.map((argument) => cmdArgument(argument, passes)),
  ].join(' ');
  return {
    program: windowsVariable(env, 'COMSPEC') ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true,
  };
}

/** Runs `argv` with `variables` added to the environment, passing on the signals of `io`. */
export function runChild(argv: readonly string[], variables: Env, io: CommandIO): Promise<Ended> {
  const env = { ...io.env, ...variables };
  const { program, args, verbatim } = invocationOf(argv, io.cwd, env);
  return new Promise((settle) => {
    const child = spawn(program, args, {
      cwd: io.cwd,
      env,
      stdio: 'inherit',
      ...(verbatim === undefined ? {} : { windowsVerbatimArguments: true }),
    });
    const unsubscribe = io.stopSignals?.((signal) => {
      child.kill(signal as NodeJS.Signals);
    });
    child.once('error', (error) => {
      unsubscribe?.();
      settle({ kind: 'not-started', reason: error.message });
    });
    child.once('exit', (code, signal) => {
      unsubscribe?.();
      settle({
        kind: 'exited',
        code: exitCodeOf(code, signal),
        ...(signal === null ? {} : { signal }),
      });
    });
  });
}
