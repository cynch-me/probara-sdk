/**
 * Keeps the tests on this machine: a connection to any other host fails instead of being made, so
 * a client with a wrong option never reaches a real provider. Importing it is enough.
 */
import { Socket } from 'node:net';

const HERE = /^(?:localhost|127(?:\.\d+){3}|::1|::ffff:127(?:\.\d+){3}|0\.0\.0\.0|::)$/;

function hostOf([target, host]: unknown[]): unknown {
  if (Array.isArray(target)) return hostOf(target);
  if (typeof target === 'object' && target !== null) return (target as { host?: unknown }).host;
  return host;
}

const prototype = Socket.prototype as unknown as {
  connect: (this: Socket, ...args: unknown[]) => Socket;
};
const connect = prototype.connect;
prototype.connect = function (...args) {
  const host = hostOf(args);
  if (typeof host !== 'string' || HERE.test(host)) return Reflect.apply(connect, this, args);
  process.nextTick(() => this.destroy(new Error(`No test may reach ${host}`)));
  return this;
};
