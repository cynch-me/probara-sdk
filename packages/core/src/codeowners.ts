/**
 * The code owners of a test file, from the CODEOWNERS file of the repository: the GitHub format,
 * and the sections of GitLab. The last pattern that matches a file wins; with GitLab sections, the
 * last one of each section, and the owners of every section add up.
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { MAX_OWNER_LENGTH, MAX_OWNERS } from './limits.js';

/** Where the file is looked for, in the order GitHub looks, then the folder of GitLab. */
const LOCATIONS = [
  '.github/CODEOWNERS',
  'CODEOWNERS',
  'docs/CODEOWNERS',
  '.gitlab/CODEOWNERS',
] as const;

/** The owners of a file, by its path relative to the repository root with `/`. */
export type OwnersOf = (file: string) => string[];

interface Rule {
  pattern: RegExp;
  owners: readonly string[];
}

/** A pattern as a regular expression over a path relative to the root. */
function patternOf(text: string): RegExp {
  const anchored = text.includes('/') && text.indexOf('/') < text.length - 1;
  const body = text.replace(/^\/+/, '').replace(/\/+$/, '');
  const source = body
    .split(/(\/?\*\*\/?|\*|\?|\\.)/)
    .map((part) => {
      if (part === '') return '';
      if (part === '*') return '[^/]*';
      if (part === '?') return '[^/]';
      if (part === '/**/') return '/(?:.*/)?';
      if (part === '**/') return '(?:.*/)?';
      if (part === '/**') return '/.*';
      if (part === '**') return '.*';
      const literal = part.startsWith('\\') && part.length === 2 ? part.slice(1) : part;
      return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  // `docs/*` owns the files right inside docs, never those of its subfolders.
  const rest = text.endsWith('/') ? '/.*' : text.endsWith('/*') ? '' : '(?:/.*)?';
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${source}${rest}$`);
}

/** The fields of a line: split on unescaped spaces, up to a `#` that starts one. */
function fieldsOf(line: string): string[] {
  const fields = line.match(/(?:\\.|[^\s\\])+/g) ?? [];
  const comment = fields.findIndex((field) => field.startsWith('#'));
  return comment === -1 ? fields : fields.slice(0, comment);
}

function ownersIn(fields: readonly string[]): string[] {
  return fields.filter((field) => field.includes('@') && field.length <= MAX_OWNER_LENGTH);
}

/** Reads the text of a CODEOWNERS file. A line that cannot be read is left out, like GitHub does. */
export function parseCodeowners(text: string): OwnersOf {
  /** The rules of each section; those before any section come first, under `''`. */
  const sections = new Map<string, Rule[]>([['', []]]);
  let current = '';
  let defaults: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\^?\[([^\]]+)\](?:\[\d+\])?(.*)$/.exec(line);
    if (header !== null) {
      // GitLab joins the sections of one name, ignoring case.
      current = (header[1] ?? '').trim().toLowerCase();
      defaults = ownersIn(fieldsOf(header[2] ?? ''));
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    const [pattern, ...rest] = fieldsOf(line);
    if (pattern === undefined || pattern === '/' || pattern.startsWith('!')) continue;
    const owners = ownersIn(rest);
    sections.get(current)?.push({
      pattern: patternOf(pattern),
      owners: owners.length === 0 && rest.length === 0 ? defaults : owners,
    });
  }
  return (file) => {
    const owners = [...sections.values()].flatMap(
      (rules) => rules.findLast((rule) => rule.pattern.test(file))?.owners ?? [],
    );
    return [...new Set(owners)].slice(0, MAX_OWNERS);
  };
}

/**
 * The owners of the repository at `root`: from `path` (relative to the root) when given, else from
 * the first location that has a file. Without a file, nothing has owners; `warn` says when it is the
 * given one that cannot be read.
 */
export function readCodeowners(
  root: string,
  path: string | undefined,
  warn: (message: string) => void,
): OwnersOf {
  for (const location of path === undefined ? LOCATIONS : [path]) {
    try {
      return parseCodeowners(
        readFileSync(isAbsolute(location) ? location : join(root, location), 'utf8'),
      );
    } catch {
      // Not there: the next location.
    }
  }
  if (path !== undefined)
    warn(`Could not read the CODEOWNERS file ${path}: results have no owners`);
  return () => [];
}
