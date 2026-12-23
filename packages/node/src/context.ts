/**
 * What the process tells about where an event happened: the runtime, the OS, the device, the
 * culture, the app and the cloud it runs in.
 */
import { arch, cpus, freemem, release, totalmem, type, uptime } from 'node:os';
import { contextAttributes, type Attributes, type ProbaraEvent } from '@probara/error-core';

type Context = Record<string, unknown>;

function deviceContext(): Context {
  const processors = cpus();
  const device: Context = {
    arch: arch(),
    memory_size: totalmem(),
    free_memory: freemem(),
    processor_count: processors.length,
    boot_time: new Date(Date.now() - uptime() * 1000).toISOString(),
  };
  const [first] = processors;
  if (first !== undefined) {
    device['cpu_description'] = first.model;
    device['processor_frequency'] = first.speed;
  }
  return device;
}

function cultureContext(): Context | undefined {
  try {
    const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions();
    return { locale, timezone: timeZone };
  } catch {
    return undefined;
  }
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
}

function cloud(provider: string, platform: string, region: string | undefined): Context {
  return {
    'cloud.provider': provider,
    'cloud.platform': platform,
    ...(region === undefined ? {} : { 'cloud.region': region }),
  };
}

/** The cloud the process runs in, read from the variables each platform sets; none elsewhere. */
export function cloudResourceContext(): Context | undefined {
  if (env('AWS_LAMBDA_FUNCTION_NAME') !== undefined) {
    return cloud('aws', 'aws_lambda', env('AWS_REGION'));
  }
  if (env('ECS_CONTAINER_METADATA_URI_V4') !== undefined) {
    return cloud('aws', 'aws_ecs', env('AWS_REGION'));
  }
  if (env('VERCEL') !== undefined) return cloud('vercel', 'vercel', env('VERCEL_REGION'));
  if (env('K_SERVICE') !== undefined) {
    return cloud('gcp', 'gcp_cloud_run', env('GOOGLE_CLOUD_REGION'));
  }
  if (env('FUNCTION_TARGET') !== undefined) {
    return cloud('gcp', 'gcp_cloud_functions', env('FUNCTION_REGION'));
  }
  if (env('WEBSITE_SITE_NAME') !== undefined) {
    return cloud('azure', 'azure_app_service', env('REGION_NAME'));
  }
  if (env('FLY_APP_NAME') !== undefined) return cloud('fly', 'fly_machines', env('FLY_REGION'));
  if (env('RENDER') !== undefined) return cloud('render', 'render', undefined);
  if (env('DYNO') !== undefined) return cloud('heroku', 'heroku', undefined);
  if (env('RAILWAY_ENVIRONMENT') !== undefined) {
    return cloud('railway', 'railway', env('RAILWAY_REPLICA_REGION'));
  }
  return undefined;
}

/** Where the process runs, as the attributes of the first span of a trace. */
export function processAttributes(): Attributes {
  const { memory_size, processor_count, arch: architecture, cpu_description } = deviceContext();
  const culture = cultureContext();
  return {
    ...contextAttributes({
      os: { name: type(), version: release() },
      device: { memory_size, processor_count, arch: architecture, cpu_description },
      ...(culture === undefined ? {} : { culture }),
    }),
    'process.runtime.name': 'node',
    'process.runtime.version': process.version,
    ...(cloudResourceContext() as Attributes | undefined),
  };
}

/**
 * `event` with the `runtime`, `os`, `device`, `culture`, `app` and, when detected,
 * `cloud_resource` contexts, and the server name.
 */
export function withProcess(event: ProbaraEvent, serverName: string | undefined): ProbaraEvent {
  const startedAt = Date.now() - process.uptime() * 1000;
  const culture = cultureContext();
  const cloudResource = cloudResourceContext();
  const out: ProbaraEvent = {
    ...event,
    contexts: {
      runtime: { name: 'node', version: process.version },
      os: { name: type(), version: release() },
      device: deviceContext(),
      ...(culture === undefined ? {} : { culture }),
      app: {
        app_start_time: new Date(startedAt).toISOString(),
        app_memory: process.memoryUsage.rss(),
      },
      ...(cloudResource === undefined ? {} : { cloud_resource: cloudResource }),
      ...event.contexts,
    },
  };
  if (serverName !== undefined && out.server_name === undefined) out.server_name = serverName;
  return out;
}
