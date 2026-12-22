/**
 * What the commands of some services of AWS tell beyond their name: where they go, never what they
 * carry. Those that hand something to another program carry the trace to it.
 */
import type { Attributes, Client, RecordingSpan } from '@probara/error-core';
import { linkTo, withTrace } from './messaging.js';

type Input = Readonly<Record<string, unknown>>;

export interface ServiceCall {
  op?: string;
  attributes: Attributes;
}

export const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** The name at the end of a URL or of an ARN: neither tells the account it is in. */
const lastPart = (value: unknown): string | undefined => textOf(value)?.split(/[/:]/).at(-1);

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const fieldsOf = (value: unknown): Input =>
  typeof value === 'object' && value !== null ? (value as Input) : {};

const numberOf = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined;

const flagOf = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

const QUEUE_OPERATIONS: Readonly<
  Record<string, readonly [op: string, type: string, entries?: string]>
> = {
  SendMessage: ['queue.publish', 'send'],
  SendMessageBatch: ['queue.publish', 'send', 'Entries'],
  Publish: ['queue.publish', 'send'],
  PublishBatch: ['queue.publish', 'send', 'PublishBatchRequestEntries'],
  ReceiveMessage: ['queue.receive', 'receive'],
};

function queueCall(
  system: string,
  method: string,
  destination: string | undefined,
  input: Input,
): ServiceCall | undefined {
  const operation = QUEUE_OPERATIONS[method];
  if (operation === undefined) return undefined;
  const [op, type, entries] = operation;
  return {
    op,
    attributes: {
      'sentry.kind': type === 'send' ? 'producer' : 'consumer',
      'messaging.system': system,
      'messaging.destination.name': destination,
      'messaging.operation.name': method,
      'messaging.operation.type': type,
      'messaging.batch.message_count':
        entries === undefined ? undefined : listOf(input[entries]).length,
    },
  };
}

/** The names of the tables, indexes and attributes, and the limits, but no key nor value. */
function tableCall(method: string, input: Input): ServiceCall {
  const table = lastPart(input['TableName']);
  const tables = table === undefined ? Object.keys(fieldsOf(input['RequestItems'])) : [table];
  const throughput = fieldsOf(input['ProvisionedThroughput']);
  const names = (indexes: unknown): string[] | undefined => {
    const found = listOf(indexes).flatMap((raw) => {
      const index = fieldsOf(raw);
      const change = fieldsOf(index['Create'] ?? index['Update'] ?? index['Delete'] ?? index);
      return textOf(change['IndexName']) ?? [];
    });
    return found.length > 0 ? found : undefined;
  };
  return {
    op: 'db',
    attributes: {
      'db.system.name': 'aws.dynamodb',
      'db.operation.name': method,
      'db.collection.name': table,
      'aws.dynamodb.table_names':
        tables.length > 0 ? tables.map((name) => String(lastPart(name))) : undefined,
      'aws.dynamodb.index_name': textOf(input['IndexName']),
      'aws.dynamodb.consistent_read': flagOf(input['ConsistentRead']),
      'aws.dynamodb.scan_forward': flagOf(input['ScanIndexForward']),
      'aws.dynamodb.limit': numberOf(input['Limit']),
      'aws.dynamodb.select': textOf(input['Select']),
      'aws.dynamodb.projection': textOf(input['ProjectionExpression']),
      'aws.dynamodb.segment': numberOf(input['Segment']),
      'aws.dynamodb.total_segments': numberOf(input['TotalSegments']),
      'aws.dynamodb.exclusive_start_table': lastPart(input['ExclusiveStartTableName']),
      'aws.dynamodb.provisioned_read_capacity': numberOf(throughput['ReadCapacityUnits']),
      'aws.dynamodb.provisioned_write_capacity': numberOf(throughput['WriteCapacityUnits']),
      'aws.dynamodb.global_secondary_indexes': names(input['GlobalSecondaryIndexes']),
      'aws.dynamodb.local_secondary_indexes': names(input['LocalSecondaryIndexes']),
      'aws.dynamodb.global_secondary_index_updates': names(input['GlobalSecondaryIndexUpdates']),
    },
  };
}

function functionCall(method: string, input: Input): ServiceCall {
  const name = lastPart(input['FunctionName']);
  return {
    attributes: {
      'faas.invoked_name': name,
      'faas.invoked_provider': method === 'Invoke' ? 'aws' : undefined,
    },
  };
}

/** What `command` tells before it is sent. */
export function serviceCall(
  service: string,
  method: string,
  input: Input,
): ServiceCall | undefined {
  switch (service) {
    case 'S3':
      return { attributes: { 'aws.s3.bucket': textOf(input['Bucket']) } };
    case 'DynamoDB':
      return tableCall(method, input);
    case 'SQS':
      return queueCall('aws_sqs', method, lastPart(input['QueueUrl']), input);
    case 'SNS':
      return queueCall('aws_sns', method, lastPart(input['TopicArn'] ?? input['TargetArn']), input);
    case 'Lambda':
      return functionCall(method, input);
    case 'Kinesis':
      return {
        attributes: {
          'aws.kinesis.stream_name': textOf(input['StreamName']) ?? lastPart(input['StreamARN']),
        },
      };
    case 'Secrets Manager':
      return { attributes: { 'aws.secretsmanager.secret.name': lastPart(input['SecretId']) } };
    case 'SFN':
      return {
        attributes: {
          'aws.step_functions.state_machine.name': lastPart(input['stateMachineArn']),
          'aws.step_functions.activity.name': lastPart(input['activityArn']),
        },
      };
    default:
      return undefined;
  }
}

/** SQS takes ten attributes a message, those of the app among them. */
const MAX_MESSAGE_ATTRIBUTES = 10;

/** Lambda takes this many characters of context. */
const MAX_CLIENT_CONTEXT = 3583;

function headersOf(attributes: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fieldsOf(attributes)).map(([name, attribute]) => [
      name,
      fieldsOf(attribute)['StringValue'],
    ]),
  );
}

type Carry = (value: Input) => Input;

/** Adds the trace to the attributes of a message, when they have room for it. */
function messageCarrier(client: Client, span: RecordingSpan | undefined): Carry {
  return (message) => {
    const own = fieldsOf(message['MessageAttributes']);
    const given = headersOf(own);
    const carried = Object.entries(withTrace(client, given, span)).flatMap(([name, value]) =>
      value === given[name] ? [] : [[name, { DataType: 'String', StringValue: value }] as const],
    );
    const all = { ...own, ...Object.fromEntries(carried) };
    const hasRoom = Object.keys(all).length <= MAX_MESSAGE_ATTRIBUTES;
    return carried.length > 0 && hasRoom ? { ...message, MessageAttributes: all } : message;
  };
}

/** Adds the trace to what a function reads as `context.clientContext.custom`. */
function contextCarrier(client: Client, span: RecordingSpan | undefined): Carry {
  return (input) => {
    const encoded = textOf(input['ClientContext']);
    const own =
      encoded === undefined
        ? {}
        : fieldsOf(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')));
    const custom = withTrace(client, fieldsOf(own['custom']), span);
    const context = Buffer.from(JSON.stringify({ ...own, custom })).toString('base64');
    return context.length > MAX_CLIENT_CONTEXT ? input : { ...input, ClientContext: context };
  };
}

/** The attributes of a message that a command to receive asks for, with those of the trace. */
function askForTrace(input: Input): Input {
  const asked = listOf(input['MessageAttributeNames']);
  const names = new Set([...asked, 'sentry-trace', 'baggage', 'traceparent']);
  return { ...input, MessageAttributeNames: [...names] };
}

/** `input` with the trace of `span`, in a copy; nothing for a command that carries none. */
export function carryTrace(
  client: Client,
  span: RecordingSpan | undefined,
  service: string,
  method: string,
  input: Input,
): Input | undefined {
  const many = (key: string): Input => {
    const carry = messageCarrier(client, span);
    return { ...input, [key]: listOf(input[key]).map((entry) => carry(fieldsOf(entry))) };
  };
  switch (`${service}.${method}`) {
    case 'SQS.SendMessage':
    case 'SNS.Publish':
      return messageCarrier(client, span)(input);
    case 'SQS.SendMessageBatch':
      return many('Entries');
    case 'SNS.PublishBatch':
      return many('PublishBatchRequestEntries');
    case 'SQS.ReceiveMessage':
      return askForTrace(input);
    case 'Lambda.Invoke':
      return contextCarrier(client, span)(input);
    default:
      return undefined;
  }
}

function received(span: RecordingSpan, output: Input): Attributes {
  const messages = listOf(output['Messages']).map(fieldsOf);
  for (const message of messages) {
    const link = linkTo(headersOf(message['MessageAttributes']));
    if (link === undefined) continue;
    span.addLink({
      ...link,
      attributes: { 'messaging.message.id': textOf(message['MessageId']) },
    });
  }
  return { 'messaging.batch.message_count': messages.length };
}

function readTable(output: Input): Attributes {
  const capacity = output['ConsumedCapacity'];
  const consumed = Array.isArray(capacity) ? capacity : [capacity];
  return {
    'aws.dynamodb.count': numberOf(output['Count']),
    'aws.dynamodb.scanned_count': numberOf(output['ScannedCount']),
    'aws.dynamodb.table_count': Array.isArray(output['TableNames'])
      ? output['TableNames'].length
      : undefined,
    'aws.dynamodb.consumed_capacity':
      capacity === undefined ? undefined : consumed.map((units) => JSON.stringify(units)),
  };
}

/** What the answer to a command tells. */
export function answered(
  span: RecordingSpan,
  service: string,
  method: string,
  output: Input,
): Attributes {
  if (service === 'DynamoDB') return readTable(output);
  if (method === 'ReceiveMessage') return received(span, output);
  if (method === 'SendMessage' || method === 'Publish') {
    return { 'messaging.message.id': textOf(output['MessageId']) };
  }
  if (service === 'Lambda' && method === 'Invoke') {
    return { 'faas.invocation_id': textOf(fieldsOf(output['$metadata'])['requestId']) };
  }
  return {};
}
