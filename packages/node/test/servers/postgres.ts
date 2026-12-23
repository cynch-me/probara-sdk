/** The minimum of the PostgreSQL protocol: every query answers one row, `id` 1, or fails when it says `broken`. */
import { serveTcp, type FakeServer } from './tcp.js';

const SSL_REQUEST = 80877103;
const INT4 = 23;
const TEXT = 25;

const int32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
};
const int16 = (value: number): Buffer => {
  const bytes = Buffer.alloc(2);
  bytes.writeInt16BE(value);
  return bytes;
};
const text = (value: string): Buffer => Buffer.from(`${value}\0`);
const message = (type: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);
};

const READY = message('Z', Buffer.from('I'));
const ROW = [int16(1), int32(1), Buffer.from('1')];
const COLUMNS = message(
  'T',
  int16(1),
  text('id'),
  int32(0),
  int16(0),
  int32(INT4),
  int16(4),
  int32(-1),
  int16(0),
);

function failure(sql: string): Buffer {
  return message(
    'E',
    Buffer.from('S'),
    text('ERROR'),
    Buffer.from('C'),
    text('42P01'),
    Buffer.from('M'),
    text(`relation does not exist: ${sql}`),
    Buffer.from([0]),
  );
}

const isBroken = (sql: string): boolean => sql.includes('broken');

const tagOf = (sql: string): string => (/^commit/i.test(sql) ? 'COMMIT' : 'SELECT 1');

export interface FakePostgres extends FakeServer {
  queries: string[];
}

export async function startPostgres(): Promise<FakePostgres> {
  const queries: string[] = [];
  const server = await serveTcp((socket) => {
    let started = false;
    let failed = false;
    const statements = new Map<string, string>();
    let current = '';
    const answers: Record<string, (body: Buffer) => Buffer[]> = {
      Q(body) {
        const sql = body.toString('utf8', 0, body.length - 1);
        queries.push(sql);
        return isBroken(sql)
          ? [failure(sql), READY]
          : [COLUMNS, message('D', ...ROW), message('C', text(tagOf(sql))), READY];
      },
      P(body) {
        const [name = '', sql = ''] = body.toString('utf8').split('\0', 2);
        queries.push(sql);
        statements.set(name, sql);
        current = sql;
        failed = isBroken(sql);
        return failed ? [failure(sql)] : [message('1')];
      },
      B(body) {
        const [, name = ''] = body.toString('utf8').split('\0', 2);
        current = statements.get(name) ?? current;
        return [message('2')];
      },
      D(body) {
        if (body[0] !== 'S'.charCodeAt(0)) return [COLUMNS];
        const count = new Set(current.match(/\$\d+/g)).size;
        const types = Array.from({ length: count }, () => int32(TEXT));
        return [message('t', int16(count), ...types), COLUMNS];
      },
      E: () => [message('D', ...ROW), message('C', text(tagOf(current)))],
      C: () => [message('3')],
      S() {
        failed = false;
        return [READY];
      },
    };
    return (pending) => {
      if (!started) {
        if (pending.length < 8 || pending.length < pending.readInt32BE(0)) return 0;
        if (pending.readInt32BE(4) === SSL_REQUEST) socket.write('N');
        else {
          started = true;
          socket.write(
            Buffer.concat([
              message('R', int32(0)),
              message('S', text('server_version'), text('17.0')),
              message('K', int32(1), int32(2)),
              READY,
            ]),
          );
        }
        return pending.readInt32BE(0);
      }
      if (pending.length < 5) return 0;
      const size = pending.readInt32BE(1) + 1;
      if (pending.length < size) return 0;
      const type = String.fromCharCode(pending[0] ?? 0);
      if (!failed || type === 'S') {
        const answer = answers[type]?.(pending.subarray(5, size)) ?? [];
        if (answer.length > 0) socket.write(Buffer.concat(answer));
      }
      return size;
    };
  });
  return Object.assign(server, { queries });
}
