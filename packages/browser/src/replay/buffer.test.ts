import { describe, expect, it } from 'vitest';
import { createReplayBuffer } from './buffer.js';

const meta = (timestamp: number) => ({ type: 4, timestamp });
const change = (timestamp: number) => ({ type: 3, timestamp });
const times = (events: string[]): number[] =>
  events.map((event) => (JSON.parse(event) as { timestamp: number }).timestamp);

describe('what a replay holds until it is sent', () => {
  it('drops a part only once the next one covers the last minute, and says where the rest starts', () => {
    const buffer = createReplayBuffer();
    for (const event of [change(1), meta(1000), change(2000), meta(61_000), change(62_000)])
      buffer.add(event);
    buffer.trim(120_999);
    expect(buffer.from).toBeUndefined();
    buffer.trim(121_000);
    expect(buffer.from).toBe(61_000);
    expect(times(buffer.take())).toEqual([61_000, 62_000]);
    expect(buffer.empty).toBe(true);
  });

  it('keeps everything in the order it came while nothing is trimmed', () => {
    const buffer = createReplayBuffer();
    for (const event of [change(5), meta(3), change(4), meta(9)]) buffer.add(event);
    expect(times(buffer.take())).toEqual([5, 3, 4, 9]);
  });

  it('says when it holds more than a replay may', () => {
    const buffer = createReplayBuffer();
    const large = { ...change(1), text: 'x'.repeat(10_000_000) };
    expect(buffer.add(large)).toBe(true);
    expect(buffer.add(large)).toBe(false);
  });
});
