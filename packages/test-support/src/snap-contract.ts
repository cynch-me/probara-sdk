/** What the Snap API of Probara refuses of a screenshot and of the body of a file, as the server does. */

export const SNAP_SHA256 = /^[0-9a-f]{64}$/;
const BUILD_NAME = /^(?=.*[\p{L}\p{N}\p{P}\p{S}])(?:[\p{L}\p{M}\p{N}\p{P}\p{S} ]|\u200C|\u200D)+$/u;
const MAX_BUILD_NAME = 100;

/** The name of a build as Probara keeps it, or `undefined` when it refuses it: `SnapBuildNameSchema` of the server. */
export function snapBuildNameOf(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.trim() : '';
  const kept = name.length > MAX_BUILD_NAME ? '' : name.normalize('NFC');
  return BUILD_NAME.test(kept) ? kept : undefined;
}
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Where the IHDR chunk of a PNG holds its width, then its height: after the signature, the length and the type. */
const PNG_WIDTH_OFFSET = 16;
const PNG_HEADER_LENGTH = 24;

/** The size a PNG declares in its header; nothing for a body that is no PNG, or one cut before it. */
export function pngSizeOf(raw: Buffer): { width?: number; height?: number } {
  if (raw.length < PNG_HEADER_LENGTH) return {};
  if (!raw.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return {};
  return {
    width: raw.readUInt32BE(PNG_WIDTH_OFFSET),
    height: raw.readUInt32BE(PNG_WIDTH_OFFSET + 4),
  };
}

const TEXT_TYPES = [
  'text/plain',
  'application/json',
  'application/yaml',
  'text/yaml',
  'application/xml',
  'text/xml',
  'text/html',
  'text/markdown',
  'text/css',
  'application/javascript',
  'text/javascript',
];
const DIFF_PRESETS: readonly unknown[] = ['strict', 'sensitive', 'standard', 'tolerant', 'relaxed'];

const ANTIALIASING: readonly unknown[] = ['classic', 'subpixel', 'off'];
const DIFF_AREA = /^(?:\d+(?:\.\d+)?(?:px|%)|min\(\s*\d+(?:\.\d+)?px\s*,\s*\d+(?:\.\d+)?%\s*\))$/;

function isUtf8(raw: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(raw);
    return true;
  } catch {
    return false;
  }
}

/** The type of the body of a file: an image or a ZIP by its bytes, a text by its declared type. */
export function snapFileType(raw: Buffer, declared: string): string | undefined {
  const ascii = (offset: number, length: number) =>
    raw.subarray(offset, offset + length).toString('latin1');
  if (raw.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'image/png';
  if (raw.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  if (ascii(4, 4) === 'ftyp' && /avi[fs]/.test(ascii(8, 56))) return 'image/avif';
  if (ascii(0, 4) === 'PK\u0003\u0004') return 'application/zip';
  const type = declared.split(';')[0]?.trim().toLowerCase() ?? '';
  return TEXT_TYPES.includes(type) && isUtf8(raw) && !raw.includes(0) ? type : undefined;
}

/** The reason the server refuses the body of a file with, or `undefined` for one it takes. */
export function snapFileProblem(
  raw: Buffer,
  upload: { type: string; contentLength?: number; sha256: string },
  sha256: string,
): string | undefined {
  if (upload.contentLength === undefined || upload.contentLength < 1) {
    return 'content_length_required';
  }
  if (raw.length > MAX_FILE_BYTES) return 'file_too_large';
  if (snapFileType(raw, upload.type) === undefined) return 'content_signature_mismatch';
  return upload.sha256 === sha256 ? undefined : 'sha256_mismatch';
}

function snapText(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.trim() !== '' && value.trim().length <= max;
}

function snapTool(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { name, version } = value as Record<string, unknown>;
  return snapText(name, 128) && snapText(version, 64);
}

function snapInteger(value: unknown, least: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= least;
}

function snapPageUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return false;
  return ['http:', 'https:'].includes(new URL(value).protocol);
}

function snapAnnotations(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 20 &&
    value.every((annotation: unknown) => {
      if (typeof annotation !== 'object' || annotation === null) return false;
      const { type, description, file, line } = annotation as Record<string, unknown>;
      return (
        snapText(type, 128) &&
        (description === undefined ||
          (typeof description === 'string' && description.length <= 2048)) &&
        (file === undefined || (typeof file === 'string' && file.length <= 1024)) &&
        (line === undefined || snapInteger(line, 1))
      );
    })
  );
}

function snapTags(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 50 && value.every((tag) => snapText(tag, 128));
}

function snapTexts(value: unknown, most: number, max: number): boolean {
  return Array.isArray(value) && value.length <= most && value.every((text) => snapText(text, max));
}

function snapSize(value: unknown, max: number): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { width, height } = value as Record<string, unknown>;
  return [width, height].every((side) => snapInteger(side, 1) && (side as number) <= max);
}

function snapDiff(value: unknown): boolean {
  if (DIFF_PRESETS.includes(value)) return true;
  const { detectors, antialiasing } = (value ?? {}) as Record<string, unknown>;
  return (
    (antialiasing === undefined || ANTIALIASING.includes(antialiasing)) &&
    Array.isArray(detectors) &&
    detectors.length >= 1 &&
    detectors.length <= 8 &&
    detectors.every((detector: unknown) => {
      const { colorThreshold, minDiffArea } = (detector ?? {}) as Record<string, unknown>;
      return (
        typeof colorThreshold === 'number' &&
        colorThreshold >= 0 &&
        colorThreshold <= 1 &&
        typeof minDiffArea === 'string' &&
        DIFF_AREA.test(minDiffArea)
      );
    })
  );
}

function snapStory(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { id, title, name, componentFile, tags, play, mode } = value as Record<string, unknown>;
  const optional = (text: unknown, max: number) => text === undefined || snapText(text, max);
  return (
    snapText(id, 512) &&
    optional(title, 512) &&
    optional(name, 255) &&
    optional(componentFile, 1024) &&
    optional(mode, 128) &&
    (tags === undefined || snapTags(tags)) &&
    (play === undefined || typeof play === 'boolean')
  );
}

/** The first field of a screenshot the Snap API refuses, besides its name and its digest. */
export function snapScreenshotProblem(entry: Record<string, unknown>): string | undefined {
  const checks: [string, unknown, (value: unknown) => boolean][] = [
    ['threshold', entry['threshold'], () => false],
    [
      'kind',
      entry['kind'],
      (kind) => ['image', 'text', 'aria', 'failure'].includes(kind as string),
    ],
    ['parentName', entry['parentName'], (name) => entry['kind'] === 'aria' && snapText(name, 255)],
    ['repeat', entry['repeat'], (value) => snapInteger(value, 0) && (value as number) <= 1000],
    ['trace', entry['trace'], (value) => typeof value === 'string' && SNAP_SHA256.test(value)],
    ['diff', entry['diff'], snapDiff],
    ['description', entry['description'], (value) => snapText(value, 2000)],
    ['tags', entry['tags'], snapTags],
    ['locale', entry['locale'], (value) => snapText(value, 64)],
    ['mediaType', entry['mediaType'], (value) => value === 'screen' || value === 'print'],
    ['document', entry['document'], (value) => snapSize(value, 1_000_000)],
    ['viewport', entry['viewport'], (value) => snapSize(value, 20_000)],
    ['story', entry['story'], snapStory],
    ['browser', entry['browser'], (value) => snapText(value, 64)],
    ['browserVersion', entry['browserVersion'], (value) => snapText(value, 64)],
    ['url', entry['url'], snapPageUrl],
    ['sdk', entry['sdk'], snapTool],
    ['automationLibrary', entry['automationLibrary'], snapTool],
  ];
  const test = entry['test'];
  if (typeof test === 'object' && test !== null) {
    const fields = test as Record<string, unknown>;
    checks.push(
      ['test.automationKey', fields['automationKey'], (value) => snapText(value, 1024)],
      ['test.project', fields['project'], (value) => snapText(value, 255)],
      ['test.file', fields['file'], (value) => snapText(value, 1024)],
      ['test.titlePath', fields['titlePath'], (value) => snapTexts(value, 50, 1024)],
      ['test.caseDisplayIds', fields['caseDisplayIds'], (value) => snapTexts(value, 20, 64)],
      ['test.line', fields['line'], (value) => snapInteger(value, 1)],
      ['test.column', fields['column'], (value) => snapInteger(value, 1)],
      ['test.retries', fields['retries'], (value) => snapInteger(value, 0)],
      ['test.annotations', fields['annotations'], snapAnnotations],
      ['test.tags', fields['tags'], snapTags],
    );
  }
  return checks.find(([, value, valid]) => value !== undefined && !valid(value))?.[0];
}

/** What makes a screenshot one of its build: its test and its project, name, browser, viewport, color mode, kind and repeat. */
export function snapIdentityOf(screenshot: Record<string, unknown>): string {
  const { name, browser, viewport, colorMode, kind = 'image', repeat = 0, test } = screenshot;
  const { automationKey, project, retry } = (test ?? {}) as Record<string, unknown>;
  return JSON.stringify([
    automationKey ?? null,
    project ?? null,
    name,
    browser ?? null,
    viewport ?? null,
    colorMode ?? null,
    kind,
    repeat,
    kind === 'failure' ? (retry ?? null) : null,
  ]);
}

/** How many screenshots of a shard are charged: all but the ARIA snapshots taken with an image of it. */
export function snapChargeOf(entries: readonly Record<string, unknown>[]): number {
  const images = new Set(
    entries.filter(({ kind = 'image' }) => kind === 'image').map(snapIdentityOf),
  );
  return entries.filter(
    ({ parentName, ...entry }) =>
      parentName === undefined ||
      !images.has(snapIdentityOf({ ...entry, name: parentName, kind: 'image' })),
  ).length;
}
