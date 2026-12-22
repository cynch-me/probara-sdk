/**
 * The id of the tab, kept in `sessionStorage` so it lasts while the tab does and reloads keep it; a
 * new one each time when the storage cannot be used.
 */
import { randomId } from '@probara/error-core';

const STORAGE_KEY = 'probara.session';

const ID = /^[0-9a-f]{32}$/;

export function tabSessionId(): string {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as {
      id?: unknown;
    } | null;
    if (typeof stored?.id === 'string' && ID.test(stored.id)) return stored.id;
  } catch {
    return randomId();
  }
  const id = randomId();
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ id }));
  } catch {
    return id;
  }
  return id;
}
