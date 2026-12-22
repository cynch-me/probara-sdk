import type { Client } from '@probara/error-core';

export interface CanvasHost {
  idOf(canvas: HTMLCanvasElement): number | undefined;
  record(data: Record<string, unknown>): void;
}

export type CanvasSampler = (host: CanvasHost) => () => void;

const samplers = /* @__PURE__ */ new WeakMap<Client, CanvasSampler>();

export const canvasSamplerOf = (client: Client): CanvasSampler | undefined => samplers.get(client);

export function setCanvasSampler(client: Client, sampler: CanvasSampler): void {
  samplers.set(client, sampler);
}
