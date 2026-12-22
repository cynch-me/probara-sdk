/** A copy of what is sent for Spotlight, the local viewer of what an SDK sends. */
import type { Integration } from '@probara/error-core';

export interface SpotlightOptions {
  /** Where Spotlight listens: `http://localhost:8969/stream` unless given. */
  sidecarUrl?: string;
}

export interface SpotlightIntegration extends Integration {
  forward(envelope: Uint8Array<ArrayBuffer>, send: typeof fetch): void;
}

const SIDECAR_URL = 'http://localhost:8969/stream';

/** How many times in a row it may fail to answer: it was closed, or never opened. */
const MAX_FAILURES = 3;

const TIMEOUT_MS = 5000;

/** Sends each envelope to Spotlight too. For development: the `spotlight` option adds it. */
export function spotlightIntegration(options: SpotlightOptions = {}): SpotlightIntegration {
  const url = options.sidecarUrl ?? SIDECAR_URL;
  let failures = 0;
  return {
    name: 'Spotlight',
    forward(body, send) {
      if (failures >= MAX_FAILURES) return;
      send(url, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/x-sentry-envelope' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).then(
        async (response) => {
          failures = 0;
          await response.body?.cancel();
        },
        () => {
          failures += 1;
        },
      );
    },
  };
}

/** What the `spotlight` option, or `PROBARA_SPOTLIGHT`, asks for: a URL, or whether it is on. */
export function spotlightUrl(
  option: boolean | string | undefined,
  variable: string | undefined,
): string | undefined {
  const asked = option ?? variable;
  if (asked === undefined || asked === false) return undefined;
  if (asked === true || /^(?:1|true|yes|on)$/i.test(asked)) return SIDECAR_URL;
  return /^https?:/i.test(asked) ? asked : undefined;
}
