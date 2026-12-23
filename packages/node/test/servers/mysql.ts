/** A MySQL server made with the one mysql2 exports: every query answers one row, `id` 1, or fails when it says `broken`. */
import type { AddressInfo } from 'node:net';
import mysql2 from 'mysql2';
import type { FakeServer } from './tcp.js';

const LONG = 3;
const PROTOCOL_41_WITH_PLAIN_AUTH = 0x000fa28f;

interface ServerConnection {
  serverHandshake(options: object): void;
  on(event: string, listener: (...args: never[]) => void): void;
  writeTextResult(rows: object[], columns: object[]): void;
  writeError(error: { code: number; message: string }): void;
  writeOk(ok?: object): void;
  close(): void;
  sequenceId: number;
}

export interface FakeMysql extends FakeServer {
  queries: string[];
}

export async function startMysql(): Promise<FakeMysql> {
  const queries: string[] = [];
  const connections = new Set<ServerConnection>();
  const server = (
    mysql2 as unknown as {
      createServer(): {
        on(event: 'connection', listener: (connection: ServerConnection) => void): void;
        listen(port: number, host: string, done: () => void): void;
        close(): void;
        _server: { address(): AddressInfo };
      };
    }
  ).createServer();
  server.on('connection', (connection) => {
    connections.add(connection);
    connection.serverHandshake({
      protocolVersion: 10,
      serverVersion: '8.0.0-fake',
      connectionId: 1,
      statusFlags: 2,
      characterSet: 33,
      capabilityFlags: PROTOCOL_41_WITH_PLAIN_AUTH,
      authCallback: undefined,
    });
    connection.on('error', () => undefined);
    connection.on('ping', () => {
      connection.writeOk();
    });
    connection.on('query', (sql: string) => {
      queries.push(sql);
      connection.sequenceId = 1;
      if (sql.includes('broken')) {
        connection.writeError({ code: 1146, message: `Table does not exist: ${sql}` });
        return;
      }
      const id = {
        catalog: 'def',
        schema: 'shop',
        table: 't',
        orgTable: 't',
        name: 'id',
        orgName: 'id',
        characterSet: 63,
        columnLength: 11,
        columnType: LONG,
        type: LONG,
        flags: 0,
        decimals: 0,
      };
      connection.writeTextResult([{ id: 1 }], [id]);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    queries,
    port: server._server.address().port,
    close() {
      for (const connection of connections) connection.close();
      server.close();
    },
  };
}
