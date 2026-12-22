import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rollup } from 'rollup';
import { probaraRollupPlugin } from './index.js';
import {
  APP_SOURCES,
  COMPONENT_NAMES,
  COMPONENT_SOURCES,
  emittedJavaScript,
  exists,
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
  project = await tempProject('rollup-plugin');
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

async function build(options: Parameters<typeof probaraRollupPlugin>[0], input = 'src/main.js') {
  const bundle = await rollup({
    input: project.path(input),
    jsx: { mode: 'classic', factory: 'h' },
    plugins: [probaraRollupPlugin(options)],
  });
  await bundle.write({ dir: project.path('dist'), format: 'iife', sourcemap: true });
  await bundle.close();
}

describe('probaraRollupPlugin', () => {
  it('injects a debug ID and the release into each emitted chunk, and uploads its map after the build', async () => {
    await build(configured());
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
    await build({ ...configured(), apiToken: undefined });
    const [chunk] = await emittedJavaScript(project.path('dist'));
    expect(chunk?.debugId).toBeDefined();
    expect(api.uploads).toEqual([]);
    expect(warnings).toEqual([
      '[@probara/rollup-plugin] No API token: set PROBARA_API_TOKEN (or the apiToken option) to upload the source maps; none was uploaded',
    ]);
  });

  it('deletes the maps filesToDeleteAfterUpload matches after the upload', async () => {
    await build({ ...configured(), sourcemaps: { filesToDeleteAfterUpload: 'dist/**/*.map' } });
    expect(api.uploads).toHaveLength(1);
    expect(await exists(project.path('dist/main.js.map'))).toBe(false);
  });

  it('names the components in the page with reactComponentAnnotation, and keeps the source maps right', async () => {
    await project.write(COMPONENT_SOURCES);
    await build({ ...configured(), reactComponentAnnotation: { enabled: true } }, 'src/pay.jsx');
    const [chunk] = await emittedJavaScript(project.path('dist'));
    const code = chunk?.code ?? '';
    expect(renderedNames(run(code))).toEqual(COMPONENT_NAMES);
    expect(writtenAt(code, await mapOf(chunk?.file ?? ''), 'throw')).toEqual(['pay.jsx', 'throw']);
  });

  it('names no component that is ignored, nor any without the option', async () => {
    await project.write(COMPONENT_SOURCES);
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
    const kept = async (options: Parameters<typeof probaraRollupPlugin>[0]) => {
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
