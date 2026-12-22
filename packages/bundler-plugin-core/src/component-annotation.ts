/**
 * Names the React components of a page in its HTML: `data-sentry-component` on what a component
 * returns, `data-sentry-element` on the components it uses and `data-sentry-source-file` on both, the
 * attributes `@probara/browser` and Probara replays read.
 *
 * Node loads this file as it is for the webpack loader's test: only types it can strip, and no import
 * of another file here.
 */
import type MagicString from 'magic-string';
import type { SourceMap } from 'magic-string';

export interface AnnotationOptions {
  /** Components that are not named, neither what they return nor where they are used. */
  ignoredComponents?: readonly string[] | undefined;
}

export interface AnnotatedCode {
  code: string;
  map: SourceMap & { sourcesContent?: string[] };
}

/** `result` with its source map, whose one source is the file at `path`. */
export function withSourceMap(result: MagicString, path: string): AnnotatedCode {
  return {
    code: result.toString(),
    map: result.generateMap({
      source: path,
      includeContent: true,
      hires: 'boundary',
    }) as AnnotatedCode['map'],
  };
}

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/));

/** Other lower-case tags are those of another renderer, which may refuse attributes it does not know. */
const PAGE_TAGS = words(
  `a abbr address article aside audio b bdi bdo blockquote body button canvas caption cite code col
  colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer
  form h1 h2 h3 h4 h5 h6 header hgroup hr html i iframe img input ins kbd label legend li main map mark
  math menu meter nav object ol optgroup option output p picture pre progress q rp rt ruby s samp
  search section select small span strong sub summary sup svg table tbody td textarea tfoot th thead
  time tr u ul var video wbr
  circle ellipse foreignObject g image line path polygon polyline rect text tspan use`,
);
/** What React renders as its children. */
const TRANSPARENT = words('Fragment StrictMode Suspense Profiler');
const WRAPPERS = words('memo forwardRef observer');
const FUNCTIONS = words('FunctionDeclaration FunctionExpression ArrowFunctionExpression');
const CASTS = words(
  'TSAsExpression TSSatisfiesExpression TSNonNullExpression ParenthesizedExpression TypeCastExpression',
);

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

function childrenOf(node: Node): Node[] {
  return Object.values(node).flatMap((value) =>
    Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [],
  );
}

const nodeAt = (node: Node, key: string): Node | undefined => {
  const value = node[key];
  return isNode(value) ? value : undefined;
};

/** `Card`, `motion.div`; `undefined` for what has no such name. */
function nameOf(node: Node | undefined): string | undefined {
  if (node === undefined || node['computed'] === true) return undefined;
  if (node.type === 'Identifier' || node.type === 'JSXIdentifier') return node['name'] as string;
  if (node.type === 'ThisExpression') return 'this';
  const object = nameOf(nodeAt(node, 'object'));
  const property = nameOf(nodeAt(node, 'property'));
  return object === undefined || property === undefined ? undefined : `${object}.${property}`;
}

const lastOf = (name: string | undefined): string => name?.split('.').at(-1) ?? '';

/** The name in `node` when it is one a component can have. */
function componentName(node: Node | undefined): string | undefined {
  const name = lastOf(nameOf(node));
  return /^\p{Lu}/u.test(name) ? name : undefined;
}

/** The function `value` is, inside `memo` and the like. */
function functionIn(value: Node | undefined): Node | undefined {
  if (value === undefined) return undefined;
  if (FUNCTIONS.has(value.type)) return value;
  if (CASTS.has(value.type)) return functionIn(nodeAt(value, 'expression'));
  if (value.type !== 'CallExpression') return undefined;
  if (!WRAPPERS.has(lastOf(nameOf(nodeAt(value, 'callee'))))) return undefined;
  return functionIn((value['arguments'] as Node[])[0]);
}

/** What a function returns itself, not the functions inside it. */
function returnedBy(body: Node | undefined): Node[] {
  if (body === undefined) return [];
  if (body.type === 'ReturnStatement') return childrenOf(body);
  if (FUNCTIONS.has(body.type) || body.type.startsWith('Class')) return [];
  return childrenOf(body).flatMap(returnedBy);
}

class Annotator {
  private readonly named = new Map<Node, string>();
  private readonly fragments = new Set<string>();
  private readonly ignored: ReadonlySet<string>;
  private readonly file: string;
  private readonly insert: (at: number, text: string) => void;

  constructor(
    file: string,
    options: AnnotationOptions,
    insert: (at: number, text: string) => void,
  ) {
    this.file = file;
    this.insert = insert;
    this.ignored = new Set(options.ignoredComponents);
  }

  visit(node: Node): void {
    this.findComponent(node);
    if (node.type === 'JSXOpeningElement') this.annotate(node);
    for (const child of childrenOf(node)) this.visit(child);
  }

  private findComponent(node: Node): void {
    switch (node.type) {
      case 'ImportSpecifier':
        if (nameOf(nodeAt(node, 'imported')) === 'Fragment') {
          this.fragments.add(nameOf(nodeAt(node, 'local')) ?? '');
        }
        break;
      case 'VariableDeclarator':
        this.name(functionIn(nodeAt(node, 'init')), componentName(nodeAt(node, 'id')));
        break;
      case 'AssignmentExpression':
        this.name(functionIn(nodeAt(node, 'right')), componentName(nodeAt(node, 'left')));
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        this.name(node, componentName(nodeAt(node, 'id')));
        break;
      case 'ClassDeclaration':
      case 'ClassExpression':
        for (const member of childrenOf(nodeAt(node, 'body') ?? node)) {
          if (nameOf(nodeAt(member, 'key')) !== 'render') continue;
          this.name(
            member.type === 'ClassMethod' ? member : functionIn(nodeAt(member, 'value')),
            componentName(nodeAt(node, 'id')),
          );
        }
        break;
    }
  }

  private name(component: Node | undefined, name: string | undefined): void {
    if (component === undefined || name === undefined || this.ignored.has(name)) return;
    const body = nodeAt(component, 'body');
    const returned = body?.type === 'BlockStatement' ? returnedBy(body) : body ? [body] : [];
    for (const root of returned.flatMap((value) => this.rootsOf(value))) this.named.set(root, name);
  }

  /** The opening tags `value` puts in the page first. */
  private rootsOf(value: Node | undefined): Node[] {
    if (value === undefined) return [];
    const at = (...keys: string[]) => keys.flatMap((key) => this.rootsOf(nodeAt(value, key)));
    if (CASTS.has(value.type) || value.type === 'JSXExpressionContainer') return at('expression');
    if (value.type === 'ConditionalExpression') return at('consequent', 'alternate');
    if (value.type === 'LogicalExpression') return at('left', 'right');
    const children = () => (value['children'] as Node[]).flatMap((child) => this.rootsOf(child));
    if (value.type === 'JSXFragment') return children();
    if (value.type !== 'JSXElement') return [];
    const opening = value['openingElement'] as Node;
    return this.isTransparent(nameOf(nodeAt(opening, 'name'))) ? children() : [opening];
  }

  private isTransparent(tag: string | undefined): boolean {
    if (tag === undefined) return false;
    return this.fragments.has(tag) || TRANSPARENT.has(lastOf(tag)) || /\.Provider$/.test(tag);
  }

  private annotate(opening: Node): void {
    const tag = nodeAt(opening, 'name');
    const name = nameOf(tag);
    if (tag === undefined || name === undefined) return;
    if (this.isTransparent(name) || this.ignored.has(name)) return;
    const isTag = /^\p{Ll}[^.]*$/u.test(name);
    if (isTag && !PAGE_TAGS.has(name) && !name.includes('-')) return;
    const component = this.named.get(opening);
    const names = {
      'data-sentry-component': component,
      'data-sentry-element': isTag ? undefined : name,
    };
    if (Object.values(names).every((value) => value === undefined)) return;
    const own = new Set(
      (opening['attributes'] as Node[]).map((attribute) => nameOf(nodeAt(attribute, 'name'))),
    );
    // Before the other attributes, so that those and the spreads win.
    this.insert(
      (nodeAt(opening, 'typeParameters') ?? tag).end,
      Object.entries({ ...names, 'data-sentry-source-file': this.file })
        .filter(([attribute, value]) => value !== undefined && !own.has(attribute))
        .map(([attribute, value = '']) => ` ${attribute}="${escaped(value)}"`)
        .join(''),
    );
  }
}

const escaped = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** The path of module `id` when its JSX is the app's own. */
function pathToAnnotate(id: string): string | undefined {
  const path = id.replace(/[?#].*$/, '');
  return /\.[jt]sx$/.test(path) && !/^\0|[\\/]node_modules[\\/]/.test(path) ? path : undefined;
}

/** `code` with its components named, or `undefined` when there is nothing to name or it cannot be read. */
export async function annotateComponents(
  code: string,
  id: string,
  options: AnnotationOptions,
): Promise<AnnotatedCode | undefined> {
  const path = pathToAnnotate(id);
  if (path === undefined || !/<\s*[\p{L}_$]/u.test(code)) return undefined;
  const [{ parse }, { default: Edited }] = await Promise.all([
    import('@babel/parser'),
    import('magic-string'),
  ]);
  let program: unknown;
  try {
    program = parse(code, {
      sourceType: 'module',
      errorRecovery: true,
      plugins: ['jsx', path.endsWith('.tsx') ? 'typescript' : 'flow', 'decorators-legacy'],
    }).program;
  } catch {
    return undefined;
  }
  const result = new Edited(code);
  new Annotator(path.split(/[\\/]/).at(-1) ?? path, options, (at, text) => {
    result.appendLeft(at, text);
  }).visit(program as Node);
  if (!result.hasChanged()) return undefined;
  return withSourceMap(result, path);
}
