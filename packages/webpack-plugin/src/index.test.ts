import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpack from 'webpack';
import { probaraWebpackPlugin } from './index.js';
import {
  APP_SOURCES,
  COMPONENT_NAMES,
  COMPONENT_SOURCES,
  emittedJavaScript,
  FLAG_SOURCES,
  PROJECT,
  renderedNames,
  startFakeSourceMapApi,
  tempProject,
  TOKEN,
  writtenAt,
  type FakeSourceMapApi,
  type TempProject,
} from '@probara/bundler-plugin-core/testing';

let api: FakeSourceMapApi;
let project: TempProject;
let warnings: string[];

beforeEach(async () => {
  api = await startFakeSourceMapApi();
  project = await tempProject('webpack-plugin');
  await project.write(APP_SOURCES);
  vi.spyOn(process, 'cwd').mockReturnValue(project.dir);
  warnings = [];
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation((text: unknown) => {
    warnings.push(String(text));
  });
  for (const name of [
    'PROBARA_API_TOKEN',
    'PROBARA_PROJECT',
    'PROBARA_BASE_URL',
    'PROBARA_RELEASE',
    'PROBARA_ENABLED',
  ]) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await api.close();
  await project.remove();
});

const configured = () => ({
  apiToken: TOKEN,
  project: PROJECT,
  baseUrl: api.baseUrl,
  release: { name: 'shop@1.4.2' },
});

async function mapOf(file: string): Promise<unknown> {
  return JSON.parse(await readFile(project.path(`dist/${file}.map`), 'utf8')) as unknown;
}

function run(code: string): Record<string, unknown> {
  const scope: Record<string, unknown> = {};
  runInNewContext(code, scope);
  return scope;
}

async function build(
  options: Parameters<typeof probaraWebpackPlugin>[0],
  entry = 'src/main.js',
  config: webpack.Configuration = {},
): Promise<string[]> {
  const compiler = webpack({
    mode: 'production',
    context: project.dir,
    entry: project.path(entry),
    devtool: 'source-map',
    output: { path: project.path('dist'), filename: 'main.js' },
    module: { rules: [{ test: /\.jsx$/, loader: project.path('jsx-loader.cjs') }] },
    plugins: [probaraWebpackPlugin(options)],
    ...config,
  });
  return new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      compiler.close(() => {
        if (error) reject(error);
        else resolve((stats?.compilation.errors ?? []).map((problem) => problem.message));
      });
    });
  });
}

/** Compiles JSX as an app's own loader does, and keeps what it was handed. */
const JSX_LOADER = `const ts = require(${JSON.stringify(createRequire(import.meta.url).resolve('typescript'))});
module.exports = function (code, map) {
  require('node:fs').writeFileSync(__dirname + '/annotated.json', JSON.stringify({ code, map }));
  const compilerOptions = { jsx: ts.JsxEmit.React, jsxFactory: 'h', module: ts.ModuleKind.ESNext };
  return ts.transpileModule(code, { fileName: 'pay.jsx', compilerOptions }).outputText;
};`;

describe('probaraWebpackPlugin', () => {
  it('injects a debug ID and the release into each emitted chunk, and uploads its map after the build', async () => {
    expect(await build(configured())).toEqual([]);
    const [chunk, ...others] = await emittedJavaScript(project.path('dist'));
    expect(others).toEqual([]);
    expect(chunk?.file).toBe('main.js');
    expect(chunk?.debugId).toBeDefined();
    expect(chunk?.mapDebugId).toBe(chunk?.debugId);
    const scope = run(chunk?.code ?? '');
    expect(scope.PROBARA_RELEASE).toEqual({ id: 'shop@1.4.2' });
    expect(Object.values(scope._probaraDebugIds as Record<string, string>)).toEqual([
      chunk?.debugId,
    ]);
    expect(typeof scope.probaraTestTotal).toBe('function');
    expect(api.uploads).toEqual([
      {
        debugId: chunk?.debugId,
        release: 'shop@1.4.2',
        url: '~/main.js',
        authorization: `Bearer ${TOKEN}`,
        map: await mapOf('main.js'),
      },
    ]);
  });

  it('only injects without an API token, with a warning, and the build still succeeds', async () => {
    expect(await build({ ...configured(), apiToken: undefined })).toEqual([]);
    const [chunk] = await emittedJavaScript(project.path('dist'));
    expect(chunk?.debugId).toBeDefined();
    expect(api.uploads).toEqual([]);
    expect(warnings).toEqual([
      '[@probara/webpack-plugin] No API token: set PROBARA_API_TOKEN (or the apiToken option) to upload the source maps; none was uploaded',
    ]);
  });

  it('fails the compilation when Probara refuses a map', async () => {
    await api.close();
    api = await startFakeSourceMapApi({
      status: 422,
      body: { error: { code: 'invalid_source_map', message: 'Not a map' } },
    });
    await expect(build(configured())).rejects.toThrow(
      '[@probara/webpack-plugin] Could not upload dist/main.js.map: Probara answered 422 invalid_source_map: Not a map',
    );
  });

  it('names the components in the page with reactComponentAnnotation, and keeps the source maps right', async () => {
    await project.write({ ...COMPONENT_SOURCES, 'jsx-loader.cjs': JSX_LOADER });
    await build({ ...configured(), reactComponentAnnotation: { enabled: true } }, 'src/pay.jsx');
    const [chunk] = await emittedJavaScript(project.path('dist'));
    const code = chunk?.code ?? '';
    expect(renderedNames(run(code))).toEqual(COMPONENT_NAMES);
    const { code: annotated, map } = JSON.parse(
      await readFile(project.path('annotated.json'), 'utf8'),
    ) as { code: string; map: unknown };
    expect(writtenAt(annotated, map, 'throw')).toEqual(['pay.jsx', 'throw']);
  });

  it('keeps the source maps right with esbuild-loader, which reads no map but one in the code', async () => {
    await project.write(COMPONENT_SOURCES);
    const { resolve } = createRequire(import.meta.url);
    const options = { jsxFactory: 'h' };
    await build({ ...configured(), reactComponentAnnotation: { enabled: true } }, 'src/pay.jsx', {
      module: { rules: [{ test: /\.jsx$/, loader: resolve('esbuild-loader'), options }] },
      optimization: { minimize: false },
    });
    const [chunk] = await emittedJavaScript(project.path('dist'));
    const code = chunk?.code ?? '';
    expect(renderedNames(run(code))).toEqual(COMPONENT_NAMES);
    expect(code).not.toContain('sourceMappingURL=data:');
    const map = (await mapOf('main.js')) as { sourcesContent: string[] };
    expect(map.sourcesContent).toContain(COMPONENT_SOURCES['src/pay.jsx']);
    expect(writtenAt(code, map, 'throw')).toEqual(['pay.jsx', 'throw']);
  });

  it.each([
    ['a query', './pay.jsx?raw', '', [{ resourceQuery: /raw/, type: 'asset/source' }]],
    [
      'an attribute',
      './pay.jsx',
      `with { type: 'text' }`,
      [{ with: { type: 'text' }, type: 'asset/source' }],
    ],
  ])(
    'leaves a file imported as text with %s as it was written',
    async (_, path, attributes, rules) => {
      await project.write({
        ...COMPONENT_SOURCES,
        'src/text.js': `import text from '${path}' ${attributes};
globalThis.probaraTestText = text;`,
      });
      const options = { ...configured(), reactComponentAnnotation: { enabled: true } };
      expect(await build(options, 'src/text.js', { module: { rules } })).toEqual([]);
      const [chunk] = await emittedJavaScript(project.path('dist'));
      expect(run(chunk?.code ?? '').probaraTestText).toBe(COMPONENT_SOURCES['src/pay.jsx']);
    },
  );

  it('names no component that is ignored, nor any without the option', async () => {
    await project.write({ ...COMPONENT_SOURCES, 'jsx-loader.cjs': JSX_LOADER });
    const names = async (reactComponentAnnotation?: {
      enabled?: boolean;
      ignoredComponents?: string[];
    }) => {
      await build({ ...configured(), reactComponentAnnotation }, 'src/pay.jsx');
      const [chunk] = await emittedJavaScript(project.path('dist'));
      return renderedNames(run(chunk?.code ?? ''));
    };
    const none = { form: {}, chart: {}, chartInForm: {} };
    expect(await names({ enabled: true, ignoredComponents: ['Chart'] })).toEqual({
      ...none,
      form: COMPONENT_NAMES.form,
    });
    expect(await names()).toEqual(none);
    expect(await names({ ignoredComponents: [] })).toEqual(none);
  });

  it('leaves out what bundleSizeOptimizations names, and nothing else', async () => {
    await project.write(FLAG_SOURCES);
    const kept = async (options: Parameters<typeof probaraWebpackPlugin>[0]) => {
      await build({ ...configured(), ...options }, 'src/flags.js');
      const [chunk] = await emittedJavaScript(project.path('dist'));
      const code = chunk?.code ?? '';
      return ['debug statements', 'replay worker'].filter((text) => code.includes(text));
    };
    expect(await kept({ bundleSizeOptimizations: { excludeDebugStatements: true } })).toEqual([
      'replay worker',
    ]);
    expect(await kept({ bundleSizeOptimizations: { excludeReplayWorker: true } })).toEqual([
      'debug statements',
    ]);
    expect(await kept({})).toHaveLength(2);
    expect(
      await kept({ disable: true, bundleSizeOptimizations: { excludeReplayWorker: true } }),
    ).toHaveLength(2);
  });
});
