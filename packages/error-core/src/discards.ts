/** The counts of what the SDK dropped, sent as client reports. */
import { BYTE_CATEGORIES } from './transport.js';
import type { DataCategory, DiscardReason, DiscardedEvents } from './transport.js';

/** The server refuses a client report that totals more discarded events than this. */
const MAX_REPORT_QUANTITY = 10_000;
/** And one with an entry over this, which the byte counts reach long before. */
const MAX_REPORT_BYTES = 1_000_000;

export interface Discards {
  add(reason: DiscardReason, category: DataCategory, quantity: number): void;
  /**
   * Takes the counts as the reports to send: the bytes apart from the items, whose cap they would
   * use up by themselves. What does not fit waits for the next time.
   */
  take(): DiscardedEvents[][];
}

export function createDiscards(): Discards {
  const counts = new Map<string, DiscardedEvents>();

  function report(bytes: boolean): DiscardedEvents[] {
    const taken: DiscardedEvents[] = [];
    let room = bytes ? Infinity : MAX_REPORT_QUANTITY;
    for (const [key, entry] of counts) {
      if (BYTE_CATEGORIES.includes(entry.category) !== bytes) continue;
      const quantity = Math.min(entry.quantity, bytes ? MAX_REPORT_BYTES : room);
      if (quantity === 0) break;
      taken.push({ ...entry, quantity });
      room -= quantity;
      if (quantity === entry.quantity) counts.delete(key);
      else entry.quantity -= quantity;
    }
    return taken;
  }

  return {
    add(reason, category, quantity) {
      const key = `${reason}:${category}`;
      const entry = counts.get(key);
      if (entry === undefined) counts.set(key, { reason, category, quantity });
      else entry.quantity += quantity;
    },
    take: () => [report(false), report(true)].filter((entries) => entries.length > 0),
  };
}
