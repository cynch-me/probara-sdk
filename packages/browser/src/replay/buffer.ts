const META = 4;
const WINDOW_MS = 60_000;
const MAX_SIZE = 20_000_000;

interface Part {
  from: number;
  playable: boolean;
  events: string[];
  size: number;
}

export interface ReplayBuffer {
  readonly empty: boolean;
  readonly from: number | undefined;
  add(event: { type: number; timestamp: number }): boolean;
  trim(now: number): void;
  take(): string[];
}

export function createReplayBuffer(): ReplayBuffer {
  let parts: Part[] = [];
  let from: number | undefined;
  return {
    get empty() {
      return parts.length === 0;
    },
    get from() {
      return from;
    },
    add(event) {
      let part = parts.at(-1);
      const opens = event.type === META;
      if (part === undefined || (opens && part.playable)) {
        part = { from: event.timestamp, playable: false, events: [], size: 0 };
        parts.push(part);
      }
      part.playable ||= opens;
      const json = JSON.stringify(event);
      part.events.push(json);
      part.size += json.length;
      return parts.reduce((sum, { size }) => sum + size, 0) <= MAX_SIZE;
    },
    trim(now) {
      while (parts[1] !== undefined && parts[1].from <= now - WINDOW_MS) {
        parts.shift();
        from = parts[0]?.from;
      }
    },
    take() {
      const events = parts.flatMap((part) => part.events);
      parts = [];
      from = undefined;
      return events;
    },
  };
}
