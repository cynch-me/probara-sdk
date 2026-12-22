/** The SDK, its ingest and one server for each test of a framework, started and stopped around it. */
import { createServer, type RequestListener } from 'node:http';
import { afterEach, beforeEach } from 'vitest';
import * as Probara from '../src/index.js';
import { startIngest, type FakeIngest } from './ingest.js';
import { listen } from './spans.js';

export interface Fixture {
  readonly ingest: FakeIngest;
  init(options?: Partial<Probara.NodeOptions>): void;
  /** Serves the app on a real socket until the test ends; its origin. */
  serve(app: RequestListener): Promise<string>;
  /** Runs `stop` once the test ends. */
  after(stop: () => unknown): void;
}

export function sdkFixture(): Fixture {
  let ingest: FakeIngest;
  const stops: (() => unknown)[] = [];
  beforeEach(async () => {
    ingest = await startIngest();
  });
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    await Probara.close(1000);
    await ingest.close();
  });
  return {
    get ingest() {
      return ingest;
    },
    init(options = {}) {
      Probara.init({
        dsn: ingest.dsn,
        release: 'api@1.4.0',
        tracesSampleRate: 1,
        onUncaughtException: 'keep-alive',
        ...options,
      });
    },
    async serve(app) {
      const server = await listen(createServer(app));
      stops.push(() => {
        server.close();
      });
      return server.origin;
    },
    after(stop) {
      stops.push(stop);
    },
  };
}
