import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { jsonLines } from '../src/json-lines.js';

it('preserves a leading BOM for both text and byte chunks', async () => {
  const line = '\uFEFF{"answer":42}';
  for (const input of [line, Buffer.from(line)]) {
    const lines: string[] = [];
    for await (const text of jsonLines(Readable.from([input])))
      lines.push(text);
    expect(lines).toEqual([line]);
  }
});
