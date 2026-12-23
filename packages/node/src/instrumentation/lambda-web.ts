/** What AWS Lambda says of each request to a web function: an HTTP server without a handler. */
import type { Attributes, Integration } from '@probara/error-core';
import { onServed } from './incoming.js';
import { instrumentation, known } from './lifecycle.js';

const BYTES_IN_MIB = 1024 * 1024;

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** Whether this process answered a request already: the first one waited for it to start. */
let isWarm = false;

/**
 * Adds `contexts['aws.lambda']` to the errors of an AWS Lambda web function, and the same to the span
 * of each request: the request id, the endpoint, the memory and whether it was a cold start. On by
 * default; it does nothing outside a web function.
 */
export function awsLambdaWebIntegration(): Integration {
  return instrumentation('AwsLambdaWeb', (client) => {
    if (textOf(process.env['AWS_LAMBDA_HTTP_ENDPOINT']) === undefined) return () => undefined;
    const memory = Number(process.env['AWS_LAMBDA_FUNCTION_MEMORY_SIZE']) * BYTES_IN_MIB;
    const environment = {
      memory_size: memory > 0 ? memory : undefined,
      initialization_type: textOf(process.env['AWS_LAMBDA_INITIALIZATION_TYPE']),
    };
    client.globalScope.setContext('aws.lambda', known(environment));
    const stop = onServed(client, ({ headers }, _response, span) => {
      const context = {
        ...environment,
        cold_start: !isWarm,
        aws_request_id: textOf(headers['lambda-web-request-id']),
        endpoint_name: textOf(headers['lambda-web-endpoint-name']),
      };
      isWarm = true;
      for (const scope of [client.isolationScope, client.scope]) {
        scope.setContext('aws.lambda', known(context));
      }
      const attributes: Attributes = {
        'faas.coldstart': context.cold_start,
        'faas.invocation_id': context.aws_request_id,
        'faas.max_memory': context.memory_size,
        'aws.lambda.web.endpoint_name': context.endpoint_name,
        'aws.lambda.initialization_type': context.initialization_type,
      };
      span?.setAttributes(attributes);
    });
    return () => {
      stop();
      client.globalScope.setContext('aws.lambda', null);
    };
  });
}
