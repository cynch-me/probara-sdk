/** The spans of GraphQL operations, with the channels of graphql 17 and without them in 16. */
import '../register.js';
import * as graphql17 from 'graphql';
import * as graphql16 from 'graphql16';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, getRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

describe.each([
  ['graphql 17', graphql17],
  ['graphql 16', graphql16 as unknown as typeof graphql17],
])('%s', (_name, library) => {
  const schema = library.buildSchema(`
    type Book { title: String, author: String }
    type Query { book(id: Int, secret: String): Book, broken: String }
  `);
  const { book, broken } = schema.getQueryType()?.getFields() ?? {};
  const { title } = (schema.getType('Book') as graphql17.GraphQLObjectType).getFields();
  if (book !== undefined) book.resolve = () => ({ author: 'Austen' });
  if (title !== undefined) title.resolve = () => Promise.resolve('Emma');
  if (broken !== undefined) {
    broken.resolve = () => {
      throw new Error('no such shelf');
    };
  }
  const run = async (source: string): Promise<string> => {
    const origin = await sdk.serve((_request, response) => {
      void library.graphql({ schema, source }).then((result) => {
        response.end(JSON.stringify(result));
      });
    });
    return getRaw(origin);
  };
  const QUERY = 'query Shelf { book(id: 7, secret: "hush") { title author } }';

  it('records parsing, validating and executing, and names the operation on the request', async () => {
    sdk.init();
    expect(await run(QUERY)).toBe('{"data":{"book":{"title":"Emma","author":"Austen"}}}');
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'http.server GET',
      '  graphql GraphQL parse',
      '  graphql GraphQL validate',
      '  graphql GraphQL query',
    ]);
    const [root] = spans.filter((span) => span.is_segment);
    expect(attribute(root, 'sentry.graphql.operation')).toBe('query Shelf');
    const executed = spans.find((span) => span.name === 'GraphQL query');
    expect(attribute(executed, 'sentry.origin')).toBe('auto.graphql.graphql');
    expect(attribute(executed, 'graphql.operation.type')).toBe('query');
    expect(attribute(executed, 'graphql.operation.name')).toBe('Shelf');
    expect(attribute(executed, 'graphql.processing.type')).toBe('execute');
    expect(JSON.stringify(spans)).not.toContain('hush');
    expect(attribute(executed, 'graphql.document')).toBeUndefined();
  });

  it('sends the document only when asked for, without its literals', async () => {
    sdk.init({ dataCollection: { graphQL: { document: true } } });
    await run(QUERY);
    const spans = await segmentsSent(sdk.ingest);
    const executed = spans.find((span) => span.name === 'GraphQL query');
    expect(attribute(executed, 'graphql.document')).toBe(
      'query Shelf { book(id: *, secret: "*") { title author } }',
    );
  });

  it('sends the variables only when asked for, without secret ones', async () => {
    const source =
      'query Shelf($id: Int, $password: String) { book(id: $id, secret: $password) { author } }';
    const variableValues = { id: 7, password: 'hunter2' };
    const variablesOf = async (options: Partial<Probara.NodeOptions>): Promise<unknown> => {
      sdk.init(options);
      const known = sdk.ingest.received.length;
      const origin = await sdk.serve((_request, response) => {
        void library.graphql({ schema, source, variableValues }).then(() => response.end());
      });
      await getRaw(origin);
      const spans = await segmentsSent(sdk.ingest, known === 0 ? 1 : 2);
      const executed = spans.filter((span) => span.name === 'GraphQL query').at(-1);
      return attribute(executed, 'graphql.variables');
    };
    expect(await variablesOf({})).toBeUndefined();
    expect(await variablesOf({ dataCollection: { graphQL: { variables: true } } })).toBe(
      '{"id":7,"password":"[Filtered]"}',
    );
  });

  it('marks what failed', async () => {
    sdk.init();
    await run('{ broken }');
    await run('{ unknown }');
    await run('{ broken');
    const spans = await segmentsSent(sdk.ingest, 3);
    const failed = spans.filter((span) => span.status === 'error');
    expect(failed.map((span) => [span.name, attribute(span, 'sentry.status.message')])).toEqual([
      ['GraphQL query', 'internal_error'],
      ['GraphQL validate', 'invalid_argument'],
      ['GraphQL parse', 'internal_error'],
    ]);
  });

  it('records the resolvers when asked for, but those that only read a property', async () => {
    sdk.init({ integrations: [Probara.graphqlIntegration({ ignoreResolveSpans: false })] });
    await run(QUERY);
    const spans = await segmentsSent(sdk.ingest);
    const resolvers = spans.filter((span) => span.name === 'GraphQL resolve');
    expect(resolvers.map((span) => attribute(span, 'graphql.field.path')).sort()).toEqual([
      'book',
      'book.title',
    ]);
    const title = resolvers.find((span) => attribute(span, 'graphql.field.name') === 'title');
    expect(attribute(title, 'graphql.field.type')).toBe('String');
    expect(attribute(title, 'graphql.parent.name')).toBe('Book');
    const book = resolvers.find((span) => attribute(span, 'graphql.field.name') === 'book');
    expect(title?.parent_span_id).toBe(book?.span_id);
  });
});
