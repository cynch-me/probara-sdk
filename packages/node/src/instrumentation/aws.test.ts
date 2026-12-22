/** The spans of the clients of AWS, against a server that answers as its services do. */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  BatchGetItemCommand,
  DynamoDBClient,
  GetItemCommand,
  QueryCommand,
} from '@aws-sdk/client-dynamodb';
import { KinesisClient, PutRecordCommand } from '@aws-sdk/client-kinesis';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { PublishBatchCommand, PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import {
  ReceiveMessageCommand,
  SQSClient,
  SendMessageBatchCommand,
  SendMessageCommand,
} from '@aws-sdk/client-sqs';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import {
  attribute,
  elsewhere,
  listen,
  segmentsSent,
  tree,
  type SentSpan,
} from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
const digest = createHash('md5').update('secret-body').digest('hex');

interface Asked {
  target: string;
  path: string;
  context: string | undefined;
  body: string;
}

/** What the services answer to the commands that are read back, by the end of their target. */
const ANSWERS: Readonly<Record<string, object | undefined>> = {
  Query: {
    Items: [],
    Count: 2,
    ScannedCount: 5,
    ConsumedCapacity: { TableName: 'users', CapacityUnits: 3 },
  },
  ReceiveMessage: {
    Messages: [
      {
        MessageId: 'message-1',
        Body: 'secret-body',
        MD5OfBody: digest,
        MessageAttributes: {
          'sentry-trace': {
            DataType: 'String',
            StringValue: `${'a'.repeat(32)}-${'b'.repeat(16)}-1`,
          },
        },
      },
      { MessageId: 'message-2', Body: 'secret-body', MD5OfBody: digest },
    ],
  },
  SendMessageBatch: { Successful: [], Failed: [] },
};

async function config(asked: Asked[] = []) {
  const server = await listen(
    elsewhere(
      createServer((request, response) => {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => (body += chunk));
        request.on('end', () => {
          const context = request.headers['x-amz-client-context'] as string | undefined;
          const answer = ANSWERS[String(request.headers['x-amz-target']).split('.').at(-1) ?? ''];
          asked.push({
            target: String(request.headers['x-amz-target']),
            path: String(request.url),
            context,
            body,
          });
          const target = String(request.headers['x-amz-target'] ?? '');
          response.setHeader('x-amzn-requestid', 'request-1');
          if (answer !== undefined) response.end(JSON.stringify(answer));
          else if (request.method === 'GET') {
            response.statusCode = 404;
            response.end('<Error><Code>NoSuchKey</Code><Message>secret-key</Message></Error>');
          } else if (target.includes('DynamoDB')) response.end('{"Item":{"id":{"S":"1"}}}');
          else if (target.includes('SQS'))
            response.end(JSON.stringify({ MessageId: 'message-1', MD5OfMessageBody: digest }));
          else if (body.includes('Action=')) {
            const [, action] = /Action=(\w+)/.exec(body) ?? [];
            const result = '<MessageId>message-1</MessageId>';
            response.end(
              `<${action}Response><${action}Result>${result}</${action}Result></${action}Response>`,
            );
          } else if (target !== '') response.end('{}');
          else response.end();
        });
      }),
    ),
  );
  sdk.after(() => {
    server.close();
  });
  return {
    endpoint: server.origin,
    region: 'eu-west-1',
    credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'hunter2' },
    maxAttempts: 1,
  };
}

const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

describe('AWS SDK', () => {
  it('records each command with its service, and never what it carries', async () => {
    sdk.init();
    const options = await config();
    const storage = new S3Client({ ...options, forcePathStyle: true });
    const [item, message] = await inRequest(async () => {
      await storage.send(new PutObjectCommand({ Bucket: 'photos', Key: 'secret-key', Body: 'x' }));
      return [
        await new DynamoDBClient(options).send(
          new GetItemCommand({ TableName: 'users', Key: { id: { S: 'secret-id' } } }),
        ),
        await new SQSClient(options).send(
          new SendMessageCommand({
            QueueUrl: `${options.endpoint}/123/orders`,
            MessageBody: 'secret-body',
          }),
        ),
      ];
    });
    expect(item).toMatchObject({ Item: { id: { S: '1' } } });
    expect(message).toMatchObject({ MessageId: 'message-1' });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans).filter((line) => !line.includes('http.client'))).toEqual([
      'test request',
      '  rpc S3.PutObject',
      '  db DynamoDB.GetItem',
      '  queue.publish SQS.SendMessage',
    ]);
    const [put, get, send] = ['S3.PutObject', 'DynamoDB.GetItem', 'SQS.SendMessage'].map((name) =>
      spans.find((span) => span.name === name),
    );
    expect(attribute(put, 'sentry.origin')).toBe('auto.rpc.aws_sdk');
    expect(attribute(put, 'rpc.service')).toBe('S3');
    expect(attribute(put, 'rpc.method')).toBe('PutObject');
    expect(attribute(put, 'aws.s3.bucket')).toBe('photos');
    expect(attribute(put, 'cloud.region')).toBe('eu-west-1');
    expect(attribute(put, 'http.response.status_code')).toBe(200);
    expect(attribute(put, 'aws.request_id')).toBe('request-1');
    expect(attribute(get, 'db.system.name')).toBe('aws.dynamodb');
    expect(attribute(get, 'db.collection.name')).toBe('users');
    expect(attribute(send, 'messaging.system')).toBe('aws_sqs');
    expect(attribute(send, 'messaging.destination.name')).toBe('orders');
    const own = spans.filter(({ name }) => /^(S3|DynamoDB|SQS)\./.test(name));
    expect(JSON.stringify(own)).not.toMatch(/secret|hunter2|AKIA/);
  });

  it('tells of a command that failed, through its callback too', async () => {
    sdk.init();
    const storage = new S3Client({ ...(await config()), forcePathStyle: true });
    const command = new GetObjectCommand({ Bucket: 'photos', Key: 'none' });
    const error = await inRequest(
      () =>
        new Promise<unknown>((resolve) => {
          storage.send(command, (failure) => {
            resolve(failure);
          });
        }),
    );
    expect(error).toMatchObject({ name: 'NoSuchKey' });
    const spans = await segmentsSent(sdk.ingest);
    const get = spans.find(({ name }) => name === 'S3.GetObject');
    expect(get?.status).toBe('error');
    expect(attribute(get, 'error.type')).toBe('NoSuchKey');
    expect(attribute(get, 'http.response.status_code')).toBe(404);
  });

  const named = (spans: readonly SentSpan[], name: string) =>
    spans.find((span) => span.name === name);

  it('names what each service is asked for, without the account it is in', async () => {
    sdk.init();
    const options = await config();
    const arn = (rest: string) => `arn:aws:service:eu-west-1:123456789012:${rest}`;
    await inRequest(async () => {
      const { requestHandler } = new S3Client(options).config;
      await new KinesisClient({ ...options, requestHandler }).send(
        new PutRecordCommand({
          StreamName: 'clicks',
          Data: new Uint8Array([1]),
          PartitionKey: 'secret-key',
        }),
      );
      await new SecretsManagerClient(options).send(
        new GetSecretValueCommand({ SecretId: arn('secret:db-password') }),
      );
      await new SFNClient(options).send(
        new StartExecutionCommand({
          stateMachineArn: arn('stateMachine:checkout'),
          input: '{"secret":1}',
        }),
      );
      await new DynamoDBClient(options).send(
        new BatchGetItemCommand({
          RequestItems: { users: { Keys: [{ id: { S: 'secret-id' } }] }, orders: { Keys: [] } },
        }),
      );
      await new DynamoDBClient(options).send(
        new QueryCommand({
          TableName: 'users',
          IndexName: 'by-email',
          Limit: 10,
          ConsistentRead: true,
          ScanIndexForward: false,
          Select: 'COUNT',
          ProjectionExpression: 'id',
          KeyConditionExpression: 'email = :email',
          ExpressionAttributeValues: { ':email': { S: 'secret@example.com' } },
        }),
      );
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(attribute(named(spans, 'Kinesis.PutRecord'), 'aws.kinesis.stream_name')).toBe('clicks');
    const secret = named(spans, 'Secrets Manager.GetSecretValue');
    expect(attribute(secret, 'aws.secretsmanager.secret.name')).toBe('db-password');
    const machine = named(spans, 'SFN.StartExecution');
    expect(attribute(machine, 'aws.step_functions.state_machine.name')).toBe('checkout');
    const batch = named(spans, 'DynamoDB.BatchGetItem');
    expect(attribute(batch, 'aws.dynamodb.table_names')).toEqual(['users', 'orders']);
    const query = named(spans, 'DynamoDB.Query');
    const told = {
      table_names: ['users'],
      index_name: 'by-email',
      limit: 10,
      consistent_read: true,
      scan_forward: false,
      select: 'COUNT',
      projection: 'id',
      count: 2,
      scanned_count: 5,
      consumed_capacity: ['{"TableName":"users","CapacityUnits":3}'],
    };
    for (const [key, value] of Object.entries(told)) {
      expect(attribute(query, `aws.dynamodb.${key}`)).toEqual(value);
    }
    const own = spans.filter(({ name }) => /^[A-Z]\w+( Manager)?\./.test(name));
    expect(own).toHaveLength(5);
    expect(JSON.stringify(own)).not.toMatch(/secret-|secret@|123456789012/);
  });

  it('hands the trace to the messages it sends, and leaves the input of the app as it is', async () => {
    sdk.init();
    const asked: Asked[] = [];
    const options = await config(asked);
    const queue = `${options.endpoint}/123/orders`;
    const full = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [
        `own-${String(index)}`,
        { DataType: 'String', StringValue: 'x' },
      ]),
    );
    const one = { QueueUrl: queue, MessageBody: 'secret-body' };
    await inRequest(async () => {
      const queues = new SQSClient(options);
      await queues.send(new SendMessageCommand(one));
      await queues.send(new SendMessageCommand({ ...one, MessageAttributes: full }));
      await queues.send(
        new SendMessageBatchCommand({
          QueueUrl: queue,
          Entries: [
            { Id: '1', MessageBody: 'x' },
            { Id: '2', MessageBody: 'y' },
          ],
        }),
      );
      const topics = new SNSClient(options);
      const TopicArn = 'arn:aws:sns:eu-west-1:123456789012:news';
      await topics.send(new PublishCommand({ TopicArn, Message: 'hello' }));
      await topics.send(
        new PublishBatchCommand({
          TopicArn,
          PublishBatchRequestEntries: [{ Id: '1', Message: 'hello' }],
        }),
      );
    });
    expect(one).toEqual({ QueueUrl: queue, MessageBody: 'secret-body' });
    const spans = await segmentsSent(sdk.ingest);
    const [single, crowded, batch, news, newsBatch] = asked.map(({ body }) => body);
    const send = named(spans, 'SQS.SendMessage');
    const carrier = (name: string) =>
      `${String(send?.trace_id)}-${String(named(spans, name)?.span_id)}-1`;
    const { MessageAttributes } = JSON.parse(String(single)) as {
      MessageAttributes: Record<string, { StringValue: string }>;
    };
    expect(MessageAttributes['sentry-trace']?.StringValue).toBe(carrier('SQS.SendMessage'));
    expect(MessageAttributes['baggage']?.StringValue).toContain(send?.trace_id);
    expect(attribute(send, 'messaging.message.id')).toBe('message-1');
    expect(JSON.parse(String(crowded))).toMatchObject({ MessageAttributes: full });
    expect(crowded).not.toContain('baggage');
    expect(String(batch).split(carrier('SQS.SendMessageBatch'))).toHaveLength(3);
    expect(attribute(named(spans, 'SQS.SendMessageBatch'), 'messaging.batch.message_count')).toBe(
      2,
    );
    expect(decodeURIComponent(String(news))).toContain(carrier('SNS.Publish'));
    expect(decodeURIComponent(String(newsBatch))).toContain(carrier('SNS.PublishBatch'));
  });

  it('links the messages it receives to who sent them', async () => {
    sdk.init();
    const asked: Asked[] = [];
    const options = await config(asked);
    const answer = await inRequest(() =>
      new SQSClient(options).send(
        new ReceiveMessageCommand({
          QueueUrl: `${options.endpoint}/123/orders`,
          MessageAttributeNames: ['tenant'],
        }),
      ),
    );
    expect(answer.Messages).toHaveLength(2);
    expect(JSON.parse(String(asked[0]?.body))).toMatchObject({
      MessageAttributeNames: expect.arrayContaining([
        'tenant',
        'sentry-trace',
        'baggage',
      ]) as string[],
    });
    const spans = await segmentsSent(sdk.ingest);
    const receive = named(spans, 'SQS.ReceiveMessage');
    expect(attribute(receive, 'messaging.batch.message_count')).toBe(2);
    expect(receive).toMatchObject({
      links: [
        {
          trace_id: 'a'.repeat(32),
          span_id: 'b'.repeat(16),
          attributes: { 'messaging.message.id': { value: 'message-1' } },
        },
      ],
    });
  });

  it('hands the trace to the function it invokes, with the context the app gave', async () => {
    sdk.init();
    const asked: Asked[] = [];
    const lambda = new LambdaClient(await config(asked));
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
    const huge = encode({ custom: { own: 'x'.repeat(2500) } });
    const FunctionName = 'arn:aws:lambda:eu-west-1:123456789012:function:resize';
    await inRequest(async () => {
      await lambda.send(
        new InvokeCommand({
          FunctionName,
          ClientContext: encode({ client: { appId: 'a' }, custom: { own: 'kept' } }),
        }),
      );
      await lambda.send(new InvokeCommand({ FunctionName, ClientContext: huge }));
    });
    const spans = await segmentsSent(sdk.ingest);
    const invoke = named(spans, 'Lambda.Invoke');
    const sent = JSON.parse(Buffer.from(String(asked[0]?.context), 'base64').toString()) as unknown;
    expect(sent).toMatchObject({
      client: { appId: 'a' },
      custom: {
        own: 'kept',
        'sentry-trace': `${String(invoke?.trace_id)}-${String(invoke?.span_id)}-1`,
        baggage: expect.stringContaining(String(invoke?.trace_id)) as string,
      },
    });
    expect(asked[1]?.context).toBe(huge);
    expect(attribute(invoke, 'faas.invoked_name')).toBe('resize');
    expect(attribute(invoke, 'faas.invoked_provider')).toBe('aws');
    expect(attribute(invoke, 'faas.invoked_region')).toBe('eu-west-1');
    expect(attribute(invoke, 'faas.invocation_id')).toBe('request-1');
  });

  const LIMIT = 1_048_576;
  const attributesOf = (body: string | undefined) =>
    (JSON.parse(String(body)) as { MessageAttributes?: Record<string, unknown> }).MessageAttributes;

  it.each([LIMIT, LIMIT - 300, 262_144, 262_044])(
    'sends a message of %i bytes as it is, since the trace does not fit',
    async (size) => {
      sdk.init();
      const asked: Asked[] = [];
      const options = await config(asked);
      const MessageBody = 'é'.repeat(size / 2);
      await inRequest(() =>
        new SQSClient(options)
          .send(new SendMessageCommand({ QueueUrl: `${options.endpoint}/1/q`, MessageBody }))
          .catch(() => undefined),
      );
      expect(JSON.parse(String(asked[0]?.body))).toMatchObject({ MessageBody });
      expect(attributesOf(asked[0]?.body)).toBeUndefined();
    },
  );

  it('keeps a batch and a topic under their limits', async () => {
    sdk.init();
    const asked: Asked[] = [];
    const options = await config(asked);
    const queues = new SQSClient(options);
    const batch = (rest: number) => ({
      QueueUrl: `${options.endpoint}/1/q`,
      Entries: Array.from({ length: 8 }, (_, index) => ({
        Id: String(index),
        MessageBody: 'x'.repeat(LIMIT / 8 - rest),
      })),
    });
    const topics = new SNSClient(options);
    const news = { TopicArn: 'arn:aws:sns:eu-west-1:1:news', Message: 'x'.repeat(262_000) };
    await inRequest(async () => {
      await queues.send(new SendMessageBatchCommand(batch(0)));
      await queues.send(new SendMessageBatchCommand(batch(100)));
      await topics.send(new PublishCommand(news));
      await topics.send(
        new PublishBatchCommand({
          TopicArn: news.TopicArn,
          PublishBatchRequestEntries: [
            { Id: '1', Message: 'x'.repeat(130_900) },
            { Id: '2', Message: 'x'.repeat(130_900) },
          ],
        }),
      );
    });
    const [full, spare, topic, topicBatch] = asked.map(({ body }) => body);
    const { Entries } = JSON.parse(String(spare)) as {
      Entries: { MessageAttributes?: Record<string, { StringValue: string }> }[];
    };
    const carrying = Entries.filter(({ MessageAttributes }) => MessageAttributes !== undefined);
    expect(full).not.toContain('sentry-trace');
    expect(carrying.length).toBeGreaterThan(0);
    expect(carrying.length).toBeLessThan(8);
    const sizeOf = (attributes: Record<string, { StringValue: string }> = {}) =>
      Object.entries(attributes).reduce(
        (size, [name, { StringValue }]) => size + `${name}String${StringValue}`.length,
        0,
      );
    const added = Entries.reduce((size, entry) => size + sizeOf(entry.MessageAttributes), 0);
    expect(added).toBeLessThanOrEqual(800);
    expect(topic).not.toContain('sentry-trace');
    expect(String(topicBatch).split('=sentry-trace&')).toHaveLength(2);
  });

  it('adds nothing without tracing, unless the request goes on with a trace', async () => {
    Probara.init({ dsn: sdk.ingest.dsn });
    const asked: Asked[] = [];
    const options = await config(asked);
    const queues = new SQSClient(options);
    const functions = new LambdaClient(options);
    const QueueUrl = `${options.endpoint}/1/q`;
    const send = async () => {
      await queues.send(new SendMessageCommand({ QueueUrl, MessageBody: 'secret-body' }));
      await functions.send(new InvokeCommand({ FunctionName: 'f' }));
    };
    await send();
    await queues.send(new ReceiveMessageCommand({ QueueUrl }));
    expect(attributesOf(asked[0]?.body)).toBeUndefined();
    expect(asked[1]?.context).toBeUndefined();
    expect(JSON.parse(String(asked[2]?.body))).toEqual({ QueueUrl });
    const traceId = 'c'.repeat(32);
    await Probara.continueTrace({ sentryTrace: `${traceId}-${'d'.repeat(16)}-1` }, send);
    expect(JSON.stringify(attributesOf(asked[3]?.body))).toContain(traceId);
    expect(Buffer.from(String(asked[4]?.context), 'base64').toString()).toContain(traceId);
  });

  it('keeps an attribute of the app that has a name of the trace', async () => {
    sdk.init();
    const asked: Asked[] = [];
    const options = await config(asked);
    const baggage = { DataType: 'Binary', BinaryValue: new Uint8Array([1, 2, 3]) };
    await inRequest(() =>
      new SQSClient(options).send(
        new SendMessageCommand({
          QueueUrl: `${options.endpoint}/1/q`,
          MessageBody: 'secret-body',
          MessageAttributes: { baggage },
        }),
      ),
    );
    expect(attributesOf(asked[0]?.body)).toMatchObject({
      baggage: { DataType: 'Binary', BinaryValue: 'AQID' },
      'sentry-trace': { DataType: 'String' },
    });
  });

  it('sends a batch without entries as the app wrote it', async () => {
    sdk.init();
    const asked: Asked[] = [];
    const options = await config(asked);
    const input = { QueueUrl: `${options.endpoint}/1/q` } as never;
    // The client reads the entries once it is answered, and fails by itself.
    await inRequest(() =>
      new SQSClient(options).send(new SendMessageBatchCommand(input)).catch(() => undefined),
    );
    expect(JSON.parse(String(asked[0]?.body))).not.toHaveProperty('Entries');
  });

  const contextSent = async (ClientContext: string) => {
    sdk.init();
    const asked: Asked[] = [];
    const lambda = new LambdaClient(await config(asked));
    await inRequest(() => lambda.send(new InvokeCommand({ FunctionName: 'f', ClientContext })));
    return asked[0]?.context;
  };

  it.each([
    '"hello"',
    '123',
    'null',
    '[1,2]',
    'not json',
    '{"custom":"text"}',
    '{"custom":null}',
    '{"custom":[1]}',
    '{"custom":{"a":1},"custom":{}}',
    '{"custom":{"sentry-trace":"own"}}',
  ])('keeps the client context %s', async (text) => {
    const given = Buffer.from(text).toString('base64');
    expect(await contextSent(given)).toBe(given);
  });

  it('keeps a client context that is not text', async () => {
    const given = Buffer.from('{"name":"\u00e9"}', 'latin1').toString('base64');
    expect(await contextSent(given)).toBe(given);
  });

  it.each([
    ['{"id":12345678901234567890, "n": 1.0}', '{', '"id":12345678901234567890, "n": 1.0}'],
    ['{ }', '{', ' }'],
    [
      ' {"a":"\\"custom\\":{","b":[{"custom":{}}],\n"custom" : { "own":1e2 } }',
      ' {"a":"\\"custom\\":{","b":[{"custom":{}}],\n"custom" : {',
      ' "own":1e2 } }',
    ],
    ['{"c\\u0075stom":{}}', '{"c\\u0075stom":{', '}}'],
    ['{"custom":{"baggage":"own=1"}}', '{"custom":{', '"baggage":"own=1"}}'],
  ])('adds the trace to %s and changes nothing else', async (text, start, end) => {
    const sent = await contextSent(Buffer.from(text).toString('base64'));
    const written = Buffer.from(String(sent), 'base64').toString();
    expect(written.startsWith(start)).toBe(true);
    expect(written.endsWith(end)).toBe(true);
    const { custom } = JSON.parse(written) as { custom: Record<string, unknown> };
    expect(custom['sentry-trace']).toMatch(/^[0-9a-f]{32}-[0-9a-f]{16}-1$/);
    expect(custom).toMatchObject(
      (JSON.parse(text) as { custom?: Record<string, unknown> }).custom ?? {},
    );
  });
});
