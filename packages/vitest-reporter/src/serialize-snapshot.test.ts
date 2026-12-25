import { describe, expect, it } from 'vitest';
import { serializeSnapshot } from './serialize-snapshot.js';

describe('serializeSnapshot', () => {
  it('prints a value as a Vitest snapshot does: sorted keys, and the kind of each collection', () => {
    expect(serializeSnapshot({ b: new Map([['x', 1]]), a: [undefined] })).toBe(
      'Object {\n  "a": Array [\n    undefined,\n  ],\n  "b": Map {\n    "x" => 1,\n  },\n}',
    );
  });
});
