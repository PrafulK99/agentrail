import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  markFoundSecrets,
  readSeenSecrets,
  secretsIn,
} from '../src/record/found-secrets.js';

/**
 * The live log's stage, fed lines as the envelope hands them on, while the
 * proxy appends to the run's seen-secrets file. Values are made up.
 */

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
  roots.length = 0;
});

async function seenFile(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-found-secrets-'));
  roots.push(root);
  const path = join(root, 'seen-secrets.jsonl');
  await writeFile(path, '');
  return path;
}

async function through(
  stage: ReturnType<typeof markFoundSecrets>,
  line: string,
): Promise<string> {
  const out = new Promise<string>((resolve) => {
    stage.once('data', (chunk: Buffer) => resolve(chunk.toString()));
  });
  stage.write(line);
  return out;
}

const JWT =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.bWFkZS11cC1zaWduYXR1cmUtMDEyMzQ1';
const SEEN = 'prod_live_key_made_up_7f3a9c2e1b';

describe("the live log's stage", () => {
  // Fails if someone takes the stage off the live log, or stops it reading
  // the seen file as the proxy writes it: the live log is stored as it goes.
  it('masks a secret by its shape, and a credential once the proxy has seen it sent', async () => {
    const path = await seenFile();
    const found = new Set<string>();
    const stage = markFoundSecrets(path, undefined, found);

    const before = await through(stage, `{"text":"key ${SEEN} jwt ${JWT}"}\n`);
    expect(before).not.toContain(JWT);
    expect(before).toContain(SEEN);
    expect(before.length).toBe(`{"text":"key ${SEEN} jwt ${JWT}"}\n`.length);

    await appendFile(path, `${JSON.stringify(SEEN)}\n`);
    const after = await through(stage, `{"text":"again ${SEEN}"}\n`);
    expect(after).not.toContain(SEEN);
  });

  // Fails if someone stops handing on what the stage masked: the stored
  // stream no longer holds it, so the record writer would not find it, and
  // the archive would keep it whole.
  it('hands every value it masked to the record writer', async () => {
    const found = new Set<string>();
    const stage = markFoundSecrets(await seenFile(), undefined, found);

    await through(stage, `{"text":"jwt ${JWT}"}\n`);

    expect([...found]).toEqual([JWT]);
  });
});

describe('the seen-secrets file', () => {
  // Fails if someone parses a line the proxy was stopped in the middle of
  // writing: one torn line would end the run's record.
  it('reads whole lines only, and only values long enough to mask everywhere', async () => {
    const path = await seenFile();
    await writeFile(path, `${JSON.stringify(SEEN)}\n"short"\n"torn-ha`);

    expect(await readSeenSecrets(path)).toEqual([SEEN]);
  });
});

describe('a missing seen-secrets file', () => {
  // Fails if someone reads a missing file as "the proxy saw nothing": every
  // credential it saw would be stored unmasked, and nothing would say so.
  it('is a fault, not an empty list', async () => {
    const path = join(await seenFile(), '..', 'gone.jsonl');

    await expect(readSeenSecrets(path)).rejects.toThrow(/ENOENT/u);
  });
});

describe('finding secrets in a large file', () => {
  // Fails if someone reads a file whole (a part past V8's longest string
  // would not be stored) or searches its pieces with no overlap (a secret
  // across two pieces would be missed).
  it('finds a secret that straddles two of the pieces it is read in', async () => {
    const path = join(await seenFile(), '..', 'large.jsonl');
    const pieceBytes = 16 * 1024 * 1024;
    await writeFile(
      path,
      Buffer.concat([
        Buffer.alloc(pieceBytes - 20, 'a'),
        Buffer.from(` ${JWT} `),
        Buffer.alloc(1024, 'b'),
      ]),
    );

    expect(await secretsIn(path)).toEqual([JWT]);
  });
});
