/** Commands sent with the clients of the AWS SDK for JavaScript, version 3. */
import type { Attributes, Client, Integration, RecordingSpan } from '@probara/error-core';
import { currentClient } from '../sdk.js';
import { bedrockCall, type BedrockCall } from './ai/bedrock.js';
import {
  canTrace,
  isInsideModelCall,
  traceModelCall,
  type GenAiOptions,
  type ModelSpan,
} from './ai/model-call.js';
import { answered, carryTrace, serviceCall, textOf } from './aws-services.js';
import {
  callSpan,
  inThisScope,
  traceSpan,
  withLastCallback,
  type CallDescription,
} from './calls.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall, type AnyFunction } from './load.js';
import { observe } from './promises.js';

interface AwsClient {
  config?: { serviceId?: unknown; region?: unknown };
  constructor: { name: string };
}

interface Command {
  input?: Readonly<Record<string, unknown>>;
  constructor: { name: string };
}

interface Metadata {
  $metadata?: { httpStatusCode?: number; requestId?: string };
}

const serviceOf = (client: AwsClient): string =>
  textOf(client.config?.serviceId) ?? client.constructor.name.replace(/Client$/, '');

const methodOf = (command: Command): string => command.constructor.name.replace(/Command$/, '');

function describe(client: AwsClient, command: Command): CallDescription {
  const service = serviceOf(client);
  const method = methodOf(command);
  const { op = 'rpc', attributes } = serviceCall(service, method, command.input ?? {}) ?? {};
  return {
    name: `${service}.${method}`,
    op,
    attributes: {
      'sentry.origin': 'auto.rpc.aws_sdk',
      'sentry.kind': 'client',
      'rpc.system': 'aws-api',
      'rpc.service': service,
      'rpc.method': method,
      ...attributes,
    },
  };
}

/** The same command with another input: the app may send its own again. */
const withInput = (command: Command, input: Command['input']): Command =>
  Object.create(command, {
    input: { value: input, enumerable: true, writable: true, configurable: true },
  }) as Command;

/** The region of a client is known once its configuration is read. */
function addRegion(span: RecordingSpan, { config }: AwsClient): void {
  const { region } = config ?? {};
  if (typeof region !== 'function') return;
  void Promise.resolve(Reflect.apply(region, config, [])).then(
    (value) => {
      const isInvocation = span.attributes['faas.invoked_provider'] !== undefined;
      span.setAttributes({
        'cloud.region': textOf(value),
        'faas.invoked_region': isInvocation ? textOf(value) : undefined,
      });
    },
    () => undefined,
  );
}

const metadataOf = (value: unknown): Attributes => {
  const { httpStatusCode, requestId } = (value as Metadata | undefined)?.$metadata ?? {};
  return { 'http.response.status_code': httpStatusCode, 'aws.request_id': requestId };
};

/** Asks a model of Amazon Bedrock: the command is the span of the model call. */
function askModel(
  client: Client,
  { call, settle }: BedrockCall,
  options: GenAiOptions,
  original: AnyFunction,
  sender: AwsClient,
  args: unknown[],
): unknown {
  const open: { call?: ModelSpan } = {};
  const signal = (args[1] as { abortSignal?: unknown } | undefined)?.abortSignal;
  const done = (output: unknown): void => {
    open.call?.span?.setAttributes(metadataOf(output));
    if (open.call !== undefined) settle(open.call, output, signal);
  };
  const failed = (error: unknown): void => {
    open.call?.span?.setAttributes(metadataOf(error));
    open.call?.fail(error);
  };
  const given = withLastCallback(args, (callback) => {
    const own = inThisScope(client, callback);
    return function (this: unknown, ...answered) {
      attempt(() => {
        if (answered[0]) failed(answered[0]);
        else done(answered[1]);
      });
      return Reflect.apply(own, this, answered);
    };
  });
  const { call: opened, result } = traceModelCall(client, call, options, () =>
    Reflect.apply(original, sender, given.args),
  );
  open.call = opened;
  const { span } = opened;
  if (span !== undefined) {
    attempt(() => {
      addRegion(span, sender);
    });
  }
  return given.hasCallback ? result : observe(result, done, failed);
}

export type AwsOptions = GenAiOptions;

/**
 * Records the commands sent with the clients of the AWS SDK version 3, never their input. On by
 * default while tracing is. The options say when to record what is said to the models of Amazon
 * Bedrock and what they answer.
 */
export function awsIntegration(options: AwsOptions = {}): Integration {
  return instrumentation('Aws', (client: Client) =>
    onCall('aws.send', (original, self, args) => {
      const sender = self as AwsClient;
      const command = args[0] as Command;
      const model = attempt(() =>
        serviceOf(sender) === 'Bedrock Runtime' && canTrace(client) && !isInsideModelCall()
          ? bedrockCall(methodOf(command), command.input ?? {})
          : undefined,
      );
      if (model !== undefined) {
        const { attributes } = describe(sender, command);
        const { origin } = model.call;
        const own = { 'sentry.origin': origin, ...model.call.attributes };
        const call = { ...model.call, attributes: { ...attributes, ...own } };
        return askModel(client, { ...model, call }, options, original, sender, args);
      }
      const span = callSpan(client, () => describe(sender, command));
      if (span !== undefined) {
        attempt(() => {
          addRegion(span, sender);
        });
      }
      const service = serviceOf(sender);
      const method = methodOf(command);
      const carried =
        currentClient() === client
          ? attempt(() => carryTrace(client, span, service, method, command.input ?? {}))
          : undefined;
      const given = carried === undefined ? args : [withInput(command, carried), ...args.slice(1)];
      return traceSpan(client, span, original, self, given, (recorded, result) => {
        recorded.setAttributes({
          ...metadataOf(result),
          ...answered(recorded, service, method, (result ?? {}) as Record<string, unknown>),
        });
      });
    }),
  );
}
