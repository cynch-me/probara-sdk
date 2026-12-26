import { describe, expect, it } from 'vitest';
import { API_OPERATIONS, findDrift, renderApiOutputs, type ApiOutputs } from './api-outputs.ts';
import type { OpenApiDocument } from './filter-openapi.ts';

function publishedSpec(): OpenApiDocument {
  return {
    openapi: '3.1.0',
    info: { title: 'Probara API', version: '1.0.0' },
    paths: {
      '/api/v1/projects/{projectId}/reports': {
        post: {
          operationId: 'submitReport',
          parameters: [
            { name: 'projectId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': {
              description: 'Report recorded',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { recorded: { type: 'integer' } },
                    required: ['recorded'],
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/projects/{projectId}/runs': {
        post: {
          operationId: 'createRun',
          responses: { '201': { description: 'Run created' } },
        },
        get: { operationId: 'listRuns', responses: { '200': { description: 'ok' } } },
      },
      '/api/v1/projects/{projectId}/result-statuses': {
        get: {
          operationId: 'listResultStatuses',
          responses: { '200': { description: 'Result statuses' } },
        },
      },
      '/api/v1/runs/{runUlid}/close': {
        post: {
          operationId: 'closeRun',
          responses: { '200': { description: 'Closed run' } },
        },
      },
      '/api/v1/runs/{runUlid}/results/{resultUlid}/attachments:stage': {
        post: {
          operationId: 'stageResultAttachments',
          responses: { '200': { description: 'Staged attachment refs' } },
        },
      },
      '/api/v1/runs/{runUlid}/results/{resultUlid}/attachments': {
        patch: {
          operationId: 'commitResultAttachments',
          responses: { '200': { description: 'Committed attachment list' } },
        },
        delete: {
          operationId: 'deleteResultAttachments',
          responses: { '204': { description: 'Deleted' } },
        },
      },
      '/api/v1/runs/{runUlid}/case-keys': {
        get: {
          operationId: 'listRunCaseKeys',
          responses: { '200': { description: 'Run case keys page' } },
        },
      },
      '/api/v1/projects': {
        get: { operationId: 'listProjects', responses: { '200': { description: 'ok' } } },
      },
      '/api/v1/projects/{projectId}/stability/ci-policy': {
        post: {
          operationId: 'readStabilityCiPolicy',
          responses: { '200': { description: 'Policy' } },
        },
      },
      '/api/v1/projects/{projectId}/stability/ci-known-tests': {
        get: {
          operationId: 'listStabilityCiKnownTests',
          responses: { '200': { description: 'Known tests' } },
        },
      },
      '/api/v1/public/stability/fork-credentials': {
        post: {
          operationId: 'createStabilityForkCredential',
          responses: { '201': { description: 'Credential' } },
        },
      },
      '/api/v1/projects/{projectId}/gherkin-sync': {
        post: {
          operationId: 'syncGherkin',
          responses: { '200': { description: 'Sync applied' } },
        },
      },
      '/api/v1/projects/{projectId}/snap/settings': {
        get: { operationId: 'getSnapSettings', responses: { '200': { description: 'Settings' } } },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/diffs': {
        get: { operationId: 'listSnapBuildDiffs', responses: { '200': { description: 'Diffs' } } },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/diffs/{diffUlid}/mask': {
        get: { operationId: 'getSnapDiffMask', responses: { '200': { description: 'Mask' } } },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/screenshots/{screenshotUlid}/image': {
        get: {
          operationId: 'getSnapScreenshotImage',
          responses: { '200': { description: 'Image' } },
        },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/screenshots/{screenshotUlid}/file': {
        get: {
          operationId: 'getSnapScreenshotFile',
          responses: { '200': { description: 'File' } },
        },
      },
      '/api/v1/projects/{projectId}/snap/builds': {
        post: {
          operationId: 'createSnapBuild',
          requestBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateSnapBuildRequest' },
              },
            },
          },
          responses: { '201': { description: 'Build created or joined' } },
        },
        get: { operationId: 'listSnapBuilds', responses: { '200': { description: 'Builds' } } },
      },
      '/api/v1/projects/{projectId}/snap/reference-build': {
        get: {
          operationId: 'getSnapReferenceBuild',
          responses: { '200': { description: 'Build' } },
        },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}': {
        get: { operationId: 'getSnapBuild', responses: { '200': { description: 'Build' } } },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/files/{sha256}': {
        put: {
          operationId: 'uploadSnapFile',
          responses: { '200': { description: 'File stored or already held' } },
        },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/shards/{shardUlid}:finalize': {
        post: {
          operationId: 'finalizeSnapShard',
          responses: { '200': { description: 'Shard finalized' } },
        },
      },
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}:finalize': {
        post: {
          operationId: 'finalizeSnapBuild',
          responses: { '200': { description: 'Build finalized' } },
        },
      },
      '/api/v1/projects/{projectId}/snap/builds:finalize': {
        post: {
          operationId: 'finalizeSnapBuildByNonce',
          responses: { '200': { description: 'Build finalized' } },
        },
      },
      '/api/v1/snap/ci-tokens/github-oidc': {
        post: {
          operationId: 'createSnapGithubOidcToken',
          responses: { '201': { description: 'The upload token' } },
        },
      },
      '/api/v1/snap/ci-tokens/github-tokenless': {
        post: {
          operationId: 'createSnapTokenlessToken',
          responses: { '201': { description: 'The upload token' } },
        },
      },
    },
    components: {
      schemas: {
        CreateSnapBuildRequest: {
          type: 'object',
          properties: {
            parentCommits: { type: 'array', items: { type: 'string' }, maxItems: 750 },
          },
        },
      },
    },
  };
}

describe('renderApiOutputs', () => {
  it('writes the filtered spec as pretty JSON ending with a newline', async () => {
    const outputs = await renderApiOutputs(publishedSpec());
    const spec = JSON.parse(outputs.spec) as { paths: Record<string, unknown> };

    expect(outputs.spec.endsWith('}\n')).toBe(true);
    expect(outputs.spec).toContain('\n  "paths": {');
    expect(Object.keys(spec.paths)).toEqual([
      '/api/v1/projects/{projectId}/gherkin-sync',
      '/api/v1/projects/{projectId}/reports',
      '/api/v1/projects/{projectId}/result-statuses',
      '/api/v1/projects/{projectId}/runs',
      '/api/v1/projects/{projectId}/snap/builds',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/diffs',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/diffs/{diffUlid}/mask',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/files/{sha256}',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/screenshots/{screenshotUlid}/file',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/screenshots/{screenshotUlid}/image',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/shards/{shardUlid}:finalize',
      '/api/v1/projects/{projectId}/snap/builds/{buildUlid}:finalize',
      '/api/v1/projects/{projectId}/snap/builds:finalize',
      '/api/v1/projects/{projectId}/snap/reference-build',
      '/api/v1/projects/{projectId}/snap/settings',
      '/api/v1/projects/{projectId}/stability/ci-known-tests',
      '/api/v1/projects/{projectId}/stability/ci-policy',
      '/api/v1/public/stability/fork-credentials',
      '/api/v1/runs/{runUlid}/case-keys',
      '/api/v1/runs/{runUlid}/close',
      '/api/v1/runs/{runUlid}/results/{resultUlid}/attachments',
      '/api/v1/runs/{runUlid}/results/{resultUlid}/attachments:stage',
      '/api/v1/snap/ci-tokens/github-oidc',
      '/api/v1/snap/ci-tokens/github-tokenless',
    ]);
  });

  it('generates types for the kept operations only, under a header that names no source', async () => {
    const outputs = await renderApiOutputs(publishedSpec());

    // The same spec read from a file or from the public URL renders the same bytes, so a drift
    // check compares content only.
    expect(
      outputs.types.startsWith(
        '// Generated by scripts/generate-api.ts from the Probara OpenAPI. Do not edit.\n\n',
      ),
    ).toBe(true);
    expect(outputs.types).toContain('submitReport');
    expect(outputs.types).toContain('closeRun');
    expect(outputs.types).toContain('createRun');
    expect(outputs.types).toContain('stageResultAttachments');
    expect(outputs.types).toContain('commitResultAttachments');
    expect(outputs.types).toContain('listRunCaseKeys');
    expect(outputs.types).toContain('syncGherkin');
    expect(outputs.types).toContain('recorded: number');
    expect(outputs.types).not.toContain('listProjects');
    expect(outputs.types).not.toContain('listRuns');
    expect(outputs.types).not.toContain('deleteResultAttachments');
  });

  it('writes how many parent commits a Snap build takes, as the spec says', async () => {
    const { limits } = await renderApiOutputs(publishedSpec());
    expect(limits).toContain('export const SNAP_PARENT_COMMITS_MAX = 750;');
    const silent = { ...publishedSpec(), components: { schemas: { CreateSnapBuildRequest: {} } } };
    await expect(renderApiOutputs(silent)).rejects.toThrow('parentCommits');
  });

  it('keeps a field with a default optional: a request may leave it out', async () => {
    const spec = publishedSpec();
    const { post } = (spec.paths as Record<string, Record<string, unknown>>)[
      '/api/v1/projects/{projectId}/reports'
    ] as { post: Record<string, unknown> };
    post['requestBody'] = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { mode: { type: 'string', default: 'ci' } } },
        },
      },
    };
    post['responses'] = {
      '200': {
        description: 'Named',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Named' } } },
      },
    };
    const close = { type: 'boolean', default: false };
    const schemas = {
      ...(spec.components as { schemas: Record<string, unknown> }).schemas,
      Named: { type: 'object', properties: { close } },
    };

    const { types } = await renderApiOutputs({ ...spec, components: { schemas } });

    expect(types).toContain('mode?: string');
    expect(types).toContain('close?: boolean');
  });

  it('asks for the report, run creation, run close, result attachment, run case key, stability, result status, Gherkin sync and Snap operations', () => {
    expect(API_OPERATIONS).toEqual([
      { path: '/api/v1/projects/{projectId}/reports', method: 'post' },
      { path: '/api/v1/projects/{projectId}/runs', method: 'post' },
      { path: '/api/v1/runs/{runUlid}/close', method: 'post' },
      { path: '/api/v1/runs/{runUlid}/results/{resultUlid}/attachments:stage', method: 'post' },
      { path: '/api/v1/runs/{runUlid}/results/{resultUlid}/attachments', method: 'patch' },
      { path: '/api/v1/runs/{runUlid}/case-keys', method: 'get' },
      { path: '/api/v1/projects/{projectId}/stability/ci-policy', method: 'post' },
      { path: '/api/v1/projects/{projectId}/stability/ci-known-tests', method: 'get' },
      { path: '/api/v1/public/stability/fork-credentials', method: 'post' },
      { path: '/api/v1/projects/{projectId}/result-statuses', method: 'get' },
      { path: '/api/v1/projects/{projectId}/gherkin-sync', method: 'post' },
      { path: '/api/v1/projects/{projectId}/snap/settings', method: 'get' },
      { path: '/api/v1/projects/{projectId}/snap/builds', method: 'post' },
      { path: '/api/v1/projects/{projectId}/snap/builds', method: 'get' },
      { path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}', method: 'get' },
      { path: '/api/v1/projects/{projectId}/snap/reference-build', method: 'get' },
      {
        path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/files/{sha256}',
        method: 'put',
      },
      {
        path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/shards/{shardUlid}:finalize',
        method: 'post',
      },
      { path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}:finalize', method: 'post' },
      { path: '/api/v1/projects/{projectId}/snap/builds:finalize', method: 'post' },
      { path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/diffs', method: 'get' },
      {
        path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/screenshots/{screenshotUlid}/image',
        method: 'get',
      },
      {
        path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/screenshots/{screenshotUlid}/file',
        method: 'get',
      },
      {
        path: '/api/v1/projects/{projectId}/snap/builds/{buildUlid}/diffs/{diffUlid}/mask',
        method: 'get',
      },
      { path: '/api/v1/snap/ci-tokens/github-oidc', method: 'post' },
      { path: '/api/v1/snap/ci-tokens/github-tokenless', method: 'post' },
    ]);
  });
});

describe('findDrift', () => {
  const generated: ApiOutputs = {
    spec: '{}\n',
    types: 'export type A = 1;\n',
    limits: 'export const MAX = 1;\n',
  };
  const { limits } = generated;

  it('reports nothing when the committed files match', () => {
    expect(findDrift(generated, { ...generated })).toEqual([]);
  });

  it('reports each file that differs or is missing', () => {
    expect(findDrift(generated, { spec: '{ }\n', types: undefined, limits })).toEqual([
      'spec',
      'types',
    ]);
    expect(findDrift(generated, { ...generated, types: 'export type A = 2;\n' })).toEqual([
      'types',
    ]);
  });
});
