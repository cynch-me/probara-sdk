/** The spans of Prisma, whose real client runs with a driver that answers from memory. */
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { openPrisma } from '../../test/servers/prisma.js';
import { attribute, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();
const inRequest = <T>(run: () => T): T => Probara.startSpan({ name: 'request', op: 'test' }, run);

const open = () => {
  const prisma = openPrisma();
  sdk.after(() => prisma.$disconnect());
  return prisma;
};

describe('prisma', () => {
  it('records each operation around its queries, without their values', async () => {
    sdk.init();
    const prisma = open();
    const users = await inRequest(() =>
      prisma.user.findMany({ where: { email: 'ada@example.com' } }),
    );
    expect(users).toEqual([{ id: 1, email: 'ada@example.com' }]);
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  prisma prisma:client:operation',
      '    prisma prisma:client:serialize',
      '    prisma prisma:client:connect',
      '    prisma prisma:client:compile',
      '    db prisma:client:db_query',
    ]);
    const operation = spans.find(({ name }) => name === 'prisma:client:operation');
    expect(attribute(operation, 'sentry.origin')).toBe('auto.db.prisma');
    expect(attribute(operation, 'method')).toBe('findMany');
    expect(attribute(operation, 'model')).toBe('User');
    const query = spans.find(({ name }) => name === 'prisma:client:db_query');
    expect(attribute(query, 'db.system.name')).toBe('sqlite');
    expect(attribute(query, 'db.query.summary')).toMatch(/^SELECT /);
    expect(JSON.stringify(spans)).not.toContain('ada@example');
  });

  it('replaces the values written in raw queries, and tells what failed', async () => {
    sdk.init({
      integrations: [Probara.prismaIntegration({ ignoreSpanTypes: [/serialize|compile|connect/] })],
    });
    const prisma = open();
    await inRequest(async () => {
      await prisma.$queryRawUnsafe("SELECT * FROM users WHERE email = 'ada@example.com'");
      await expect(prisma.$queryRawUnsafe('SELECT 1 FROM broken')).rejects.toThrow('no such table');
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual([
      'test request',
      '  prisma prisma:client:operation',
      '    db prisma:client:db_query',
      '  prisma prisma:client:operation',
      '    db prisma:client:db_query',
    ]);
    const [first, second] = spans
      .filter(({ name }) => name === 'prisma:client:db_query')
      .sort((a, b) => a.start_timestamp - b.start_timestamp);
    expect(attribute(first, 'db.query.text')).toBe('SELECT * FROM users WHERE email = ?');
    expect(second?.status).toBe('error');
  });

  it('records what an engine outside JavaScript reports, and hands on its logs', async () => {
    sdk.init();
    const logs: unknown[] = [];
    inRequest(() => {
      const { helper } = (
        globalThis as unknown as {
          PRISMA_INSTRUMENTATION: {
            helper: {
              dispatchEngineSpans(
                spans: object[],
                events: unknown[],
                emit: (event: unknown) => void,
              ): void;
            };
          };
        }
      ).PRISMA_INSTRUMENTATION;
      const time = (offset: number) => [Math.floor(Date.now() / 1000), offset];
      helper.dispatchEngineSpans(
        [
          {
            id: 'b',
            parentId: 'a',
            name: 'prisma:engine:db_query',
            kind: 'client',
            startTime: time(2),
            endTime: time(3),
            attributes: { 'db.query.text': "SELECT 'secret'", 'db.system': 'postgresql' },
          },
          {
            id: 'a',
            parentId: null,
            name: 'prisma:engine:query',
            kind: 'internal',
            startTime: time(1),
            endTime: time(4),
          },
        ],
        ['log'],
        (event) => logs.push(event),
      );
    });
    expect(logs).toEqual(['log']);
    const spans = await segmentsSent(sdk.ingest);
    const names = new Map(spans.map((span) => [span.span_id, span.name]));
    const parents = Object.fromEntries(
      spans.map((span) => [span.name, names.get(span.parent_span_id ?? '')]),
    );
    expect(parents).toEqual({
      request: undefined,
      'prisma:engine:query': 'request',
      'prisma:engine:db_query': 'prisma:engine:query',
    });
    expect(JSON.stringify(spans)).not.toContain('secret');
  });

  it('leaves Prisma as it was once the SDK is closed', async () => {
    sdk.init();
    await Probara.close();
    expect(await open().user.findMany({})).toHaveLength(1);
    expect((globalThis as Record<string, unknown>)['PRISMA_INSTRUMENTATION']).toBeUndefined();
  });
});
