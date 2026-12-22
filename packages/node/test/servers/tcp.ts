/** A TCP server for the protocols the tests fake, which hands each connection its own reader. */
import { createServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export interface FakeServer {
  port: number;
  close(): void;
}

/**
 * Listens on a free port. `connect` gets each socket and returns what reads its bytes: given all that
 * is pending, it says how many it used, and is called again until it uses none.
 */
export async function serveTcp(
  connect: (socket: Socket) => (pending: Buffer) => number,
): Promise<FakeServer> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    const read = connect(socket);
    let pending = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (let used = read(pending); used > 0; used = read(pending)) {
        pending = pending.subarray(used);
        if (pending.length === 0) break;
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
