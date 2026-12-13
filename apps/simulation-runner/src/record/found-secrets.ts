import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Transform } from 'node:stream';

import { byLength, markedIn } from '@agentrail/simulation-tokens';
import { findSecrets } from '@agentrail/simulation-tokens/found-secrets';

/**
 * The secrets a run picked up that the API never named: each credential the
 * proxy saw the agent or the browser send (written to the run's seen-secrets
 * file, which only the proxy container mounts), and each value a record file
 * holds in a known secret's shape (`findSecrets`). The assignment's
 * `secretValues` are what the run was given; these are what it found.
 *
 * The test key's placeholder is never one of them: it is what the agent was
 * handed in place of the key, worth nothing, and the record says the request
 * was sent with it. It has the real key's shape, so the shape rules find it.
 */

/** The forms the placeholder is sent in: as itself, and as base64(<it>:). */
export function placeholderForms(placeholder: string | undefined): string[] {
  return placeholder === undefined
    ? []
    : [placeholder, Buffer.from(`${placeholder}:`).toString('base64')];
}

/**
 * Each credential in the proxy's seen-secrets file that the marker may
 * replace everywhere. One JSON string per line; a last line with no newline
 * is a write the proxy was stopped in, and is left until it is whole. The
 * file is made with the run's folders, so its absence is a fault.
 */
export async function readSeenSecrets(path: string): Promise<string[]> {
  const text = await readFile(path, 'utf8');
  const whole = text.slice(0, text.lastIndexOf('\n') + 1);
  const values = whole
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown)
    .filter((value): value is string => typeof value === 'string');
  return byLength(values).global;
}

/**
 * The live log's stage: each piece the envelope hands on -- whole lines,
 * always -- with every secret found in it, and every credential the proxy
 * has seen so far, replaced by a marker of the same length. A value printed
 * before the proxy first saw it sent, and in no known shape, reaches the
 * live log; the stored record is masked again once every value is known
 * (`record-writer.ts`). The stored stream is written after this stage, so
 * what it masks is gone from the file the record writer searches: each
 * value is added to `found`, which the caller hands to the record writer, so
 * the archive and every other part are masked with it too.
 */
export function markFoundSecrets(
  seenFile: string,
  placeholder: string | undefined,
  found: Set<string>,
): Transform {
  const kept = new Set(placeholderForms(placeholder));
  return new Transform({
    transform(chunk: Buffer | string, _encoding, done) {
      const text = chunk.toString();
      Promise.all([findSecrets(text), readSeenSecrets(seenFile)]).then(
        ([shaped, seen]) => {
          const values = [...shaped, ...seen].filter((one) => !kept.has(one));
          for (const value of values) found.add(value);
          done(
            null,
            values.length === 0 ? text : markedIn(Buffer.from(text), values),
          );
        },
        // Reading the seen file or finding fails only as itself; the
        // pipeline ends with it, as a failed write would end it.
        (error: Error) => {
          done(error);
        },
      );
    },
  });
}

/** How much of a file is searched at once: well under V8's longest string. */
const PIECE_BYTES = 16 * 1024 * 1024;

/**
 * How far each piece reaches back into the one before: longer than any
 * secret a shape rule finds (a 4096-bit private key is about 3.2 KB), so one
 * that straddles two pieces is whole in the second.
 */
const OVERLAP_BYTES = 64 * 1024;

/**
 * Each secret one record file holds by its shape, searched in pieces so a
 * file of any size is read. Read as `latin1`, so a SQLite or tar file's bytes
 * each stay one character and an ASCII token reads as itself; each value
 * found is turned back into its text from those bytes, as UTF-8, which is how
 * the marker writes it.
 */
export async function secretsIn(path: string): Promise<string[]> {
  const found = new Set<string>();
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(path, {
    highWaterMark: PIECE_BYTES,
  })) {
    const piece = Buffer.concat([tail, chunk as Buffer]);
    for (const value of await findSecrets(piece.toString('latin1'))) {
      found.add(Buffer.from(value, 'latin1').toString('utf8'));
    }
    tail = piece.subarray(Math.max(0, piece.length - OVERLAP_BYTES));
  }
  return [...found];
}
