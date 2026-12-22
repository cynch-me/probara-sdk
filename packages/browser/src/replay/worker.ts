import { serveCompression } from './compression.js';

serveCompression(globalThis as unknown as Parameters<typeof serveCompression>[0]);
