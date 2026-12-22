interface WorkerScope {
  onmessage: ((message: { data: [id: number, text: string] }) => void) | null;
  postMessage(message: [id: number, bytes: ArrayBuffer | null], transfer?: ArrayBuffer[]): void;
}

export function serveCompression(scope: WorkerScope): void {
  scope.onmessage = ({ data }) => {
    new Response(new Blob([data[1]]).stream().pipeThrough(new CompressionStream('deflate')))
      .arrayBuffer()
      .then(
        (bytes) => {
          scope.postMessage([data[0], bytes], [bytes]);
        },
        () => {
          scope.postMessage([data[0], null]);
        },
      );
  };
}

export const replayWorkerSource = (): string => `(${serveCompression.toString()})(self)`;

type Bytes = Uint8Array<ArrayBuffer>;

export interface Compressor {
  readonly active: boolean;
  compress(text: string): Promise<Bytes>;
  close(): void;
}

export const plainBytes = (text: string): Bytes => new TextEncoder().encode(text);

function startWorker(workerUrl: string | undefined): Worker {
  if (workerUrl !== undefined) return new Worker(workerUrl);
  if (!globalThis.__PROBARA_NO_WORKER__) {
    const url = URL.createObjectURL(new Blob([replayWorkerSource()], { type: 'text/javascript' }));
    try {
      return new Worker(url);
    } finally {
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 10_000);
    }
  }
  throw new Error('No worker');
}

export function createCompressor(options: {
  enabled: boolean;
  workerUrl: string | undefined;
}): Compressor {
  const waiting = new Map<number, { text: string; done: (bytes: Bytes) => void }>();
  let worker: Worker | undefined;
  let closing = false;
  let nextId = 0;

  function settle(id: number, bytes: ArrayBuffer | null): void {
    const work = waiting.get(id);
    waiting.delete(id);
    work?.done(bytes === null ? plainBytes(work.text) : new Uint8Array(bytes));
    if (closing && waiting.size === 0) worker?.terminate();
  }

  function fail(): void {
    worker?.terminate();
    worker = undefined;
    for (const id of [...waiting.keys()]) settle(id, null);
  }

  if (options.enabled && typeof Worker === 'function' && typeof CompressionStream === 'function') {
    try {
      worker = startWorker(options.workerUrl);
      worker.onmessage = ({ data }: MessageEvent<[number, ArrayBuffer | null]>) => {
        settle(...data);
      };
      worker.onerror = fail;
    } catch {
      worker = undefined;
    }
  }

  return {
    get active() {
      return worker !== undefined;
    },
    compress(text) {
      const target = worker;
      if (target === undefined) return Promise.resolve(plainBytes(text));
      nextId += 1;
      const id = nextId;
      return new Promise((done) => {
        waiting.set(id, { text, done });
        target.postMessage([id, text]);
      });
    },
    close() {
      closing = true;
      if (waiting.size === 0) worker?.terminate();
    },
  };
}
