/** Commands sent with the clients of the AWS SDK for JavaScript, version 3. */
import type { Attributes, Client, Integration, RecordingSpan } from '@probara/error-core';
import { callSpan, traceSpan, type CallDescription } from './calls.js';
import { attempt, instrumentation } from './lifecycle.js';
import { onCall } from './load.js';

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

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** The name at the end of a URL or of an ARN: neither tells the account it is in. */
const lastPart = (value: unknown): string | undefined => textOf(value)?.split(/[/:]/).at(-1);

const QUEUE_OPERATIONS: Readonly<Record<string, readonly [op: string, type: string]>> = {
  SendMessage: ['queue.publish', 'send'],
  SendMessageBatch: ['queue.publish', 'send'],
  Publish: ['queue.publish', 'send'],
  PublishBatch: ['queue.publish', 'send'],
  ReceiveMessage: ['queue.receive', 'receive'],
};

function queueCall(system: string, method: string, destination: string | undefined) {
  const operation = QUEUE_OPERATIONS[method];
  if (operation === undefined) return undefined;
  const [op, type] = operation;
  return {
    op,
    attributes: {
      'sentry.kind': type === 'send' ? 'producer' : 'consumer',
      'messaging.system': system,
      'messaging.destination.name': destination,
      'messaging.operation.name': method,
      'messaging.operation.type': type,
    },
  };
}

/** What a command of some services tells beyond its name: where it goes, never what it carries. */
function serviceCall(
  service: string,
  method: string,
  input: Readonly<Record<string, unknown>>,
): { op?: string; attributes: Attributes } | undefined {
  switch (service) {
    case 'S3':
      return { attributes: { 'aws.s3.bucket': textOf(input['Bucket']) } };
    case 'DynamoDB':
      return {
        op: 'db',
        attributes: {
          'db.system.name': 'aws.dynamodb',
          'db.operation.name': method,
          'db.collection.name': textOf(input['TableName']),
        },
      };
    case 'SQS':
      return queueCall('aws_sqs', method, lastPart(input['QueueUrl']));
    case 'SNS':
      return queueCall('aws_sns', method, lastPart(input['TopicArn']));
    case 'Lambda':
      return { attributes: { 'faas.invoked_name': lastPart(input['FunctionName']) } };
    default:
      return undefined;
  }
}

function describe(client: AwsClient, command: Command): CallDescription {
  const service =
    textOf(client.config?.serviceId) ?? client.constructor.name.replace(/Client$/, '');
  const method = command.constructor.name.replace(/Command$/, '');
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

/** The region of a client is known once its configuration is read. */
function addRegion(span: RecordingSpan, { config }: AwsClient): void {
  const { region } = config ?? {};
  if (typeof region !== 'function') return;
  void Promise.resolve(Reflect.apply(region, config, [])).then(
    (value) => span.setAttributes({ 'cloud.region': textOf(value) }),
    () => undefined,
  );
}

/**
 * Records the commands sent with the clients of the AWS SDK version 3, never their input. On by
 * default while tracing is.
 */
export function awsIntegration(): Integration {
  return instrumentation('Aws', (client: Client) =>
    onCall('aws.send', (original, self, args) => {
      const sender = self as AwsClient;
      const span = callSpan(client, () => describe(sender, args[0] as Command));
      if (span !== undefined) {
        attempt(() => {
          addRegion(span, sender);
        });
      }
      return traceSpan(client, span, original, self, args, (recorded, result) => {
        const { httpStatusCode, requestId } = (result as Metadata | undefined)?.$metadata ?? {};
        recorded.setAttributes({
          'http.response.status_code': httpStatusCode,
          'aws.request_id': requestId,
        });
      });
    }),
  );
}
