/**
 * `cy.probaraSnap(name)`: a screenshot of the page under test for Probara Snap. Cypress takes it (`cy.screenshot`),
 * once the page settled and while core holds it still (`createSnapPage`), and the plugin gets it as two files of the
 * attempt (a description, then the PNG by its path), the way `probara.attach()` hands any file over. Runs in the spec
 * frame: no Node import.
 */
import type { BrowserAttachment, BrowserIdentity, ProbaraSettings } from './browser-message.js';
import {
  checkSnapName,
  checkSnapOptions,
  duplicateSnapName,
  hiddenSnapElement,
  settleSnapPage,
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_MASK_COLOR,
  SNAP_MASK_SELECTORS,
  SNAP_NAME,
  snapFactsOf,
  snapPaddingOf,
  snapViewportsOf,
  waitForSnapLook,
  withSnapDefaults,
  type ProbaraSnapOptions as PageSnapOptions,
  type SnapArea,
  type SnapDescription,
  type SnapLook,
  type SnapPage,
  type SnapPageFacts,
} from '@probara/core/browser';
import { probaraOptionsOf } from './reporter-options.js';
import type { CypressBrowser, SupportContext } from './support-api.js';

/** The hooks of Cypress's own `cy.screenshot`. */
export interface SnapScreenshotHooks {
  /** Called right before the picture, with the page held still. */
  onBeforeScreenshot?: ((element: unknown) => void) | undefined;
  /** Called right after the picture, with the page as it was, and what Cypress says of the file. */
  onAfterScreenshot?: ((element: unknown, props: { path: string }) => void) | undefined;
}

/** Options of `cy.probaraSnap`. */
export interface ProbaraSnapOptions extends PageSnapOptions, SnapScreenshotHooks {
  /** The part of the page to capture, in CSS pixels. */
  clip?: SnapArea | undefined;
}

/** The folder of `screenshotsFolder` the captures go to: what tells them from the screenshots of a failure. */
export const SNAP_FOLDER = 'probara-snap';

/** The warning of a capture in a run without the plugin: nobody would send it. */
export const SNAP_NO_PLUGIN =
  'cy.probaraSnap() takes no screenshot: the Cypress config registers no plugin of @probara/cypress-reporter (probaraNodeEvents)';

/** The error of the same capture when the reporter options say that a missing one fails the run. */
export const SNAP_PLUGIN_REQUIRED = `${SNAP_NO_PLUGIN}, and snapFailOnUploadFailure asks to fail`;

/** Whether the reporter options, the only ones a browser sees without the plugin, ask to fail; the variables are asked for after. */
function mustSend(cypress: CypressBrowser | undefined): boolean {
  if (cypress?.config?.('isInteractive') === true) return false;
  const options = probaraOptionsOf(cypress?.config?.('reporterOptions'));
  const { snapFailOnUploadFailure, snap, enabled } = (options ?? {}) as Record<string, unknown>;
  return snapFailOnUploadFailure === true && snap !== false && enabled !== false;
}

/** What the browser cannot read by itself. */
const SWITCHES = 'node -p "[process.env.PROBARA_ENABLED, process.env.PROBARA_SNAP].join()"';

/** Whether a variable turned the reports or Snap off, by what `SWITCHES` printed. */
function isOff(printed: unknown): boolean {
  const { stdout } = (printed ?? {}) as { stdout?: unknown };
  if (typeof stdout !== 'string') return false;
  return stdout
    .split(',')
    .some((value) => ['false', '0', 'no', 'off'].includes(value.trim().toLowerCase()));
}

/** How long the page has to settle when `timeout` is unset. */
const SETTLE_MS = 10_000;
/** How much longer than the page Cypress waits, so the error is the one that says what is pending. */
const SETTLE_MARGIN_MS = 5_000;

const QUIET = { log: false };

function fail(message: string): never {
  throw new TypeError(`probaraSnap(): ${message}`);
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** The retries of the test in a `cypress run`: the `retries` of the config, a number or its `runMode`. */
function retriesOf(cypress: CypressBrowser): number | undefined {
  const retries = cypress.config?.('retries');
  if (retries === null) return 0;
  const count = typeof retries === 'object' ? (retries as { runMode?: unknown }).runMode : retries;
  if (count === null) return 0;
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : undefined;
}

/** What Cypress says of the capture: the browser version, Cypress itself and the retries. */
function factsOf(
  cypress: CypressBrowser,
): Pick<SnapDescription, 'browserVersion' | 'automationLibrary' | 'retries'> {
  const browserVersion = cypress.browser?.version;
  const { version } = cypress;
  const retries = retriesOf(cypress);
  return {
    ...(nonBlank(browserVersion) ? { browserVersion } : {}),
    ...(nonBlank(version) ? { automationLibrary: { name: 'cypress', version } } : {}),
    ...(retries === undefined ? {} : { retries }),
  };
}

/** Whether a command yielded elements: `cy.visit()` yields a window, and `cy.document()` a document. */
function isElements(subject: unknown): boolean {
  return (subject as { 0?: { nodeType?: unknown } } | null | undefined)?.[0]?.nodeType === 1;
}

/** What one attempt of a test took so far: a retry takes its screenshots again. */
interface Taken {
  attempt: number;
  names: Set<string>;
}

/**
 * Adds `cy.probaraSnap` to the frame. `settings` reads what the plugin exposed, and `identityOf` names the spec and
 * the test that runs. Never throws; the command itself throws only what must fail its test: a wrong name or
 * option, a name used twice, a page that does not settle, or a capture Cypress did not take.
 */
export function installSnapCommand(
  context: SupportContext,
  settings: () => ProbaraSettings | undefined,
  identityOf: (context: SupportContext) => BrowserIdentity,
): void {
  const taken = new Map<string, Taken>();
  let warned = false;
  /** The attempts so far, for a Cypress without `currentRetry`. */
  let begun = 0;
  /** The page a capture holds still now. */
  let held: SnapPage | undefined;

  function release(): void {
    held?.restore();
    held = undefined;
  }

  function takenBy(identity: BrowserIdentity, attempt: number): Taken {
    const key = JSON.stringify([identity.file, identity.test]);
    const kept = taken.get(key);
    if (kept?.attempt === attempt) return kept;
    const next = { attempt, names: new Set<string>() };
    taken.set(key, next);
    return next;
  }

  function probaraSnap(subject: unknown, name: unknown, given: ProbaraSnapOptions = {}): void {
    checkSnapName(name);
    const known = settings();
    const options = withSnapDefaults(given, known?.snapDefaults);
    checkSnapOptions(options);
    const element = isElements(subject);
    const { clip, viewports } = options;
    const padding = options.padding === undefined ? undefined : snapPaddingOf(options.padding);
    if (padding !== undefined && !element) {
      fail("padding needs an element: cy.get('button').probaraSnap(name, { padding })");
    }
    if (clip !== undefined && element) fail('clip needs a page, not an element');
    const sizes = viewports === undefined ? [undefined] : snapViewportsOf(viewports);
    if (known === undefined) {
      if (mustSend(context.cypress())) {
        context
          .cy()
          ?.exec(SWITCHES, { ...QUIET, failOnNonZeroExit: false })
          .then(QUIET, (printed) => {
            if (!isOff(printed)) throw new Error(SNAP_PLUGIN_REQUIRED);
          });
        return;
      }
      if (!warned) context.warn(SNAP_NO_PLUGIN);
      warned = true;
      return;
    }
    const cypress = context.cypress();
    const cy = context.cy();
    if (!known.snap || cypress === undefined || cy === undefined) return;
    const identity = identityOf(context);
    const { names } = takenBy(identity, cypress.currentRetry ?? begun);
    if (names.has(name)) throw duplicateSnapName(name);
    const captureIndex = names.size;
    names.add(name);

    const timeout = options.timeout ?? SETTLE_MS;
    const mask = [...SNAP_MASK_SELECTORS, ...(options.mask ?? [])];
    const defaults = cypress.Screenshot?.getConfig?.() ?? {};
    const onBefore = options.onBeforeScreenshot ?? defaults.onBeforeScreenshot;
    const onAfter = options.onAfterScreenshot ?? defaults.onAfterScreenshot;
    /** Cypress takes only what the browser window shows of a page, unless it scrolls and joins the parts. */
    const wholePage = !element && clip === undefined && options.fullPage !== true;
    let original: SnapPageFacts['viewport'] | undefined;

    function send(description: SnapDescription, path: string): void {
      const draft = { ...identity, type: 'attachment' as const, name: SNAP_NAME };
      const said: BrowserAttachment = {
        kind: 'attachment',
        line: { ...draft, contentType: SNAP_CONTENT_TYPE, body: 'text' },
        text: JSON.stringify(description),
      };
      const image: BrowserAttachment = {
        kind: 'attachment',
        line: { ...draft, contentType: SNAP_IMAGE_CONTENT_TYPE, body: 'bytes' },
        path,
      };
      cy?.task('probara', said, QUIET);
      cy?.task('probara', image, QUIET);
    }

    if (viewports !== undefined) {
      cy.window(QUIET).then(QUIET, (window) => {
        original = context.snapPage(window).facts().viewport;
      });
    }
    for (const size of sizes) {
      if (size !== undefined) cy.viewport(size.width, size.height, QUIET);
      let facts: SnapPageFacts | undefined;
      let scrollY = 0;
      let tall = false;
      let look: SnapLook | undefined;
      cy.window(QUIET).then(
        { log: false, timeout: (element ? 2 : 1) * timeout + SETTLE_MARGIN_MS },
        async (window) => {
          release();
          const page = context.snapPage(window);
          held = page;
          const { viewport } = page.facts();
          scrollY = (window as { scrollY?: number }).scrollY ?? 0;
          tall = wholePage && viewport.height > (context.windowSize()?.height ?? Infinity);
          await settleSnapPage(
            {
              hold: () => {
                page.hold({
                  ...options,
                  fullPage: tall || options.fullPage === true,
                  viewports: viewports !== undefined,
                });
              },
              pending: () => page.pending(),
              fix: () => {
                page.fix();
              },
              restore: release,
            },
            timeout,
          );
          facts = page.facts();
          if (!element) return;
          look = await waitForSnapLook(() => page.look((subject as { 0: unknown })[0]), timeout);
          if (look === undefined) throw hiddenSnapElement(subject);
        },
      );
      cy.then(QUIET, () => {
        if (facts === undefined || held === undefined) return;
        const { viewport } = facts;
        const opened = context.windowSize();
        if (opened !== undefined && viewport.width > opened.width) {
          const message = `cy.probaraSnap("${name}"): the browser window is ${opened.width} pixels wide and the page ${viewport.width}, so Cypress cuts the screenshot: open a larger window (before:browser:launch)`;
          cy.task(
            'probara',
            { kind: 'line', line: { ...identity, type: 'warning', message } },
            QUIET,
          );
        }
        const part = tall ? { x: 0, y: scrollY, ...viewport } : clip;
        const framed =
          padding === undefined && look !== 'content'
            ? subject
            : held.frame({
                element: (subject as { 0: unknown })[0],
                padding:
                  padding === undefined
                    ? [0]
                    : [padding.top, padding.right, padding.bottom, padding.left],
              });
        let path: string | undefined;
        (element ? cy.wrap(framed, QUIET) : cy)
          .screenshot(`${SNAP_FOLDER}/${context.uuid()}`, {
            capture: tall || options.fullPage === true ? 'fullPage' : 'viewport',
            overwrite: true,
            log: false,
            disableTimersAndAnimations: options.animations !== 'allow',
            ...(part === undefined ? {} : { clip: part }),
            onBeforeScreenshot: (captured: unknown) => {
              onBefore?.(captured);
              held?.cover(mask, options.maskColor ?? SNAP_MASK_COLOR);
            },
            onAfterScreenshot: (captured: unknown, props: { path: string }) => {
              release();
              path = props.path;
              onAfter?.(captured, props);
            },
          })
          .then(QUIET, () => {
            if (path === undefined) throw new Error('probaraSnap(): Cypress took no screenshot');
            send({ name, captureIndex, ...snapFactsOf(options, facts), ...factsOf(cypress) }, path);
          });
      });
    }
    if (viewports !== undefined) {
      cy.then(QUIET, () => {
        if (original !== undefined) cy.viewport(original.width, original.height, QUIET);
      });
    }
  }

  try {
    context
      .cypress()
      ?.Commands?.add(
        'probaraSnap',
        { prevSubject: 'optional' },
        probaraSnap as (...args: unknown[]) => unknown,
      );
    // A capture Cypress could not take leaves the page held: the failed test gives it back.
    const hooks = context.hooks();
    hooks?.afterEach(release);
    hooks?.beforeEach(() => {
      begun += 1;
    });
  } catch {
    // A frame that already has the command (a support file loaded twice) keeps the one it has.
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Cypress declares its commands in this namespace
  namespace Cypress {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars -- Cypress's own signature, which a merged declaration repeats
    interface Chainable<Subject = any> {
      /**
       * Takes a screenshot of the page for Probara Snap, or of the element the command before it yields, once the
       * page settled and while it is held still. The name is unique within the test. Needs the plugin (`probaraNodeEvents`).
       */
      probaraSnap(name: string, options?: ProbaraSnapOptions): Chainable<void>;
    }
  }
}
