import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { SourceMap } from 'node:module';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const TOKEN = 'prb_test_T0KEN_must_never_leak_42';
export const PROJECT = 'SHOP';

export interface ReceivedUpload {
  debugId: string;
  release: string | null;
  url: string | null;
  authorization: string | undefined;
  map: Record<string, unknown>;
}

export interface ReceivedRequest {
  method: string;
  path: string;
  body: unknown;
}

export interface FakeSourceMapApi {
  baseUrl: string;
  uploads: ReceivedUpload[];
  requests: ReceivedRequest[];
  close: () => Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

type ReleaseStep = 'create' | 'finalize' | 'setCommits' | 'deploy';

const RELEASE_ROUTES: readonly {
  step: ReleaseStep;
  method: string;
  path: RegExp;
  status: number;
  body: unknown;
}[] = [
  {
    step: 'create',
    method: 'POST',
    path: /^\/error-monitoring\/releases$/,
    status: 201,
    body: { version: 'created', resolvedIssues: [] },
  },
  {
    step: 'finalize',
    method: 'PATCH',
    path: /^\/error-monitoring\/releases\/[^/]+$/,
    status: 200,
    body: { version: 'changed' },
  },
  {
    step: 'setCommits',
    method: 'POST',
    path: /^\/error-monitoring\/release-commits$/,
    status: 201,
    body: { items: [{ sha: 'abc' }], resolvedIssues: [{ ulid: 'u1', displayId: 'SHOP-E1' }] },
  },
  {
    step: 'deploy',
    method: 'POST',
    path: /^\/error-monitoring\/releases\/[^/]+\/deploys$/,
    status: 201,
    body: { ulid: 'deploy', resolvedIssues: [] },
  },
];

export async function startFakeSourceMapApi(
  answer: { status: number; body?: unknown } = { status: 201 },
  releaseAnswers: Partial<Readonly<Record<ReleaseStep, number>>> = {},
): Promise<FakeSourceMapApi> {
  const uploads: ReceivedUpload[] = [];
  const requests: ReceivedRequest[] = [];
  const server = createServer((request, response) => {
    void bodyOf(request).then((body) => {
      const url = new URL(request.url ?? '/', 'http://fake');
      const method = request.method ?? 'GET';
      const projectPath = url.pathname.replace(`/api/v1/projects/${PROJECT}`, '');
      const route = RELEASE_ROUTES.find(
        (candidate) => candidate.method === method && candidate.path.test(projectPath),
      );
      if (route !== undefined) {
        requests.push({
          method,
          path: decodeURIComponent(projectPath),
          body: body.length === 0 ? undefined : (JSON.parse(body.toString('utf8')) as unknown),
        });
        const status = releaseAnswers[route.step] ?? route.status;
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify(
            status < 300 ? route.body : { error: { code: 'refused', message: 'Refused' } },
          ),
        );
        return;
      }
      requests.push({ method, path: decodeURIComponent(projectPath), body: undefined });
      const match = new RegExp(
        `^/api/v1/projects/${PROJECT}/error-monitoring/source-maps/([^/]+)$`,
      ).exec(url.pathname);
      if (request.method !== 'PUT' || match?.[1] === undefined) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'not_found', message: 'No such route' } }));
        return;
      }
      uploads.push({
        debugId: decodeURIComponent(match[1]),
        release: url.searchParams.get('release'),
        url: url.searchParams.get('url'),
        authorization: request.headers.authorization,
        map: JSON.parse(gunzipSync(body).toString('utf8')) as Record<string, unknown>,
      });
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    uploads,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

export interface TempProject {
  dir: string;
  path: (relative: string) => string;
  write: (files: Readonly<Record<string, string>>) => Promise<void>;
  remove: () => Promise<void>;
}

export async function tempProject(prefix: string): Promise<TempProject> {
  const dir = await mkdtemp(join(tmpdir(), `probara-${prefix}-`));
  const path = (relative: string) => join(dir, relative);
  return {
    dir,
    path,
    write: async (files) => {
      for (const [relative, text] of Object.entries(files)) {
        await mkdir(dirname(path(relative)), { recursive: true });
        await writeFile(path(relative), text);
      }
    },
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}

export const DEBUG_ID_COMMENT = /^\/\/# debugId=([0-9a-f-]{36})$/m;

export interface EmittedFile {
  file: string;
  code: string;
  debugId: string | undefined;
  hasMap: boolean;
  mapDebugId: unknown;
}

export const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

export async function emittedJavaScript(dir: string): Promise<EmittedFile[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && /\.(?:m|c)?js$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const emitted: EmittedFile[] = [];
  for (const path of files) {
    const code = await readFile(path, 'utf8');
    const hasMap = await exists(`${path}.map`);
    const map = hasMap
      ? (JSON.parse(await readFile(`${path}.map`, 'utf8')) as Record<string, unknown>)
      : {};
    emitted.push({
      file: relative(dir, path).split(sep).join('/'),
      code,
      debugId: DEBUG_ID_COMMENT.exec(code)?.[1],
      hasMap,
      mapDebugId: map.debug_id,
    });
  }
  return emitted;
}

export const APP_SOURCES: Readonly<Record<string, string>> = {
  'src/total.js': [
    'export function total(items) {',
    "  if (items.length === 0) throw new Error('empty cart');",
    '  return items.length;',
    '}',
    '',
  ].join('\n'),
  'src/main.js': [
    "import { total } from './total.js';",
    'globalThis.probaraTestTotal = total;',
    '',
  ].join('\n'),
};

/** An app of React components, with `h` for `React.createElement`, at `src/pay.jsx`. */
export const COMPONENT_SOURCES: Readonly<Record<string, string>> = {
  'src/pay.jsx': [
    'const h = (tag, props, ...children) => ({ tag, props: { ...props }, children });',
    'const Chart = () => <svg />;',
    'function PayForm() {',
    '  return (',
    '    <form>',
    "      <button onClick={() => { throw new Error('declined'); }} />",
    '      <Chart />',
    '    </form>',
    '  );',
    '}',
    'globalThis.probaraTestForm = PayForm();',
    'globalThis.probaraTestChart = Chart();',
    '',
  ].join('\n'),
};

/** The attributes the build gave what the components of `COMPONENT_SOURCES` return. */
export const COMPONENT_NAMES = {
  form: { 'data-sentry-component': 'PayForm', 'data-sentry-source-file': 'pay.jsx' },
  chart: { 'data-sentry-component': 'Chart', 'data-sentry-source-file': 'pay.jsx' },
  chartInForm: { 'data-sentry-element': 'Chart', 'data-sentry-source-file': 'pay.jsx' },
};

interface RenderedElement {
  props: Record<string, unknown>;
  children: RenderedElement[];
}

/** What the components of `COMPONENT_SOURCES` were given, from the scope the built app ran in. */
export function renderedNames(scope: Record<string, unknown>): unknown {
  const form = scope.probaraTestForm as RenderedElement;
  return {
    form: form.props,
    chart: (scope.probaraTestChart as RenderedElement).props,
    chartInForm: form.children[1]?.props,
  };
}

/** Where `text` of `code` was written, as `map` says: its file name, and what is there. */
export function writtenAt(code: string, map: unknown, text: string): [string, string] | undefined {
  const { sources, sourcesContent } = map as { sources: string[]; sourcesContent: string[] };
  const before = code.slice(0, code.indexOf(text)).split('\n');
  const entry = new SourceMap(map as SourceMap['payload']).findEntry(
    before.length - 1,
    before.at(-1)?.length ?? 0,
  );
  if (!('originalSource' in entry)) return undefined;
  const line =
    sourcesContent[sources.indexOf(entry.originalSource)]?.split('\n')[entry.originalLine];
  return [
    entry.originalSource.split('/').at(-1) ?? '',
    line?.slice(entry.originalColumn, entry.originalColumn + text.length) ?? '',
  ];
}

/** An app that keeps what the SDK reads each build flag for, as `@probara/browser` writes it. */
export const FLAG_SOURCES: Readonly<Record<string, string>> = {
  'src/flags.js': [
    "if (!globalThis.__PROBARA_NO_DEBUG__) globalThis.probaraTestDebug = 'debug statements';",
    "if (!globalThis.__PROBARA_NO_WORKER__) globalThis.probaraTestWorker = 'replay worker';",
    '',
  ].join('\n'),
};
