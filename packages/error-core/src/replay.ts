import type { ProbaraEvent } from './types.js';

export interface ReplayLink {
  replayId(): string | undefined;
  buffering(): boolean;
}

export interface ReplayEvent extends ProbaraEvent {
  type: 'replay_event';
  replay_id: string;
  replay_type: 'session' | 'buffer';
  segment_id: number;
  replay_start_timestamp?: number;
  urls: string[];
  error_ids: string[];
  trace_ids: string[];
  segment_names?: string[];
}

export type ReplayOutcome = 'sent' | 'waiting' | 'refused' | 'dropped';
