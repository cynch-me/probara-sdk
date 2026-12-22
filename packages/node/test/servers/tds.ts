/** The minimum of the protocol of SQL Server: every request answers one row, `id` 1, or fails when it says `broken`. */
import { serveTcp, type FakeServer } from './tcp.js';

const HEADER = 8;
const LAST = 1;
const REPLY = 4;
const LOGIN = 0x10;
const PRELOGIN = 0x12;
const NO_ENCRYPTION = 2;

const name = (value: string): Buffer =>
  Buffer.concat([Buffer.from([value.length]), Buffer.from(value, 'ucs2')]);

const done = (status: number, rows: number): Buffer => {
  const token = Buffer.alloc(13);
  token[0] = 0xfd;
  token.writeUInt16LE(status, 1);
  token.writeUInt32LE(rows, 5);
  return token;
};

function preloginReply(): Buffer {
  const version = [0, 0, 11, 0, 6];
  const encryption = [1, 0, 17, 0, 1];
  return Buffer.from([...version, ...encryption, 0xff, 16, 0, 0, 0, 0, 0, NO_ENCRYPTION]);
}

function loginReply(): Buffer {
  const body = Buffer.concat([
    Buffer.from([1, 0x74, 0, 0, 4]),
    name('fake'),
    Buffer.from([16, 0, 0, 0]),
  ]);
  const size = Buffer.alloc(2);
  size.writeUInt16LE(body.length);
  return Buffer.concat([Buffer.from([0xad]), size, body, done(0, 0)]);
}

function rowReply(): Buffer {
  const columns = Buffer.concat([Buffer.from([0x81, 1, 0, 0, 0, 0, 0, 0, 0, 0x38]), name('id')]);
  return Buffer.concat([columns, Buffer.from([0xd1, 1, 0, 0, 0]), done(0x10, 1)]);
}

function errorReply(): Buffer {
  const message = 'Invalid object name';
  const body = Buffer.concat([
    Buffer.from([208, 0, 0, 0, 1, 16, message.length, 0]),
    Buffer.from(message, 'ucs2'),
    name('fake'),
    name(''),
    Buffer.from([1, 0, 0, 0]),
  ]);
  const size = Buffer.alloc(2);
  size.writeUInt16LE(body.length);
  return Buffer.concat([Buffer.from([0xaa]), size, body, done(2, 0)]);
}

const BROKEN = Buffer.from('broken', 'ucs2');

export function startSqlServer(): Promise<FakeServer> {
  return serveTcp((socket) => {
    let received: Buffer[] = [];
    let settingUp = true;
    return (pending) => {
      if (pending.length < HEADER || pending.length < pending.readUInt16BE(2)) return 0;
      const size = pending.readUInt16BE(2);
      received.push(pending.subarray(HEADER, size));
      if (((pending[1] ?? 0) & LAST) === 0) return size;
      const request = Buffer.concat(received);
      received = [];
      let reply = request.includes(BROKEN) ? errorReply() : rowReply();
      if (pending[0] === PRELOGIN) reply = preloginReply();
      else if (pending[0] === LOGIN) reply = loginReply();
      else if (settingUp) {
        settingUp = false;
        reply = done(0, 0);
      }
      const header = Buffer.from([REPLY, LAST, 0, 0, 0, 0, 1, 0]);
      header.writeUInt16BE(HEADER + reply.length, 2);
      socket.write(Buffer.concat([header, reply]));
      return size;
    };
  });
}
