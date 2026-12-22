/**
 * Node's own failures: the code, errno and syscall of system errors, child processes that exit
 * with an error, and worker threads that an error ended.
 */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { ChildProcess } from 'node:child_process';
import type { Worker } from 'node:worker_threads';
import type { Integration } from '@probara/error-core';
import { errorMonitor } from 'node:events';
import { instrumentation } from './instrumentation/lifecycle.js';
import { currentClient, sendsDefaultPii } from './sdk.js';

interface SystemError {
  code: string;
  errno: number;
  syscall: string;
  path?: unknown;
  dest?: unknown;
}

function isSystemError(value: unknown): value is SystemError {
  if (!(value instanceof Error)) return false;
  const error = value as Error & Partial<SystemError>;
  return (
    typeof error.code === 'string' &&
    typeof error.errno === 'number' &&
    typeof error.syscall === 'string'
  );
}

/**
 * `contexts.node_system_error`: the `code`, `errno` and `syscall` of the Node system error
 * captured, with its `path` and `dest` only with `sendDefaultPii`.
 */
export function nodeSystemErrorIntegration(): Integration {
  return {
    name: 'NodeSystemError',
    processEvent(event, hint) {
      const error = hint.originalException;
      if (!isSystemError(error)) return event;
      const paths = sendsDefaultPii()
        ? {
            ...(typeof error.path === 'string' ? { path: error.path } : {}),
            ...(typeof error.dest === 'string' ? { dest: error.dest } : {}),
          }
        : {};
      return {
        ...event,
        contexts: {
          ...event.contexts,
          node_system_error: {
            code: error.code,
            errno: error.errno,
            syscall: error.syscall,
            ...paths,
          },
        },
      };
    },
  };
}

/**
 * A `child_process` breadcrumb for each child process that exits with a code other than 0, is
 * killed by a signal or fails to start: its file, code and signal, never its arguments.
 */
export function childProcessIntegration(): Integration {
  return {
    name: 'ChildProcess',
    setup(client) {
      const onSpawn = (message: unknown) => {
        if (currentClient() !== client) {
          unsubscribe('child_process', onSpawn);
          return;
        }
        const child = (message as { process?: ChildProcess }).process;
        if (child === undefined) return;
        child.on('exit', (code, signal) => {
          if (code === 0 || currentClient() !== client) return;
          const spawnfile = child.spawnfile;
          client.addBreadcrumb({
            category: 'child_process',
            level: 'warning',
            message:
              code === null
                ? `Child process killed with signal '${signal ?? ''}'`
                : `Child process exited with code '${String(code)}'`,
            data: { spawnfile, code, signal },
          });
        });
        child.on('error', (error) => {
          if (currentClient() !== client) return;
          client.addBreadcrumb({
            category: 'child_process',
            level: 'error',
            message: `Child process errored with '${error.message}'`,
            data: { spawnfile: child.spawnfile },
          });
        });
      };
      subscribe('child_process', onSpawn);
    },
  };
}

/**
 * Sends the error that ended a worker thread, which reaches the app only as an `error` event of the
 * `Worker`. Who listens to that event still gets it, and a worker without listeners still fails the
 * process. An SDK started inside the worker sends its own.
 */
export function workerThreadsIntegration(): Integration {
  return instrumentation('WorkerThreads', (client) => {
    const onWorker = (message: unknown) => {
      const { worker } = message as { worker?: Worker };
      if (worker === undefined || currentClient() !== client) return;
      let { threadId } = worker;
      worker.on('online', () => ({ threadId } = worker));
      worker.on(errorMonitor, (error: unknown) => {
        if (currentClient() !== client) return;
        client.captureException(error, {
          mechanism: { type: 'auto.node.worker_threads', handled: false, data: { threadId } },
        });
      });
    };
    subscribe('worker_threads', onWorker);
    return () => unsubscribe('worker_threads', onWorker);
  });
}
