/** What the app reads and writes with `node:fs`: a span for each call. */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { suppressTracing, type Client, type Integration } from '@probara/error-core';
import {
  callSpan,
  failCall,
  followPromise,
  inThisScope,
  stopAll,
  type CallDescription,
} from './calls.js';
import { instrumentation } from './lifecycle.js';
import type { AnyFunction } from './load.js';

export interface FileSystemOptions {
  /** Sends the paths given to each call: off unless true. */
  recordFilePaths?: boolean;
}

/** Whether a function takes one path or two; those that take a file descriptor are left out. */
const PATHS: Readonly<Record<string, 1 | 2>> = {
  access: 1,
  appendFile: 1,
  chmod: 1,
  chown: 1,
  copyFile: 2,
  cp: 2,
  exists: 1,
  lchown: 1,
  link: 2,
  lstat: 1,
  lutimes: 1,
  mkdir: 1,
  mkdtemp: 1,
  open: 1,
  opendir: 1,
  readFile: 1,
  readdir: 1,
  readlink: 1,
  realpath: 1,
  rename: 2,
  rm: 1,
  rmdir: 1,
  stat: 1,
  symlink: 2,
  truncate: 1,
  unlink: 1,
  utimes: 1,
  writeFile: 1,
};

type Wrap = (original: AnyFunction, describe: Describe) => AnyFunction;
type Describe = (args: readonly unknown[]) => CallDescription;

const textOf = (path: unknown): string | undefined =>
  typeof path === 'string' ? path : path instanceof URL ? path.pathname : undefined;

/** Replaces `holder[name]`, keeping what the function carries, such as `realpath.native`. */
function replace(holder: object, name: string, make: (original: AnyFunction) => AnyFunction) {
  const functions = holder as Record<string, AnyFunction | undefined>;
  const original = functions[name];
  if (typeof original !== 'function') return () => undefined;
  const changed = make(original);
  for (const key of Reflect.ownKeys(original)) {
    if (key === promisify.custom && key in changed) continue;
    Object.defineProperty(changed, key, Object.getOwnPropertyDescriptor(original, key) ?? {});
  }
  functions[name] = changed;
  return () => {
    if (functions[name] === changed) functions[name] = original;
  };
}

/**
 * Records the calls to `node:fs` and `node:fs/promises` made while something is recorded. It has a
 * cost for each call, which an app that reads many files notices: not on by default, add it to
 * `integrations`.
 */
export function fileSystemIntegration(options: FileSystemOptions = {}): Integration {
  return instrumentation('FileSystem', (client) => {
    const describe =
      (name: string, paths: number): Describe =>
      (args) => ({
        name: `fs.${name}`,
        op: 'file',
        attributes: {
          'sentry.origin': 'auto.file.fs',
          ...(options.recordFilePaths === true
            ? {
                'file.path': textOf(args[0]),
                'file.target_path': paths === 2 ? textOf(args[1]) : undefined,
              }
            : {}),
        },
      });
    const stops: (() => void)[] = [];
    const change = (holder: object, name: string, label: string, paths: number, wrap: Wrap) => {
      stops.push(replace(holder, name, (original) => wrap(original, describe(label, paths))));
    };
    for (const [name, paths] of Object.entries(PATHS)) {
      change(fs, name, name, paths, name === 'exists' ? exists(client) : withCallback(client));
      change(fs, `${name}Sync`, `${name}Sync`, paths, returning(client));
      if (name !== 'exists') change(fs.promises, name, name, paths, returning(client));
    }
    change(fs.realpath, 'native', 'realpath.native', 1, withCallback(client));
    change(fs.realpathSync, 'native', 'realpathSync.native', 1, returning(client));
    syncBuiltinESMExports();
    return () => {
      stopAll(stops.reverse())();
      syncBuiltinESMExports();
    };
  });
}

/** For what returns its result or a promise of it; Node calls other functions of its own inside. */
const returning =
  (client: Client): Wrap =>
  (original, describe) =>
    function (this: unknown, ...args: unknown[]) {
      const span = callSpan(client, () => describe(args));
      const run = (): unknown => Reflect.apply(original, this, args);
      if (span === undefined) return run();
      return followPromise(client, span, () => suppressTracing(run));
    };

/** For what calls `callback(error, result)`, which runs in the scope of who made the call. */
const withCallback =
  (client: Client, isError: (first: unknown) => boolean = Boolean): Wrap =>
  (original, describe) =>
    function (this: unknown, ...args: unknown[]) {
      const callback = args.at(-1);
      const span =
        typeof callback === 'function' ? callSpan(client, () => describe(args)) : undefined;
      if (span === undefined) return Reflect.apply(original, this, args);
      const own = inThisScope(client, callback as AnyFunction);
      const ends = function (this: unknown, ...results: unknown[]): unknown {
        if (isError(results[0])) failCall(span, results[0]);
        else span.end();
        return Reflect.apply(own, this, results);
      };
      try {
        return suppressTracing(() => Reflect.apply(original, this, args.with(-1, ends)));
      } catch (error) {
        failCall(span, error);
        throw error;
      }
    };

/** `exists` answers whether the file is there, with no error, and so is its promise made. */
const exists =
  (client: Client): Wrap =>
  (original, describe) => {
    const changed = withCallback(client, () => false)(original, describe);
    const promised = (path: unknown) =>
      new Promise((resolve) => {
        Reflect.apply(changed, fs, [path, resolve]);
      });
    return Object.defineProperty(changed, promisify.custom, { value: promised });
  };
