/** A managed session of Anthropic that asks for one tool, takes its result and ends. */
import { createServer } from 'node:http';
import { elsewhere, listen } from '../spans.js';

type Json = Record<string, unknown>;

export interface SessionServer {
  origin: string;
  sent: Json[];
  close(): void;
}

export async function startSession(input: Json): Promise<SessionServer> {
  const sent: Json[] = [];
  let end = (): void => undefined;
  const server = elsewhere(
    createServer((request, response) => {
      const path = (request.url ?? '').replace(/\?.*$/, '');
      const json = (body: unknown): void => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      if (path.endsWith('/events/stream')) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const say = (event: Json): void => {
          response.write(`event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`);
        };
        response.flushHeaders();
        end = () => {
          say({ type: 'session.status_terminated', id: 'evt_9' });
          response.end();
        };
        setTimeout(() => {
          say({
            type: 'agent.custom_tool_use',
            id: 'evt_1',
            name: 'weather',
            input,
            evaluated_permission: 'allow',
          });
        }, 20);
        return;
      }
      if (request.method === 'POST') {
        let body = '';
        request.on('data', (chunk: Buffer) => (body += chunk.toString()));
        request.on('end', () => {
          sent.push(...(JSON.parse(body) as { events: Json[] }).events);
          json({ data: sent });
          setTimeout(end, 20);
        });
        return;
      }
      json(
        path.endsWith('/events')
          ? { data: [], has_more: false, next_page: null }
          : { id: 'session_1', type: 'session', status: 'running' },
      );
    }),
  );
  const listening = await listen(server);
  return {
    origin: listening.origin,
    sent,
    close() {
      listening.close();
    },
  };
}
