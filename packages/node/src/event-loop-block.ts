/**
 * Event loop blocks (Application Not Responding): a worker thread expects a heartbeat from the
 * main thread; when none comes for the threshold, it pauses the main thread through the inspector
 * to read its stack and sends the event itself, since the main thread may never run again.
 */
import { Worker } from 'node:worker_threads';
import type { Integration, ProbaraEvent } from '@probara/error-core';
import { currentClient } from './sdk.js';

/** How long the event loop may block before the event is sent, unless given. */
export const DEFAULT_EVENT_LOOP_BLOCK_THRESHOLD_MS = 5000;
const HEARTBEAT_MS = 50;
const STACK_TIMEOUT_MS = 2000;

export interface EventLoopBlockOptions {
  threshold?: number;
}

interface WorkerData {
  threshold: number;
  heartbeat: number;
  stackTimeout: number;
  url: string;
  headers: Record<string, string>;
  base: ProbaraEvent;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { Session } = require('node:inspector');
const { fileURLToPath } = require('node:url');
const { randomUUID } = require('node:crypto');
const data = workerData;
let last = Date.now();
let reported = false;
parentPort.on('message', () => { last = Date.now(); });
const fileOf = (url) => {
  if (!url.startsWith('file://')) return url;
  try { return fileURLToPath(url); } catch { return url; }
};
const send = (frames) => {
  const eventId = randomUUID().replaceAll('-', '');
  const event = {
    ...data.base,
    event_id: eventId,
    timestamp: Date.now() / 1000,
    level: 'error',
    exception: { values: [{
      type: 'ApplicationNotResponding',
      value: 'Application Not Responding for at least ' + data.threshold + ' ms',
      mechanism: { type: 'ANR', handled: false },
      ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
    }] },
  };
  const payload = Buffer.from(JSON.stringify(event));
  const body = Buffer.concat([
    Buffer.from(JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), sdk: data.base.sdk }) + '\\n'),
    Buffer.from(JSON.stringify({ type: 'event', length: payload.length }) + '\\n'),
    payload,
  ]);
  fetch(data.url, {
    method: 'POST',
    body,
    headers: { 'content-type': 'text/plain;charset=UTF-8', ...data.headers },
  }).catch(() => undefined);
};
const report = () => {
  let session;
  try {
    session = new Session();
    session.connectToMainThread();
  } catch {
    send([]);
    return;
  }
  const scripts = new Map();
  let done = false;
  const finish = (frames) => {
    if (done) return;
    done = true;
    try { session.post('Debugger.resume'); session.disconnect(); } catch {}
    send(frames);
  };
  session.on('Debugger.scriptParsed', (message) => {
    scripts.set(message.params.scriptId, message.params.url);
  });
  session.on('Debugger.paused', (message) => {
    const frames = message.params.callFrames.map((frame) => {
      const filename = fileOf(frame.url || scripts.get(frame.location.scriptId) || '');
      return {
        filename,
        function: frame.functionName || '?',
        lineno: frame.location.lineNumber + 1,
        colno: (frame.location.columnNumber ?? 0) + 1,
        in_app: filename !== '' && !filename.startsWith('node:') && !filename.includes('/node_modules/'),
      };
    }).reverse();
    finish(frames);
  });
  session.post('Debugger.enable');
  session.post('Debugger.pause');
  setTimeout(() => { finish([]); }, data.stackTimeout).unref();
};
const timer = setInterval(() => {
  if (reported || Date.now() - last < data.threshold) return;
  reported = true;
  clearInterval(timer);
  report();
}, data.heartbeat);
`;

/**
 * Sends one \`ApplicationNotResponding\` event a process, with the stack of the main thread, when
 * its event loop blocks for \`threshold\` milliseconds (5000 unless given).
 */
export function eventLoopBlockIntegration(
  options: EventLoopBlockOptions,
  target: { url: string; headers: Record<string, string>; base: ProbaraEvent },
): Integration {
  return {
    name: 'EventLoopBlock',
    setup(client) {
      const workerData: WorkerData = {
        threshold: options.threshold ?? DEFAULT_EVENT_LOOP_BLOCK_THRESHOLD_MS,
        heartbeat: HEARTBEAT_MS,
        stackTimeout: STACK_TIMEOUT_MS,
        ...target,
      };
      let worker: Worker;
      try {
        worker = new Worker(WORKER_SOURCE, { eval: true, workerData });
      } catch {
        return;
      }
      worker.on('error', () => undefined);
      worker.unref();
      const heartbeat = setInterval(() => {
        if (currentClient() !== client) {
          clearInterval(heartbeat);
          void worker.terminate();
          return;
        }
        worker.postMessage(0);
      }, HEARTBEAT_MS);
      heartbeat.unref();
    },
  };
}
