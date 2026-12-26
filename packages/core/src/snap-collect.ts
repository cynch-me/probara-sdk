/**
 * The Node side of an adapter's `probaraSnap`: the screenshots of an execution, taken out of the
 * attachments of its result (the description and the PNG the browser handed over, see
 * `snap-transport.ts`) and given the test that took them, as `uploadSnapScreenshots` sends them.
 * They are never result attachments.
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { buildAutomationKey } from './automation-key.js';
import type { SnapScreenshotInput } from './snap.js';
import { identityOf } from './snap-contract.js';
import {
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_TEXT_CONTENT_TYPE,
  snapPageUrl,
  type SnapDescription,
} from './snap-transport.js';
import type { SnapTool } from './snap-options.js';
import type { AttachmentInput } from './attachments.js';
import type { TestResultInput } from './result.js';

/** The most a screenshot says about its test: the limits of the Snap API. */
const MAX_TITLE_SEGMENTS = 50;
const MAX_TEXT_LENGTH = 1024;
const MAX_CASE_IDS = 20;

/** What a test says of itself, and where. */
export interface SnapAnnotation {
  type: string;
  description?: string | undefined;
  /** The file that declares it, and the line from 1. */
  file?: string | undefined;
  line?: number | undefined;
}

/** What an adapter knows of the execution a result is of. */
export interface SnapExecution {
  /** Zero-based retry of the execution. */
  retry: number;
  /** The project of the runner, when its config has several: the same test in another one takes other screenshots. */
  project?: string | undefined;
  /** The root the automation keys are relative to. */
  rootDir?: string | undefined;
  /** The browser the test ran in, such as `chromium`. */
  browser?: string | undefined;
  browserVersion?: string | undefined;
  /** The test framework that drove the browser, such as `vitest`. */
  automationLibrary?: SnapTool | undefined;
  /** Where the test is declared in its file, from 1. */
  line?: number | undefined;
  column?: number | undefined;
  /** How many times the test may be retried. */
  retries?: number | undefined;
  annotations?: readonly SnapAnnotation[] | undefined;
  tags?: readonly string[] | undefined;
}

const SNAP_CONTENT_TYPES = [
  SNAP_CONTENT_TYPE,
  SNAP_IMAGE_CONTENT_TYPE,
  SNAP_TEXT_CONTENT_TYPE,
] as const;

/** Whether an attachment belongs to a capture of `probaraSnap`: never one of the result. */
export function isSnapAttachment({ contentType }: { contentType?: string | undefined }): boolean {
  return (SNAP_CONTENT_TYPES as readonly unknown[]).includes(contentType);
}

function textOf({ body, path }: AttachmentInput): string | undefined {
  if (typeof body === 'string') return body;
  if (body !== undefined) return Buffer.from(body).toString('utf8');
  if (path === undefined) return undefined;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function descriptionOf(attachment: AttachmentInput): SnapDescription | undefined {
  try {
    const parsed = JSON.parse(textOf(attachment) ?? '') as SnapDescription | null;
    return typeof parsed === 'object' && parsed !== null && typeof parsed.name === 'string'
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/** The file of a test as its key names it: relative to the root, with forward slashes. */
function fileOf(file: string, rootDir: string | undefined): string {
  const local = rootDir !== undefined && isAbsolute(file) ? relative(rootDir, file) : file;
  return local.split(sep).join('/').slice(0, MAX_TEXT_LENGTH);
}

/** The test of a screenshot: its key and cases as the report sends them, the attempt, and where it is declared. */
export function snapTestOf(
  input: TestResultInput,
  { retry, project, rootDir, line, column, retries, annotations, tags }: SnapExecution,
): NonNullable<SnapScreenshotInput['test']> {
  const { identity } = input;
  const ids = [
    ...(input.caseDisplayId === undefined ? [] : [input.caseDisplayId]),
    ...(input.caseDisplayIds ?? []),
  ].slice(0, MAX_CASE_IDS);
  return {
    automationKey:
      input.automationKey ?? buildAutomationKey(identity, rootDir === undefined ? {} : { rootDir }),
    ...(project === undefined || project.trim() === '' ? {} : { project: project.trim() }),
    ...(ids.length === 0 ? {} : { caseDisplayIds: ids }),
    titlePath: identity.titlePath
      .slice(0, MAX_TITLE_SEGMENTS)
      .map((segment) => segment.slice(0, MAX_TEXT_LENGTH)),
    ...(identity.file === undefined ? {} : { file: fileOf(identity.file, rootDir) }),
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    retry,
    ...(retries === undefined ? {} : { retries }),
    ...(annotations === undefined || annotations.length === 0
      ? {}
      : {
          annotations: annotations.map(({ type, description, file, line }) => ({
            type,
            ...(description === undefined ? {} : { description }),
            ...(file === undefined ? {} : { file: fileOf(file, rootDir) }),
            ...(line === undefined ? {} : { line }),
          })),
        }),
    ...(tags === undefined || tags.length === 0 ? {} : { tags: [...tags] }),
  };
}

function toolOf(tool: unknown): SnapTool | undefined {
  if (typeof tool !== 'object' || tool === null) return undefined;
  const { name, version } = tool as Record<string, unknown>;
  return typeof name === 'string' && typeof version === 'string' ? { name, version } : undefined;
}

/** What the description of a screenshot and its execution say of its page, browser and framework. */
function factsOf(
  description: SnapDescription,
  execution: SnapExecution,
): Omit<SnapScreenshotInput, 'test'> {
  const { url: page, automationLibrary: library, ...facts } = description;
  delete facts.retries;
  delete facts.captureIndex;
  const url = snapPageUrl(page);
  const browser = facts.browser ?? execution.browser;
  const browserVersion = facts.browserVersion ?? execution.browserVersion;
  const automationLibrary = toolOf(library) ?? execution.automationLibrary;
  return {
    ...facts,
    ...(browser === undefined ? {} : { browser }),
    ...(browserVersion === undefined ? {} : { browserVersion }),
    ...(url === undefined ? {} : { url }),
    ...(automationLibrary === undefined ? {} : { automationLibrary }),
  };
}

/** What an attachment holds, as a screenshot carries it: its bytes, or its file. */
function contentOf({ body, path }: AttachmentInput): Pick<SnapScreenshotInput, 'body' | 'path'> {
  if (path !== undefined) return { path };
  return { body: typeof body === 'string' ? Buffer.from(body) : body };
}

/**
 * The captures among the attachments of one attempt, in order: each description with the PNG or the text that follows
 * it. A description that cannot be read, or that nothing follows, is left out.
 */
export function snapCapturesOf(
  attachments: readonly AttachmentInput[],
  test: NonNullable<SnapScreenshotInput['test']>,
  execution: SnapExecution = { retry: 0 },
): SnapScreenshotInput[] {
  const captures: SnapScreenshotInput[] = [];
  for (const [index, attachment] of attachments.entries()) {
    if (attachment.contentType !== SNAP_CONTENT_TYPE) continue;
    const description = descriptionOf(attachment);
    const content = attachments[index + 1];
    if (description === undefined || content === undefined) continue;
    if (!isSnapAttachment(content) || content.contentType === SNAP_CONTENT_TYPE) continue;
    if (content.path === undefined && content.body === undefined) continue;
    const { retries, captureIndex } = description;
    captures.push({
      ...factsOf(description, execution),
      ...contentOf(content),
      test: {
        ...test,
        ...(typeof retries === 'number' ? { retries } : {}),
        captureIndex: captureIndex ?? captures.length,
      },
    });
  }
  return captures;
}

/** The result without its Snap attachments, and the captures they were. */
export function snapsOf(
  input: TestResultInput,
  execution: SnapExecution,
): { input: TestResultInput; screenshots: SnapScreenshotInput[] } {
  const all = input.attachments ?? [];
  if (!all.some(isSnapAttachment)) return { input, screenshots: [] };
  const kept = all.filter((attachment) => !isSnapAttachment(attachment));
  const rest: TestResultInput = { ...input, attachments: kept };
  if (kept.length === 0) delete rest.attachments;
  return {
    input: rest,
    screenshots: snapCapturesOf(all, snapTestOf(input, execution), execution),
  };
}

/**
 * The screenshots of a test after one more attempt: of each one, the last attempt that took it, so what only an earlier
 * attempt reached is kept. The screenshot of a failure is of its attempt, so every one is kept.
 */
export function keepLastTaken(
  earlier: readonly SnapScreenshotInput[],
  latest: readonly SnapScreenshotInput[],
): SnapScreenshotInput[] {
  const taken = new Set(latest.map(identityOf));
  return [...earlier.filter((each) => !taken.has(identityOf(each))), ...latest];
}
