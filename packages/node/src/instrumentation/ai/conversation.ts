import { AsyncLocalStorage } from 'node:async_hooks';
import { onSpanStart, type Client, type Integration, type Scope } from '@probara/error-core';
import { currentClient } from '../../sdk.js';
import { instrumentation } from '../lifecycle.js';

const CONVERSATION = 'gen_ai.conversation.id';
const ofIsolation = new WeakMap<Scope, string>();
const ofAgent = new AsyncLocalStorage<string>();

const isolationOf = (client: Client): Scope => client.telemetry.scopes.isolationOf(client.scope);

export function setConversationId(id: string | null): void {
  const client = currentClient();
  if (client === undefined) return;
  if (id === null) ofIsolation.delete(isolationOf(client));
  else ofIsolation.set(isolationOf(client), id);
}

export function inConversation<T>(id: string | undefined, run: () => T): T {
  return id === undefined ? run() : ofAgent.run(id, run);
}

export function conversationIdIntegration(): Integration {
  return instrumentation('ConversationId', (client) =>
    onSpanStart(client, (span) => {
      const { 'sentry.op': op, [CONVERSATION]: own } = span.attributes;
      if (own !== undefined || typeof op !== 'string' || !op.startsWith('gen_ai.')) return;
      span.setAttribute(CONVERSATION, ofAgent.getStore() ?? ofIsolation.get(isolationOf(client)));
    }),
  );
}
