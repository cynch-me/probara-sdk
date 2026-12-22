# @probara/esbuild-plugin

The esbuild plugin of Probara error monitoring. After each build it gives every emitted JavaScript
file with a source map a debug ID and the release, and uploads those maps to the project, so the
errors `@probara/browser` and `@probara/node` send show their frames in the original source.

It does what `probara sourcemaps inject` and `probara sourcemaps upload` of
[`@probara/cli`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/commands.md#source-maps)
do, with the same debug IDs, the same token and the same variables.

## Install

```bash
npm install --save-dev @probara/esbuild-plugin
```

## Use

```js
import { build } from 'esbuild';
import { probaraEsbuildPlugin } from '@probara/esbuild-plugin';

await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  outdir: 'dist',
  sourcemap: true,
  plugins: [probaraEsbuildPlugin()],
});
```

Set `sourcemap` to `true` or `'external'`, and an `outdir` or `outfile`. The plugin turns
`metafile` on to know the files esbuild wrote; with `write: false` there is no file, so it warns and
does nothing.

In CI, set `PROBARA_API_TOKEN`, `PROBARA_PROJECT` and `PROBARA_RELEASE`, and give the SDK the same
release. The token is an app token with the **Error monitoring** scope, created from the
**Probara CLI** card in **Integrations**
([get a token](https://github.com/cynch-me/probara-sdk/blob/main/packages/cli/docs/configuration.md#get-a-token)):

```ts
import * as Probara from '@probara/browser';

Probara.init({ dsn: 'https://<public key>@<probara api host>/1', release: 'shop@1.4.2' });
```

## What it does

- Each emitted `.js`, `.mjs` or `.cjs` file with a map gets a snippet that registers its debug ID at
  runtime, a `//# debugId=` comment, and `"debug_id"` in its map, whose mappings shift with the
  snippet. A file that already has a debug ID is left alone; the same file always gets the same one.
- The maps are then uploaded for the release, gzipped, four at a time, with retries on 429 and 5xx.
- Without a token, a project or a release, the plugin warns, still injects the debug IDs, and the
  build succeeds: nothing is uploaded. `PROBARA_ENABLED=false` turns the upload off too.
- A map Probara refuses fails the build, unless `errorHandler` takes the error.

## Options

| Option                                | Default                                            | What it does                                                                                                                                                                                                                                                                                         |
| ------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiToken`                            | `PROBARA_API_TOKEN`                                | The API token the maps are uploaded with. Prefer the variable: a config file gets committed.                                                                                                                                                                                                         |
| `project`                             | `PROBARA_PROJECT`                                  | The code of the project the maps belong to, such as `SHOP`.                                                                                                                                                                                                                                          |
| `baseUrl`                             | `PROBARA_BASE_URL`, then `https://app.probara.net` | The Probara URL.                                                                                                                                                                                                                                                                                     |
| `release.name`                        | `PROBARA_RELEASE`                                  | The release the maps are uploaded for: the one the SDK sends (its `release` option). Without one, nothing is uploaded.                                                                                                                                                                               |
| `release.inject`                      | `true`                                             | Sets `globalThis.PROBARA_RELEASE = { id: <release> }` in every emitted file with a map. `false` leaves it out and still uploads for the release.                                                                                                                                                     |
| `release.create`                      | `false`                                            | `true` creates the release once the build ends, before its first event arrives.                                                                                                                                                                                                                      |
| `release.setCommits`                  | none                                               | The commits of the release: `{ auto: true }` reads the repository from the origin remote and the commit from `HEAD`; `{ repo, commit, previousCommit }` names them, such as `{ repo: 'acme/shop', commit: '4f2a9c1' }`. The repository must be linked to the project through the Probara GitHub App. |
| `release.finalize`                    | `false`                                            | `true` marks the release as released once the build ends.                                                                                                                                                                                                                                            |
| `release.deploy`                      | none                                               | Records a deploy of the release once the build ends: `{ env, name, url, started, finished }`, with `env` required and the times in epoch milliseconds.                                                                                                                                               |
| `applicationKey`                      |                                                    | A key naming your app's own code, registered by every emitted file with a map: `thirdPartyErrorFilterIntegration({ filterKeys: [key] })` of the SDK then tells your frames from those of other scripts.                                                                                              |
| `reactComponentAnnotation`            | off                                                | `{ enabled, ignoredComponents }`: names the React components in the page's HTML ([below](#component-names)).                                                                                                                                                                                         |
| `bundleSizeOptimizations`             | none                                               | `{ excludeDebugStatements, excludeReplayWorker }`: leaves parts of `@probara/browser` out of the bundle ([below](#a-smaller-bundle)).                                                                                                                                                                |
| `sourcemaps.disable`                  | `false`                                            | `true` only injects the debug IDs, and uploads nothing.                                                                                                                                                                                                                                              |
| `sourcemaps.urlPrefix`                | `~/`                                               | What comes before the path of each file from the output directory in the URL it is served at; `~/` stands for any scheme and host.                                                                                                                                                                   |
| `sourcemaps.filesToDeleteAfterUpload` | none                                               | Globs, from the current directory, of the files to delete once the upload step ends, uploaded or not, such as `dist/**/*.map`, so no map is deployed.                                                                                                                                                |
| `disable`                             | `false`                                            | `true` turns the plugin off: the build output is left as it is.                                                                                                                                                                                                                                      |
| `debug`                               | `false`                                            | Logs each uploaded map and each deleted file.                                                                                                                                                                                                                                                        |
| `silent`                              | `false`                                            | Logs nothing.                                                                                                                                                                                                                                                                                        |
| `errorHandler`                        | throws                                             | Gets the error of a file that could not be injected, a map that could not be uploaded, or a release step Probara refused. Without it, the build fails.                                                                                                                                               |

### Component names

With `reactComponentAnnotation: { enabled: true }`, breadcrumbs, interactions (INP) and replays name
the component a visitor used, such as `PayForm "Pay"`, rather than a CSS selector:

```ts
probaraEsbuildPlugin({ reactComponentAnnotation: { enabled: true, ignoredComponents: ['Chart'] } });
```

- What a component returns gets `data-sentry-component`, the components it uses get
  `data-sentry-element`, and both get `data-sentry-source-file`, the name of the file. They are in the
  HTML anyone can read.
- Only the `.jsx` and `.tsx` files of your app are read, never `node_modules`. A component is a
  function or class with a capitalized name, inside `memo`, `forwardRef` or `observer` too.
- The components used get the names as props, and show them only if they pass their props on.
  `ignoredComponents` leaves out those that refuse props they do not know. Tags that are not HTML or
  SVG, such as those of react-three-fiber, are left alone.
- An attribute you wrote, or one in a `{...props}`, wins.
- Source maps still lead to the code you wrote: the names go through the map given to
  esbuild. The plugin loads those files itself, so an `onLoad` of a plugin after it does not get
  them: list such a plugin first, and its files are not named.

### A smaller bundle

`bundleSizeOptimizations` leaves out parts of `@probara/browser` your app does without. The sizes are
gzipped, in a minified Vite build:

- `excludeDebugStatements: true`: most of what the `debug` option prints, 0.2 kB, or 0.3 kB with
  replays.
- `excludeReplayWorker: true`: the worker that compresses replays, 0.2 kB. They are then sent
  uncompressed, unless
  [`workerUrl`](https://github.com/cynch-me/probara-sdk/blob/main/packages/browser/README.md#content-security-policy)
  names the worker your site serves.

There is no option for tracing: an app that does not import `browserTracingIntegration` or
`startSpan` carries neither. Nor for the shadow DOM and iframes of a replay, which its recorder
always carries, in the file loaded when a replay starts.

## License

Apache-2.0
