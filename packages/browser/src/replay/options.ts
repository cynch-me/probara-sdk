import type { Pattern, ProbaraEvent } from '@probara/error-core';
import type { ReplayPrivacyOptions } from '@probara/vis-capture/replay';

export interface ReplayRecordingEvent {
  type: number;
  timestamp: number;
  data: { tag: string; payload: unknown };
}

export interface ReplayOptions {
  stickySession?: boolean;
  minReplayDuration?: number;
  maxReplayDuration?: number;
  flushMinDelay?: number;
  flushMaxDelay?: number;
  useCompression?: boolean;
  workerUrl?: string;
  maskAllText?: boolean;
  maskAllInputs?: boolean;
  blockAllMedia?: boolean;
  mask?: readonly string[];
  unmask?: readonly string[];
  block?: readonly string[];
  unblock?: readonly string[];
  ignore?: readonly string[];
  maskAttributes?: readonly string[];
  maskFn?: (text: string) => string;
  networkDetailAllowUrls?: readonly Pattern[];
  networkDetailDenyUrls?: readonly Pattern[];
  networkCaptureBodies?: boolean;
  networkRequestHeaders?: readonly string[];
  networkResponseHeaders?: readonly string[];
  mutationBreadcrumbLimit?: number;
  mutationLimit?: number;
  slowClickTimeout?: number;
  slowClickIgnoreSelectors?: readonly string[];
  beforeAddRecordingEvent?: (event: ReplayRecordingEvent) => ReplayRecordingEvent | null;
  beforeErrorSampling?: (event: ProbaraEvent) => boolean;
  onError?: (error: unknown) => void;
}

export interface NetworkDetail {
  allows: readonly Pattern[];
  denies: readonly Pattern[];
  bodies: boolean;
  requestHeaders: readonly string[];
  responseHeaders: readonly string[];
}

export interface ReplaySettings {
  sticky: boolean;
  minDuration: number;
  maxDuration: number;
  flushDelay: number;
  compression: boolean;
  workerUrl: string | undefined;
  privacy: ReplayPrivacyOptions;
  network: NetworkDetail;
  mutationBreadcrumbLimit: number;
  mutationLimit: number;
  slowClickTimeout: number;
  slowClickIgnored: string;
}

const MAX_MIN_DURATION_MS = 50_000;
const MAX_DURATION_MS = 3_600_000;
const SLOW_CLICK_TIMEOUT_MS = 7000;
const HEADERS = ['content-length', 'content-type', 'accept'];

const withDefaults = (names: readonly string[] = []): string[] => [
  ...HEADERS,
  ...names.map((name) => name.toLowerCase()),
];

export function replaySettings(options: ReplayOptions): ReplaySettings {
  const { mask = [], unmask = [], block = [], unblock = [], ignore = [] } = options;
  const { maskAttributes, maskFn } = options;
  return {
    sticky: options.stickySession !== false,
    minDuration: Math.min(options.minReplayDuration ?? 4999, MAX_MIN_DURATION_MS),
    maxDuration: Math.min(options.maxReplayDuration ?? MAX_DURATION_MS, MAX_DURATION_MS),
    flushDelay: Math.min(
      options.flushMinDelay ?? 5000,
      options.flushMaxDelay ?? Math.max(options.flushMinDelay ?? 0, 5500),
    ),
    compression: options.useCompression !== false,
    workerUrl: options.workerUrl,
    privacy: {
      maskAllText: options.maskAllText !== false,
      maskAllInputs: options.maskAllInputs !== false,
      blockAllMedia: options.blockAllMedia !== false,
      mask: ['.sentry-mask', '[data-sentry-mask]', ...mask],
      unmask: ['.sentry-unmask', '[data-sentry-unmask]', ...unmask],
      block: ['.sentry-block', '[data-sentry-block]', ...block],
      unblock: ['.sentry-unblock', '[data-sentry-unblock]', ...unblock],
      ignore: ['.sentry-ignore', '[data-sentry-ignore]', ...ignore],
      ...(maskAttributes === undefined ? {} : { maskAttributes }),
      ...(maskFn === undefined ? {} : { maskFn }),
    },
    network: {
      allows: options.networkDetailAllowUrls ?? [],
      denies: options.networkDetailDenyUrls ?? [],
      bodies: options.networkCaptureBodies !== false,
      requestHeaders: withDefaults(options.networkRequestHeaders),
      responseHeaders: withDefaults(options.networkResponseHeaders),
    },
    mutationBreadcrumbLimit: options.mutationBreadcrumbLimit ?? 750,
    mutationLimit: options.mutationLimit ?? 10_000,
    slowClickTimeout: Math.min(
      options.slowClickTimeout ?? SLOW_CLICK_TIMEOUT_MS,
      SLOW_CLICK_TIMEOUT_MS,
    ),
    slowClickIgnored: (options.slowClickIgnoreSelectors ?? []).join(', '),
  };
}
