/**
 * A fake of the browser a Cypress spec runs in: the `Cypress` object, the `cy` chain, the root
 * hooks of the spec, the `console` of the frame and the global the support file publishes the
 * helpers on.
 *
 * The chain is the part that matters: Cypress runs what a command queues before the test goes on,
 * so `cy.task(…)` records its payload here and resolves with the answer the plugin gave it, and
 * `cy.then(…)` queues a callback that {@link FakeBrowser.flush} runs, in order, like Cypress
 * runs the commands of a test.
 */
import type { SnapPage } from '@probara/core/browser';
import type {
  BrowserConsole,
  CypressBrowser,
  CypressChain,
  Probara,
  SupportContext,
  SupportHooks,
} from '../../src/support-api.js';

/** One `cy.task('probara', …)`, and whether it was kept out of the Cypress log. */
export interface SentTask {
  name: string;
  payload: unknown;
  log: boolean | undefined;
}

/** What a task the browser sent carried: its kind, and its line (or its question). */
export interface SentPayload {
  kind: string;
  line?: Record<string, unknown>;
  base64?: string;
  text?: string;
  titlePath?: string[];
  file?: string;
}

export interface FakeBrowser {
  /** The context the support file takes everything it needs from. */
  context: SupportContext;
  /** Every task a helper sent, in order. */
  sent: SentTask[];
  /** What each task carried, in order. */
  payloads(): SentPayload[];
  /** The lines of the transport, in order (a `select` carries none). */
  lines(): Record<string, unknown>[];
  /** The `console` of the frame, whose methods the capture wraps. */
  console: BrowserConsole & Record<string, unknown>;
  /** Everything written with the console since the fake made it, in order. */
  written: string[];
  /** The warnings the support file logged on the console itself. */
  warnings: string[];
  /** The tests whose root `beforeEach` called `this.skip()`, as their title paths. */
  skipped: string[][];
  /** The helpers the support file published. */
  helpers(): Probara;
  /** What the plugin exposed only now, as one that wrote `config.expose` after the frame loaded. */
  reveal(): void;
  /** Runs every root `before` of the spec. */
  before(): void;
  /** Runs every root `beforeEach`, with `currentTest` the test that is about to run. */
  beforeEach(titlePath?: readonly string[]): void;
  /** Runs every root `afterEach`. */
  afterEach(): void;
  /** Runs what `cy.then` and every other command queued, the way Cypress runs a test's commands. */
  flush(): void;
  /** Makes `Cypress.currentTest` hold nothing in a root `afterEach`, as a Cypress would not. */
  forgetCurrentTestInAfterEach(): void;
  /** The test the browser frame names now, as `Cypress.currentTest.titlePath`. */
  currentTest(): readonly string[] | undefined;
  /** A command the support file added with `Cypress.Commands.add`, as `cy.<name>` calls it. */
  command(name: string): (...args: unknown[]) => unknown;
  /** Runs what the commands queued as {@link flush} does, waiting for the promises a `cy.then` answers. */
  run(): Promise<void>;
  /** Every `cy.screenshot` of the frame. */
  screenshots: FakeCapture[];
  /** What was asked of the page, of its viewport and of Cypress's camera, in order. */
  asked: unknown[][];
  /** What the page says it waits for, instead of having settled. */
  waitFor(pending: string[]): void;
  /** Makes the test that runs a retry: `Cypress.currentRetry`. */
  retry(attempt: number): void;
}

/** One `cy.screenshot` of the fake frame. */
export interface FakeCapture {
  name: string;
  options: Record<string, unknown>;
  /** The element it is of, or `undefined` for the page. */
  subject: unknown;
}

/** The element `frame` answers: the area around an element, with its padding. */
export const FRAME = 'the frame around the element';

/** An element nobody sees, as `cy.get('.hidden')` yields it. */
export const HIDDEN = { 0: { nodeType: 1 }, length: 1, selector: '.hidden' };

/** An element seen only by its content, such as absolute children. */
export const ABSOLUTE = { 0: { nodeType: 1 }, length: 1, selector: '.absolute' };

/** What a fake browser knows of its page, its Cypress and its browser. */
export interface FakeBrowserFacts {
  href?: string;
  version?: string;
  browser?: unknown;
  retries?: unknown;
  /** Other keys of the Cypress config. */
  config?: Record<string, unknown>;
  /** What `Cypress.Screenshot.defaults()` set. */
  screenshot?: Record<string, unknown>;
  /** What the file `cy.readFile` reads holds, when it exists. */
  file?: string | undefined;
}

/** What the plugin exposes to a run that has one. */
export function settingsOf(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { version: '0.1.0', captureOutput: false, ...extra };
}

export function fakeBrowser({
  settings,
  revealLater,
  answer,
  facts = {},
}: {
  /** What `Cypress.expose('probara')` reads back; `undefined` for a run with no plugin. */
  settings?: unknown;
  /**
   * What `Cypress.expose('probara')` reads back only after {@link FakeBrowser.reveal}: a plugin that
   * filled `config.expose` after the support file had loaded, and the reason the helpers must not
   * decide they are off at load time.
   */
  revealLater?: unknown;
  /** The plugin's answer to a task, by its payload. */
  answer?: (payload: unknown) => unknown;
  /** The page's URL, `Cypress.version`, `Cypress.browser` and the `retries` of the config; none by default. */
  facts?: FakeBrowserFacts;
} = {}): FakeBrowser {
  const sent: SentTask[] = [];
  const written: string[] = [];
  const warnings: string[] = [];
  let revealed = false;
  const hooks: { before: (() => void)[]; beforeEach: (() => void)[]; afterEach: (() => void)[] } = {
    before: [],
    beforeEach: [],
    afterEach: [],
  };
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const screenshots: FakeCapture[] = [];
  const asked: unknown[][] = [];
  let pending: string[] = [];
  let viewport = { width: 800, height: 600 };
  /** The page side of a capture (`createSnapPage`), which its own tests run in real browsers. */
  const held: SnapPage = {
    hold: (context) => asked.push(['hold', context]),
    pending: () => pending,
    fix: () => asked.push(['fix']),
    conceal: () => undefined,
    cover: (targets, color) => asked.push(['cover', targets, color]),
    frame: (target) => {
      asked.push(['frame', target]);
      return FRAME;
    },
    look: (element) =>
      element === HIDDEN[0] ? undefined : element === ABSOLUTE[0] ? 'content' : 'itself',
    facts: () => ({
      viewport,
      document: { width: 800, height: 1600 },
      colorMode: 'light',
      mediaType: 'screen',
      userAgent: 'Mozilla/5.0',
      url: facts.href ?? 'about:blank',
    }),
    restore: () => asked.push(['restore']),
  };
  const browser: CypressBrowser = {
    spec: { relative: 'cypress/e2e/cart.cy.js' },
    currentTest: undefined,
    currentRetry: 0,
    config: (key: string) =>
      key === 'viewportWidth'
        ? 1000
        : key === 'viewportHeight'
          ? 660
          : key === 'retries'
            ? facts.retries
            : facts.config?.[key],
    ...(facts.version === undefined ? {} : { version: facts.version }),
    ...(facts.browser === undefined ? {} : { browser: facts.browser as CypressBrowser['browser'] }),
    Commands: {
      add: (name, _options, command) => {
        commands.set(name, command);
      },
    },
    Screenshot: { getConfig: () => facts.screenshot ?? {} },
    expose: (key: string) =>
      key === 'probara' ? (revealed ? (revealLater ?? settings) : settings) : undefined,
  };
  const console_: BrowserConsole & Record<string, unknown> = {
    log: (...args: unknown[]) => written.push(`log: ${args.map(String).join(' ')}`),
    info: (...args: unknown[]) => written.push(`info: ${args.map(String).join(' ')}`),
    debug: (...args: unknown[]) => written.push(`debug: ${args.map(String).join(' ')}`),
    warn: (...args: unknown[]) => written.push(`warn: ${args.map(String).join(' ')}`),
    error: (...args: unknown[]) => written.push(`error: ${args.map(String).join(' ')}`),
  };
  /** What the commands of the chain queued, in order: what `flush` runs. */
  const queued: (() => void)[] = [];
  /** The subject the last command resolved with, like Cypress's chain. */
  let subject: unknown;
  /** The element `cy.wrap` gave the next command. */
  let wrapped: unknown;
  let published: Probara | undefined;
  let clock = 1_000;
  let forgetAfterEach = false;

  const chain: CypressChain = {
    task(name, payload, options) {
      sent.push({ name, payload, log: options?.log });
      queued.push(() => {
        subject = answer === undefined ? undefined : answer(payload);
      });
      return chain;
    },
    then(...given: unknown[]) {
      const callback = given.at(-1) as (subject: unknown) => unknown;
      if (typeof callback !== 'function') throw new TypeError('the callback comes last');
      queued.push(() => {
        // What a callback queues runs before what the test queued after it.
        const later = queued.splice(0);
        subject = callback(subject);
        queued.push(...later);
      });
      return chain;
    },
    window() {
      queued.push(() => {
        subject = {};
      });
      return chain;
    },
    readFile() {
      queued.push(() => {
        subject = facts.file ?? null;
      });
      return chain;
    },
    should(callback) {
      queued.push(() => {
        callback(subject);
      });
      return chain;
    },
    wrap(value) {
      queued.push(() => {
        subject = value;
        wrapped = value;
      });
      return chain;
    },
    viewport(width, height) {
      queued.push(() => {
        viewport = { width, height };
        asked.push(['viewport', width, height]);
      });
      return chain;
    },
    screenshot(name, options = {}) {
      queued.push(() => {
        const { onBeforeScreenshot, onAfterScreenshot } = options as {
          onBeforeScreenshot?: (element: unknown) => void;
          onAfterScreenshot?: (element: unknown, props: { path: string }) => void;
        };
        onBeforeScreenshot?.(wrapped);
        asked.push(['screenshot']);
        screenshots.push({ name, options, subject: wrapped });
        onAfterScreenshot?.(wrapped, { path: `/work/app/cypress/screenshots/${name}.png` });
        subject = undefined;
        wrapped = undefined;
      });
      return chain;
    },
  };

  const context: SupportContext = {
    cypress: () => browser,
    cy: () => chain,
    hooks: (): SupportHooks => ({
      before: (fn) => hooks.before.push(fn),
      beforeEach: (fn) => hooks.beforeEach.push(fn),
      afterEach: (fn) => hooks.afterEach.push(fn),
    }),
    console: () => console_,
    warn: (message) => warnings.push(message),
    now: () => (clock += 5),
    snapPage: () => held,
    windowSize: () => ({ width: 1280, height: 720 }),
    uuid: () => `step-${String(clock)}`,
    publish: (given) => {
      published = given;
    },
  };

  const fake: FakeBrowser = {
    context,
    sent,
    console: console_,
    written,
    warnings,
    skipped: [],
    payloads: () => sent.map((each) => each.payload as SentPayload),
    lines: () =>
      sent.map((each) => (each.payload as SentPayload).line).filter((line) => line !== undefined),
    helpers: () => {
      if (published === undefined) throw new Error('the support file published nothing');
      return published;
    },
    reveal: () => {
      revealed = true;
    },
    before: () => {
      for (const fn of hooks.before) fn();
    },
    beforeEach: (titlePath) => {
      browser.currentTest = { titlePath: [...(titlePath ?? ['Cart', 'adds an item'])] };
      // Mocha's own context of a hook: `this.skip()` is how a `beforeEach` skips its test.
      for (const fn of hooks.beforeEach)
        fn.call({
          skip: () => {
            fake.skipped.push([...(titlePath ?? ['Cart', 'adds an item'])]);
          },
        });
    },
    afterEach: () => {
      for (const fn of hooks.afterEach) fn();
      if (forgetAfterEach) browser.currentTest = undefined;
    },
    flush: () => {
      while (queued.length > 0) (queued.shift() as () => void)();
    },
    forgetCurrentTestInAfterEach: () => {
      forgetAfterEach = true;
    },
    currentTest: () => browser.currentTest?.titlePath,
    command: (name) => {
      const command = commands.get(name);
      if (command === undefined) throw new Error(`the support file added no cy.${name}`);
      return command;
    },
    run: async () => {
      while (queued.length > 0) {
        (queued.shift() as () => void)();
        subject = await subject;
      }
    },
    screenshots,
    asked,
    waitFor: (what) => {
      pending = what;
    },
    retry: (attempt) => {
      browser.currentRetry = attempt;
    },
  };
  return fake;
}
