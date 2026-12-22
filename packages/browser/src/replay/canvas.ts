import type { Integration } from '@probara/error-core';
import { setCanvasSampler, type CanvasHost } from './canvas-sampler.js';

export interface ReplayCanvasOptions {
  quality?: 'low' | 'medium' | 'high';
  enableManualSnapshot?: boolean;
  maxCanvasSize?: readonly [width: number, height: number];
}

export interface ReplayCanvasIntegration extends Integration {
  snapshot(canvas?: HTMLCanvasElement): Promise<void>;
}

const QUALITIES = {
  low: { perSecond: 1, webp: 0.25 },
  medium: { perSecond: 2, webp: 0.4 },
  high: { perSecond: 4, webp: 0.5 },
};
const MAX_SIDE = 1280;
const CONTEXT_2D = 0;

function imageOf(
  canvas: HTMLCanvasElement,
  [maxWidth, maxHeight]: readonly [number, number],
  quality: number,
): string {
  const scale = Math.min(1, maxWidth / canvas.width, maxHeight / canvas.height);
  const copy = document.createElement('canvas');
  copy.width = Math.max(1, Math.round(canvas.width * scale));
  copy.height = Math.max(1, Math.round(canvas.height * scale));
  copy.getContext('2d')?.drawImage(canvas, 0, 0, copy.width, copy.height);
  return copy.toDataURL('image/webp', quality);
}

export function replayCanvasIntegration(
  options: ReplayCanvasOptions = {},
): ReplayCanvasIntegration {
  const { perSecond, webp } = QUALITIES[options.quality ?? 'medium'];
  const [width, height] = options.maxCanvasSize ?? [MAX_SIDE, MAX_SIDE];
  const limits = [Math.min(width, MAX_SIDE), Math.min(height, MAX_SIDE)] as const;
  let host: CanvasHost | undefined;
  let taken = new WeakMap<HTMLCanvasElement, string>();

  function take(canvas: HTMLCanvasElement): void {
    const id = host?.idOf(canvas);
    if (id === undefined || canvas.width === 0 || canvas.height === 0) return;
    let image: string;
    try {
      image = imageOf(canvas, limits, webp);
    } catch {
      return;
    }
    if (taken.get(canvas) === image) return;
    taken.set(canvas, image);
    const [head = '', base64 = ''] = image.split(',');
    const type = /^data:([^;]+)/.exec(head)?.[1] ?? 'image/webp';
    const data = [{ rr_type: 'ArrayBuffer', base64 }];
    host?.record({
      id,
      type: CONTEXT_2D,
      commands: [
        { property: 'clearRect', args: [0, 0, canvas.width, canvas.height] },
        {
          property: 'drawImage',
          args: [
            { rr_type: 'ImageBitmap', args: [{ rr_type: 'Blob', data, type }] },
            0,
            0,
            canvas.width,
            canvas.height,
          ],
        },
      ],
    });
  }

  function takeAll(): void {
    for (const canvas of document.querySelectorAll('canvas')) take(canvas);
  }

  return {
    name: 'ReplayCanvas',
    setup(client) {
      setCanvasSampler(client, (given) => {
        host = given;
        taken = new WeakMap();
        // external: a WebGL canvas can be read only in the frame that drew it.
        const timer =
          options.enableManualSnapshot === true
            ? undefined
            : setInterval(() => requestAnimationFrame(takeAll), 1000 / perSecond);
        return () => {
          if (timer !== undefined) clearInterval(timer);
          host = undefined;
        };
      });
    },
    snapshot(canvas) {
      if (canvas === undefined) takeAll();
      else take(canvas);
      return Promise.resolve();
    },
  };
}
