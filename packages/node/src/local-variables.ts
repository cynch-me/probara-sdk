/**
 * The local variables of in-app frames, read with the V8 inspector when an exception is thrown:
 * the debugger pauses on each exception (at most `MAX_PAUSES_PER_SECOND`), reads the locals of the
 * frames in the app's files and resumes, and the event of that exception carries them as `vars`.
 */
import { Session } from 'node:inspector';
import { fileURLToPath } from 'node:url';
import {
  collects,
  isInApp,
  type CollectBehavior,
  type Integration,
  type StackFrame,
} from '@probara/error-core';
import { FILTERED } from './privacy.js';
import { currentClient } from './sdk.js';

/** The most pauses a second; past it, exceptions are not paused on for the rest of the second. */
export const MAX_PAUSES_PER_SECOND = 50;
/** The most variables kept per frame. */
export const MAX_VARS_PER_FRAME = 50;
/** The longest string value kept. */
export const MAX_VAR_LENGTH = 200;
/** How many thrown exceptions keep their variables until captured. */
const MAX_REMEMBERED = 20;

interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  description?: string;
  objectId?: string;
  className?: string;
}

interface CallFrame {
  functionName: string;
  url: string;
  location: { scriptId: string; lineNumber: number; columnNumber?: number };
  scopeChain: { type: string; object: RemoteObject }[];
}

interface Paused {
  reason: string;
  data?: RemoteObject;
  callFrames: CallFrame[];
}

type Vars = Record<string, unknown>;

interface FrameVars {
  file: string;
  line: number;
  name: string;
  vars: Vars;
}

function fileOf(url: string): string {
  if (!url.startsWith('file://')) return url;
  try {
    return fileURLToPath(url);
  } catch {
    return url;
  }
}

function valueOf(remote: RemoteObject): unknown {
  if (remote.type === 'undefined') return '<undefined>';
  if (remote.subtype === 'null') return null;
  if (remote.type === 'string') {
    const text = String(remote.value);
    return text.length > MAX_VAR_LENGTH ? `${text.slice(0, MAX_VAR_LENGTH)}…` : text;
  }
  if (remote.type === 'number' || remote.type === 'boolean') return remote.value;
  if (remote.type === 'bigint') return remote.description;
  if (remote.type === 'function') return `<function ${remote.description?.split('(')[0] ?? ''}>`;
  return `<${remote.className ?? remote.subtype ?? remote.type}>`;
}

interface Properties {
  result: { name: string; value?: RemoteObject }[];
}

function properties(session: Session, objectId: string): Properties | undefined {
  let result: Properties | undefined;
  session.post('Runtime.getProperties', { objectId, ownProperties: true }, (error, value) => {
    if (error === null) result = value as Properties;
  });
  return result;
}

/**
 * The local variables of in-app frames, on the frames of the events whose exception was thrown
 * while the integration ran: `vars`, at most 50 a frame, strings cut at 200 characters, objects
 * named by their class. Each exception thrown pauses the process briefly to read them. The values of
 * the variables `collected` leaves out are replaced by `[Filtered]`.
 */
export function localVariablesIntegration(collected: CollectBehavior = true): Integration {
  const remembered = new Map<string, FrameVars[]>();
  let session: Session | undefined;
  return {
    name: 'LocalVariables',
    setup(client) {
      try {
        session = new Session();
        session.connect();
      } catch {
        session = undefined;
        return;
      }
      const active = session;
      const scripts = new Map<string, string>();
      active.on(
        'Debugger.scriptParsed',
        (message: { params: { scriptId: string; url: string } }) => {
          if (message.params.url.startsWith('file://') || message.params.url.startsWith('/')) {
            scripts.set(message.params.scriptId, message.params.url);
          }
        },
      );
      let second = 0;
      let pauses = 0;
      active.on('Debugger.paused', (message: { params: Paused }) => {
        const { reason, data, callFrames } = message.params;
        if (currentClient() !== client) {
          active.post('Debugger.resume');
          active.disconnect();
          return;
        }
        try {
          const now = Math.floor(Date.now() / 1000);
          if (now !== second) {
            second = now;
            pauses = 0;
          }
          pauses += 1;
          const key = data?.description;
          if (pauses > MAX_PAUSES_PER_SECOND || key === undefined) return;
          if (reason !== 'exception' && reason !== 'promiseRejection') return;
          const frames: FrameVars[] = [];
          for (const frame of callFrames) {
            const file = fileOf(
              frame.url === '' ? (scripts.get(frame.location.scriptId) ?? '') : frame.url,
            );
            if (file === '' || !isInApp(file)) continue;
            const local = frame.scopeChain.find((scope) => scope.type === 'local');
            const objectId = local?.object.objectId;
            if (objectId === undefined) continue;
            const read = properties(active, objectId);
            const vars: Vars = {};
            for (const property of (read?.result ?? []).slice(0, MAX_VARS_PER_FRAME)) {
              if (property.value === undefined) continue;
              vars[property.name] = collects(collected, property.name)
                ? valueOf(property.value)
                : FILTERED;
            }
            frames.push({
              file,
              line: frame.location.lineNumber + 1,
              name: frame.functionName,
              vars,
            });
          }
          remembered.delete(key);
          remembered.set(key, frames);
          while (remembered.size > MAX_REMEMBERED) {
            const oldest = remembered.keys().next().value;
            if (oldest === undefined) break;
            remembered.delete(oldest);
          }
        } finally {
          active.post('Debugger.resume');
        }
      });
      active.post('Debugger.enable');
      active.post('Debugger.setPauseOnExceptions', { state: 'all' });
    },
    processEvent(event, hint) {
      const error = hint.originalException;
      const key = error instanceof Error ? error.stack : undefined;
      const frames = key === undefined ? undefined : remembered.get(key);
      if (frames === undefined || frames.length === 0 || event.exception === undefined) {
        return event;
      }
      const withVars = (frame: StackFrame): StackFrame => {
        if (frame.in_app !== true || frame.lineno === undefined) return frame;
        const file = frame.abs_path ?? frame.filename;
        const inFile = frames.filter((candidate) => candidate.file === file);
        const found =
          inFile.find((candidate) => candidate.line === frame.lineno) ??
          inFile.find(
            (candidate) =>
              candidate.name !== '' &&
              (frame.function === candidate.name ||
                frame.function?.endsWith(`.${candidate.name}`) === true),
          );
        return found === undefined ? frame : { ...frame, vars: found.vars };
      };
      const values = event.exception.values;
      const last = values.length - 1;
      return {
        ...event,
        exception: {
          values: values.map((value, index) =>
            index !== last || value.stacktrace === undefined
              ? value
              : { ...value, stacktrace: { frames: value.stacktrace.frames.map(withVars) } },
          ),
        },
      };
    },
  };
}
