/** The real client of Prisma, as its generator would write it, with a driver that answers from memory. */
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);

interface Runtime {
  getPrismaClient: (config: object) => new (options: object) => PrismaClient;
}

export interface PrismaClient {
  user: { findMany(args: object): Promise<unknown[]> };
  $queryRawUnsafe(sql: string): Promise<unknown>;
  $disconnect(): Promise<void>;
}

const SCHEMA = `
datasource db {
  provider = "sqlite"
}
model User {
  id    Int    @id
  email String
}
`;

const { Module } = (
  globalThis as unknown as { WebAssembly: { Module: new (code: Uint8Array) => object } }
).WebAssembly;

const COMPILER = 'query_compiler_fast_bg';

const config = {
  previewFeatures: [],
  clientVersion: '7.10.1',
  engineVersion: 'test',
  activeProvider: 'sqlite',
  inlineSchema: SCHEMA,
  runtimeDataModel: {
    models: {
      User: {
        dbName: null,
        fields: [
          { name: 'id', kind: 'scalar', type: 'Int' },
          { name: 'email', kind: 'scalar', type: 'String' },
        ],
        uniqueFields: [],
        uniqueIndexes: [],
        primaryKey: null,
      },
    },
    enums: {},
    types: {},
  },
  parameterizationSchema: { strings: [], graph: 'AAAA' },
  compilerWasm: {
    getRuntime: () => Promise.resolve(load(`@prisma/client/runtime/${COMPILER}.sqlite.js`)),
    getQueryCompilerWasmModule() {
      const { wasm } = load(`@prisma/client/runtime/${COMPILER}.sqlite.wasm-base64.js`) as {
        wasm: string;
      };
      return Promise.resolve(new Module(Buffer.from(wasm, 'base64')));
    },
    importName: `./${COMPILER}.js`,
  },
};

const INT32 = 0;
const TEXT = 7;

const driver = {
  provider: 'sqlite',
  adapterName: 'memory',
  queryRaw({ sql }: { sql: string }) {
    if (sql.includes('broken')) return Promise.reject(new Error(`no such table in ${sql}`));
    return Promise.resolve({
      columnNames: ['id', 'email'],
      columnTypes: [INT32, TEXT],
      rows: [[1, 'ada@example.com']],
    });
  },
  executeRaw: () => Promise.resolve(1),
  executeScript: () => Promise.resolve(),
  dispose: () => Promise.resolve(),
  getConnectionInfo: () => ({ supportsRelationJoins: false }),
};

export function openPrisma(): PrismaClient {
  const { getPrismaClient } = load('@prisma/client/runtime/client') as Runtime;
  const Client = getPrismaClient(config);
  return new Client({ adapter: { ...driver, connect: () => Promise.resolve(driver) } });
}
