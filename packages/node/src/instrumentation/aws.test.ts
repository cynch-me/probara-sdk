/** The spans of the clients of AWS, against a server that answers as its services do. */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { DynamoDBClient, GetItemCommand } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, elsewhere, listen, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
const digest = createHash('md5').update('secret-body').digest('hex');

async function config() {
  const server = await listen(
    elsewhere(
      createServer((request, response) => {
        request.resume().on('end', () => {
          const target = String(request.headers['x-amz-target'] ?? '');
          response.setHeader('x-amzn-requestid', 'request-1');
          if (request.method === 'GET') {
            response.statusCode = 404;
            response.end('<Error><Code>NoSuchKey</Code><Message>secret-key</Message></Error>');
          } else if (target.includes('DynamoDB')) response.end('{"Item":{"id":{"S":"1"}}}');
          else if (target.includes('SQS'))
            response.end(JSON.stringify({ MessageId: 'message-1', MD5OfMessageBody: digest }));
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
});
