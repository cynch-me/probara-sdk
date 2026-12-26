/** The branch patterns of Probara: `*`, `?`, `**` between slashes and `{a,b}`, as the server reads them. */

const UNSUPPORTED: readonly (readonly [RegExp, string])[] = [
  [/^!/, 'A pattern cannot be negated with !'],
  [/^#/, 'A pattern cannot start with #'],
  [/\\/, 'A pattern takes no \\ escapes'],
  [/\[/, 'A pattern takes no [ ] ranges; use braces {}'],
  [/[?*+@!]\(/, 'A pattern takes no ( ) groups; use braces {}'],
];
const INNERMOST_BRACES = /\{([^{}]*)\}/;

function expandedOf(pattern: string): string[] {
  const braces = INNERMOST_BRACES.exec(pattern);
  if (braces === null) return [pattern];
  const [group, inner = ''] = braces;
  return inner.split(',').flatMap((one) => expandedOf(pattern.replace(group, () => one)));
}

/** Why Probara refuses the pattern; `undefined` for one it takes. */
export function branchPatternProblem(pattern: string): string | undefined {
  if (pattern.trim() === '' || pattern.length > 255) return 'Invalid';
  const unsupported = UNSUPPORTED.find(([syntax]) => syntax.test(pattern));
  if (unsupported !== undefined) return unsupported[1];
  let rest = pattern;
  for (let braces = INNERMOST_BRACES.exec(rest); braces; braces = INNERMOST_BRACES.exec(rest)) {
    if (braces[1]?.includes(',') !== true) {
      return 'Braces {} hold two or more alternatives separated by commas';
    }
    rest = rest.replace(braces[0], '-');
  }
  if (rest.includes('}')) return 'A } needs a { before it';
  if (rest.includes('{')) return 'A { needs its }';
  const segments = expandedOf(pattern).flatMap((one) => one.split('/'));
  return segments.some((segment) => segment.includes('**') && segment !== '**')
    ? '** stands alone between slashes, as in release/**'
    : undefined;
}

function segmentsOf(pattern: string): string {
  const segments = pattern.split('/');
  return segments
    .map((segment, index) => {
      const isLast = index === segments.length - 1;
      if (segment === '**') return isLast ? '.+' : '(?:[^/]*/)*';
      const text = segment
        .replace(/[.+^$()|\]]/g, '\\$&')
        .replaceAll('*', segment === '*' ? '[^/]+' : '[^/]*')
        .replaceAll('?', '[^/]');
      return isLast ? text : `${text}/`;
    })
    .join('');
}

/** Whether the branch is the one of the pattern, or matches it. */
export function branchMatches(pattern: string, branch: string): boolean {
  return (
    pattern === branch ||
    expandedOf(pattern).some((one) => new RegExp(`^${segmentsOf(one)}$`, 'u').test(branch))
  );
}
