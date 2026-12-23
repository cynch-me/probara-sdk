/**
 * Changes the libraries of `libraries.ts` as they load, so the SDK sees their work. What it installs
 * and the interceptors of the running SDK live on `globalThis`, as the register entry, the ES module
 * and the CommonJS builds of this package each have their own copy of this file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import Module from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIBRARIES, type LibraryFile } from './libraries.js';

export type AnyFunction = (this: unknown, ...args: unknown[]) => unknown;
export type Interceptable = Record<PropertyKey, unknown>;

/** Runs in place of a call of the library: `original` runs it. */
export type Interceptor = (original: AnyFunction, self: unknown, args: unknown[]) => unknown;

/** What the changes of `libraries.ts` are made with. */
export interface Tools {
  /** Makes `target[name]` ask the interceptor of `point` first. */
  intercept: (target: Interceptable | undefined, name: PropertyKey, point: string) => void;
  /** `original`, asking the interceptor of `point` first while there is one. */
  interceptable: (original: AnyFunction, point: string) => AnyFunction;
  /** Runs the interceptor of `point`, or `original` when there is none. */
  ask: (point: string, original: AnyFunction, self: unknown, args: unknown[]) => unknown;
}

interface Registry {
  interceptors: Map<string, Interceptor>;
  /** The libraries changed so far. */
  changed: Set<string>;
  /** The files that loaded too early for what they export to be replaced. */
  early: Set<number>;
  commonJs: boolean;
  modules: boolean;
  loaded(index: number, bindings: Record<string, unknown>): Record<string, unknown> | undefined;
}

const KEY = Symbol.for('probara.node.libraries');

interface CommonJsModule {
  exports: unknown;
  loaded: boolean;
}

interface ModuleInternals {
  _cache: Record<string, CommonJsModule | undefined>;
  prototype: {
    _compile: (this: CommonJsModule, code: string, filename: string, ...rest: unknown[]) => unknown;
  };
}

const CHANGED = Symbol.for('probara.node.changed');

function registry(): Registry {
  const holder = globalThis as unknown as Record<symbol, Registry | undefined>;
  return (holder[KEY] ??= {
    interceptors: new Map(),
    changed: new Set(),
    early: new Set(),
    commonJs: false,
    modules: false,
    loaded: (index, bindings) => change(LIBRARIES[index], bindings),
  });
}

const tools: Tools = {
  ask(point, original, self, args) {
    const interceptor = registry().interceptors.get(point);
    return interceptor === undefined
      ? Reflect.apply(original, self, args)
      : interceptor(original, self, args);
  },
  interceptable(original, point) {
    if (Object.hasOwn(original, CHANGED)) return original;
    const changed = function (this: unknown, ...args: unknown[]): unknown {
      return tools.ask(point, original, this, args);
    };
    for (const key of Reflect.ownKeys(original)) {
      const property = Object.getOwnPropertyDescriptor(original, key);
      if (key !== 'prototype' && property !== undefined) {
        Object.defineProperty(changed, key, property);
      }
    }
    return Object.defineProperty(changed, CHANGED, { value: true });
  },
  intercept(target, name, point) {
    const original = target?.[name];
    if (target === undefined || typeof original !== 'function') return;
    target[name] = tools.interceptable(original as AnyFunction, point);
  },
};

function change(
  file: LibraryFile | undefined,
  bindings: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (file === undefined) return undefined;
  try {
    registry().changed.add(file.library);
    return file.change(bindings, tools);
  } catch {
    return undefined;
  }
}

/** The files to change by the folder of their package: apps load thousands of others. */
const BY_FOLDER = new Map<string, number[]>();
LIBRARIES.forEach(({ library, folder = library }, index) => {
  const known = BY_FOLDER.get(folder);
  if (known === undefined) BY_FOLDER.set(folder, [index]);
  else known.push(index);
});

const IN_MODULES = '/node_modules/';

/** Whether the version of the package in `folder` publishes its work by itself. */
function publishes(folder: string, { publishesSince: since }: LibraryFile): boolean {
  if (since === undefined) return false;
  try {
    const manifest = readFileSync(join(folder, 'package.json'), 'utf8');
    const { version } = JSON.parse(manifest) as { version: string };
    const [major = 0, minor = 0] = version.split('.').map(Number);
    return major > since[0] || (major === since[0] && minor >= since[1]);
  } catch {
    return false;
  }
}

function indexOf(path: string): number {
  const normal = path.replaceAll('\\', '/');
  const at = normal.lastIndexOf(IN_MODULES);
  if (at === -1) return -1;
  const [scope = '', name = ''] = normal.slice(at + IN_MODULES.length).split('/', 2);
  const folder = scope.startsWith('@') ? `${scope}/${name}` : scope;
  const indexes = BY_FOLDER.get(folder) ?? [];
  return (
    indexes.find((index) => {
      const library = LIBRARIES[index] as LibraryFile;
      const { file, unlessBeside } = library;
      return (
        file.test(normal) &&
        (unlessBeside === undefined || !existsSync(join(dirname(path), unlessBeside))) &&
        !publishes(`${normal.slice(0, at)}${IN_MODULES}${folder}`, library)
      );
    }) ?? -1
  );
}

function changeExports(module: CommonJsModule, index: number): void {
  const { exports } = module;
  const named = typeof exports === 'object' && exports !== null ? exports : {};
  const replaced = change(LIBRARIES[index], { ...named, default: exports });
  for (const [name, value] of Object.entries(replaced ?? {})) {
    try {
      if (name === 'default') module.exports = value;
      else (exports as Record<string, unknown>)[name] = value;
    } catch {
      // An export that cannot be replaced stays as it is.
    }
  }
}

/** Changes the CommonJS modules that load from now on, and those that already did. */
function hookCommonJs(): void {
  const { _cache, prototype } = Module as unknown as ModuleInternals;
  for (const [filename, module] of Object.entries(_cache)) {
    const index = indexOf(filename);
    if (index === -1 || module?.loaded !== true) continue;
    changeExports(module, index);
    if (LIBRARIES[index]?.replaces === true) registry().early.add(index);
  }
  const compile = prototype._compile;
  prototype._compile = function (code, filename, ...rest) {
    const result = compile.call(this, code, filename, ...rest);
    const index = indexOf(filename);
    if (index !== -1) changeExports(this, index);
    return result;
  };
}

/** Stands in a footer for the name a minified module declares what it exports with. */
const DECLARED = (name: string): string => `\0${name}\0`;

/** What is added to the end of an ES module, to hand over what it declares. */
function footerOf(index: number): string {
  const { bindings = [], minified } = LIBRARIES[index] ?? {};
  const names = bindings.map((name) => [name, minified === true ? DECLARED(name) : name] as const);
  const given = names.map(([name, own]) => `${name}:typeof ${own}==='undefined'?undefined:${own}`);
  const taken = names.map(([name, own]) => `if('${name}' in r)${own}=r.${name};`);
  return `\n;try{const r=globalThis[Symbol.for('probara.node.libraries')]?.loaded(${String(index)},{${given.join()}});if(r){${taken.join('')}}}catch{}`;
}

/** A footer with the names `source` declares; it runs in the thread of the loader too. */
function withDeclared(footer: string, source: string): string {
  return footer.replace(/\0(\w+)\0/g, (_mark, name: string) => {
    const [, own = name] = new RegExp(`([\\w$]+) as ${name}\\b`).exec(source) ?? [];
    return own;
  });
}

/** `source` with its constants that are `names` open to change; it runs in the loader's thread too. */
function withVariables(source: string, names: readonly string[] | undefined): string {
  return names === undefined
    ? source
    : source.replace(
        new RegExp(`^export const (?=(?:${names.join('|')}) =)`, 'gm'),
        'export let   ',
      );
}

interface LoadResult {
  format?: string | null;
  source?: unknown;
}

type RegisterHooks = (hooks: {
  load(
    url: string,
    context: unknown,
    next: (url: string, context: unknown) => LoadResult,
  ): LoadResult;
}) => unknown;

/** The hook of older versions of Node, which runs in a thread of its own. */
const LOADER = `
import { existsSync } from 'node:fs';
const withDeclared = ${withDeclared.toString()};
const withVariables = ${withVariables.toString()};
let files = [];
export function initialize(data) {
  files = data.map(([file, ...others]) => [new RegExp(file), ...others]);
}
export async function load(url, context, next) {
  const result = await next(url, context);
  if (result.format !== 'module' || !url.includes('/node_modules/')) return result;
  const path = decodeURIComponent(url);
  const found = files.find(([file]) => file.test(path));
  if (found === undefined || result.source == null) return result;
  if (found[2] !== undefined && existsSync(new URL(found[2], url))) return result;
  const { source } = result;
  const code = typeof source === 'string' ? source : new TextDecoder().decode(source);
  return { ...result, source: withVariables(code, found[3]) + withDeclared(found[1], code) };
}`;

/** The first minor version of each major whose synchronous hooks work with every kind of module. */
const FIRST_WITH_HOOKS: Readonly<Record<number, number>> = { 24: 13, 25: 1 };

function hasReliableHooks(): boolean {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  return major >= 24 && minor >= (FIRST_WITH_HOOKS[major] ?? 0);
}

function hookModules(): void {
  const { registerHooks } = Module as unknown as { registerHooks?: RegisterHooks };
  if (registerHooks === undefined || !hasReliableHooks()) {
    const files = LIBRARIES.map(({ file, unlessBeside, constants }, index) => [
      file.source,
      footerOf(index),
      unlessBeside,
      constants,
    ]);
    Module.register(`data:text/javascript,${encodeURIComponent(LOADER)}`, { data: files });
    return;
  }
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (result.format !== 'module' || !url.startsWith('file:')) return result;
      const index = indexOf(fileURLToPath(url));
      if (index === -1 || result.source === undefined || result.source === null) return result;
      const { source } = result;
      const code = typeof source === 'string' ? source : new TextDecoder().decode(source as Buffer);
      const opened = withVariables(code, LIBRARIES[index]?.constants);
      return { ...result, source: opened + withDeclared(footerOf(index), code) };
    },
  });
}

/**
 * Starts changing the libraries that load from now on: the CommonJS ones, and with `modules` the
 * ES modules too, which only works before the app loads them.
 */
export function installLoadHooks({ modules }: { modules: boolean }): void {
  const state = registry();
  if (!state.commonJs) {
    state.commonJs = true;
    hookCommonJs();
  }
  if (modules && !state.modules) {
    state.modules = true;
    hookModules();
  }
}

/** Where the packages that publish their work keep the file that says so. */
const SOURCE_FOLDERS = ['lib', 'built', 'src', 'dist/lib/client'];

/** Whether the app has a version of the library that has to be changed to be seen. */
function isInstalled(file: LibraryFile): boolean {
  const { library, unlessBeside } = file;
  let from = dirname(process.argv[1] ?? process.cwd());
  for (;;) {
    const folder = join(from, 'node_modules', library);
    if (existsSync(folder)) {
      return (
        !publishes(folder, file) &&
        (unlessBeside === undefined ||
          !SOURCE_FOLDERS.some((sources) => existsSync(join(folder, sources, unlessBeside))))
      );
    }
    if (dirname(from) === from) return false;
    from = dirname(from);
  }
}

/**
 * The files of the ES modules and scripts of this process. Listing them takes the inspector about
 * 100 ms in a large app.
 */
function loadedFiles(): string[] {
  const files: string[] = [];
  const session = new Session();
  session.connect();
  try {
    session.on('Debugger.scriptParsed', ({ params: { url } }) => {
      if (url.startsWith('file:') && url.includes('/node_modules/')) files.push(fileURLToPath(url));
    });
    session.post('Debugger.enable');
    session.post('Debugger.disable');
  } finally {
    session.disconnect();
  }
  return files;
}

/** The libraries the enabled integrations follow that loaded before they could be changed. */
export function librariesLoadedEarly(isOn: (integration: string) => boolean): string[] {
  const { changed, early, modules } = registry();
  const found = new Set<string>();
  const add = (index: number): void => {
    const file = LIBRARIES[index];
    if (file !== undefined && isOn(file.integration)) found.add(file.library);
  };
  early.forEach(add);
  const isUnseen = (file: LibraryFile | undefined): file is LibraryFile =>
    file !== undefined && isOn(file.integration) && !changed.has(file.library);
  if (!modules && LIBRARIES.some((file) => isUnseen(file) && isInstalled(file))) {
    for (const index of new Set(loadedFiles().map(indexOf))) {
      if (isUnseen(LIBRARIES[index])) add(index);
    }
  }
  return [...found];
}

/** Sees the calls of `point` until the function returned is called. */
export function onCall(point: string, interceptor: Interceptor): () => void {
  const { interceptors } = registry();
  interceptors.set(point, interceptor);
  return () => {
    if (interceptors.get(point) === interceptor) interceptors.delete(point);
  };
}
