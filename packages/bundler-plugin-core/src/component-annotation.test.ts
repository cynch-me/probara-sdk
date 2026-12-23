import { createRequire, SourceMap } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { annotateComponents, type AnnotationOptions } from './component-annotation.js';

const FILE = '/app/src/pay-form.tsx';

const load = createRequire(import.meta.url);
const React = load('react') as { createElement: (component: unknown) => unknown };
const { renderToStaticMarkup } = load('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};

async function annotated(code: string, options: AnnotationOptions = {}, file = FILE) {
  return (await annotateComponents(code, file, options))?.code;
}

/** The opening tags of `code`, each with the names it was given. */
async function namesIn(code: string, options?: AnnotationOptions): Promise<string[]> {
  const result = (await annotated(code, options)) ?? '';
  return [...result.matchAll(/<([\w.]+)((?: data-sentry-[\w-]+="[^"]*")+)/g)].map(
    ([, tag, attributes = '']) =>
      `${tag ?? ''}:${attributes.replace(/ data-sentry-source-file="[^"]*"| data-sentry-/g, '').replaceAll('"', '')}`,
  );
}

describe('annotateComponents', () => {
  it('names the root element of a component and its file', async () => {
    expect(
      await annotated(`export function PayForm() {
  return <form id="pay"><b>1</b></form>;
}`),
    ).toBe(`export function PayForm() {
  return <form data-sentry-component="PayForm" data-sentry-source-file="pay-form.tsx" id="pay"><b>1</b></form>;
}`);
  });

  it.each([
    ['an arrow function', `const Pay = () => <a />;`],
    ['a function expression', `const Pay = function () { return <a />; };`],
    ['memo', `const Pay = memo(() => <a />);`],
    ['nested wrappers', `const Pay = React.memo(forwardRef((props, ref) => <a ref={ref} />));`],
    ['a wrapped function with a name', `export default memo(function Pay() { return <a />; });`],
    ['a class', `class Pay extends Component { render() { return <a />; } }`],
    ['a class with an arrow render', `class Pay extends Component { render = () => <a />; }`],
    ['a default export', `export default function Pay() { return <a />; }`],
    ['a property', `Card.Pay = () => <a />;`],
    ['types', `const Pay: FC<Props> = <T,>(props: T) => (<a /> as ReactNode)!;`],
  ])('names a component written as %s', async (_, code) => {
    expect(await namesIn(code)).toEqual(['a:component=Pay']);
  });

  it('names every root a component may return', async () => {
    expect(
      await namesIn(`function Pay({ a, b }) {
  if (a) return <i />;
  return b ? <a /> : (b && <u />);
}`),
    ).toEqual(['i:component=Pay', 'a:component=Pay', 'u:component=Pay']);
  });

  it('names what a fragment or a provider holds, never the fragment', async () => {
    expect(
      await namesIn(`import { Fragment as Many } from 'react';
const A = () => <><i /><b /></>;
const B = () => <Many key="1"><i /></Many>;
const C = () => <React.Fragment>{open && <i />}</React.Fragment>;
const D = () => <Theme.Provider value={1}><Suspense fallback={null}><i /></Suspense></Theme.Provider>;`),
    ).toEqual([
      'i:component=A',
      'b:component=A',
      'i:component=B',
      'i:component=C',
      'i:component=D',
    ]);
  });

  it('names the components used inside another, as their props', async () => {
    expect(
      await namesIn(
        `const Pay = () => <div><IconButton<string> kind="x" /><motion.div /><p /></div>;`,
      ),
    ).toEqual(['div:component=Pay', 'motion.div:element=motion.div']);
    expect(await annotated(`const Pay = () => <IconButton<string> kind="x" />;`)).toBe(
      `const Pay = () => <IconButton<string> data-sentry-component="Pay" data-sentry-element="IconButton" data-sentry-source-file="pay-form.tsx" kind="x" />;`,
    );
  });

  it('lets a spread and the names written by hand win', async () => {
    expect(
      await annotated(`const Pay = (props) => <a data-sentry-component="Own" {...props} />;`),
    ).toBe(
      `const Pay = (props) => <a data-sentry-source-file="pay-form.tsx" data-sentry-component="Own" {...props} />;`,
    );
  });

  it('leaves tags alone that are not of the page, such as those of react-three-fiber', async () => {
    expect(await namesIn(`const Box = () => <mesh><boxGeometry /></mesh>;`)).toEqual([]);
  });

  it('leaves out the ignored components, theirs and where they are used', async () => {
    const code = `const Pay = () => <div><Chart /><Icon /></div>;
const Chart = () => <svg />;`;
    expect(await namesIn(code, { ignoredComponents: ['Chart'] })).toEqual([
      'div:component=Pay',
      'Icon:element=Icon',
    ]);
  });

  it.each([
    ['no JSX', 'export const total = (a: number) => a < 1;', FILE],
    ['code it cannot read', 'const Pay = () => <a', FILE],
    ['a dependency', 'const Pay = () => <a />;', '/app/node_modules/ui/pay.jsx'],
    ['a file of another kind', 'const Pay = () => <a />;', '/app/src/pay.ts'],
    ['a virtual module', 'const Pay = () => <a />;', '\0virtual.tsx'],
  ])('leaves %s as it is', async (_, code, file) => {
    expect(await annotated(code, {}, file)).toBeUndefined();
  });

  it('reads the JSX of JavaScript files, with a query too', async () => {
    expect(await annotated('const Pay = () => <a />;', {}, '/app/a "b".jsx?v=1')).toBe(
      'const Pay = () => <a data-sentry-component="Pay" data-sentry-source-file="a &quot;b&quot;.jsx" />;',
    );
  });

  it('changes nothing in the HTML of the server but its attributes', async () => {
    const code = `const Icon = ({ name, ...rest }) => <svg {...rest}><title>{name}</title></svg>;
const Row = memo(({ item }) => <><li key={item}>{item} &amp; <b>1</b></li>{item > 1 && <Icon name="big" />}</>);
class Total extends Component { render() { return <p title="a &quot;b&quot;">{this.props.sum}</p>; } }
export const Page = () => (
  <main className="pay">
    <ul>{[1, 2].map((item) => <Row key={item} item={item} />)}</ul>
    <Suspense fallback={null}><Total sum={3} /></Suspense>
    <input defaultValue="x" disabled />
  </main>
);`;
    const html = (jsx: string): string => {
      const compilerOptions = { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS };
      const { outputText } = ts.transpileModule(jsx, { fileName: 'page.jsx', compilerOptions });
      const exports: { Page?: unknown } = {};
      runInNewContext(outputText, { ...React, React, exports });
      return renderToStaticMarkup(React.createElement(exports.Page));
    };
    const plain = html(code);
    const named = html((await annotated(code)) ?? '');
    const names = / data-sentry-(?:component|element|source-file)="[^"]*"/g;
    expect(named.match(names)).toHaveLength(11);
    expect(named.replace(names, '')).toBe(plain);
  });

  it('maps each place to where it was written', async () => {
    const code = `const Pay = () => (
  <div onClick={() => { throw new Error('declined'); }}>
    <Icon /> {total()}
  </div>
);`;
    const result = await annotateComponents(code, FILE, {});
    if (result === undefined) throw new Error('Nothing was annotated');
    const map = new SourceMap(JSON.parse(result.map.toString()) as SourceMap['payload']);
    for (const text of ['onClick', 'throw', 'Error', '/> {', 'total']) {
      const place = (source: string): [number, number] => {
        const before = source.slice(0, source.indexOf(text)).split('\n');
        return [before.length - 1, before.at(-1)?.length ?? 0];
      };
      const [line, column] = place(result.code);
      expect([text, map.findEntry(line, column)]).toMatchObject([
        text,
        { originalSource: FILE, originalLine: place(code)[0], originalColumn: place(code)[1] },
      ]);
    }
  });
});
