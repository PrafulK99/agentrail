import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  readArchiveContents,
  readArchivePage,
} from '../../src/modules/simulations/workspace-archive-reading.js';
import { buildTar } from '../support/tar.js';

/**
 * Reading back the code an agent left behind.
 *
 * The archive here is **real**: a Claude Code run that was asked for two
 * TypeScript files and produced them, stored through the blob store this
 * runtime writes to. `tar -tvf` on it shows exactly `./greet.ts` at 76 bytes
 * and `./greet.test.ts` at 290, which is what the assertions below are
 * against -- an invented tar would prove the reader against my idea of what
 * the runner writes rather than against what it writes.
 */

function archive(): Buffer {
  return readFileSync(
    fileURLToPath(
      new URL('../fixtures/simulations/workspace.tar', import.meta.url),
    ),
  );
}

function bytes(body: Buffer): AsyncIterable<Uint8Array> {
  return Readable.from([new Uint8Array(body)]);
}

describe('reading a stored workspace archive', () => {
  it('lists what the agent wrote, with real sizes and line counts', async () => {
    const contents = await readArchiveContents({
      body: bytes(archive()),
      hadRepository: false,
    });

    // The directory entry is not a file and does not appear.
    expect(contents.files.map((one) => one.path)).toEqual([
      'greet.test.ts',
      'greet.ts',
    ]);
    // The byte counts `tar -tvf` reports for this archive.
    expect(contents.files.map((one) => one.byteCount)).toEqual([290, 76]);
    expect(contents.files.every((one) => (one.lineCount ?? 0) > 0)).toBe(true);
  });

  /**
   * A run that names no repository starts in an empty project, so the
   * baseline is empty and every file is one the agent created. That makes the
   * count exact rather than approximate.
   *
   * A run that started from a repository has a baseline, and comparing
   * against it needs the git history the archive carries and this service
   * cannot read. The files are still listed; what is not known says so.
   *
   * The rule: an absence we chose is not an absence we observed,
   * and reporting `-0` here would report something nobody
   * measured.
   */
  it('calls every file added against an empty baseline, and invents no status against a real one', async () => {
    const empty = await readArchiveContents({
      body: bytes(archive()),
      hadRepository: false,
    });

    expect(empty.files.every((one) => one.status === 'added')).toBe(true);
    expect(empty.linesAdded).toBe(
      empty.files.reduce((total, one) => total + (one.lineCount ?? 0), 0),
    );
    // Nothing can have been removed from an empty baseline.
    expect(empty.linesRemoved).toBe(0);
    expect(empty.undeterminedReason).toBeUndefined();

    const contents = await readArchiveContents({
      body: bytes(archive()),
      hadRepository: true,
    });

    expect(contents.files).toHaveLength(2);
    expect(contents.files.every((one) => one.status === 'undetermined')).toBe(
      true,
    );
    // Not zero. Zero would claim nothing was removed.
    expect(contents.linesRemoved).toBeNull();
    // Nor a count of every line in the checkout: the repository's lines and
    // the agent's are indistinguishable here, so nothing is claimed.
    expect(contents.linesAdded).toBeNull();
    expect(contents.undeterminedReason).toContain('git history');
  });

  /**
   * `.git` is in the archive deliberately -- the runner keeps it so a diff
   * stays derivable later -- but it is history, not work the agent did. The
   * real archive above came from a run with no repository and holds no
   * `.git`, so this one is built with it, under both spellings a tar can use.
   */
  it('leaves git history out of the agent work', async () => {
    const built = buildTar([
      ['./greet.ts', Buffer.from('export const greet = 1;\n', 'utf8')],
      ['./.git/HEAD', Buffer.from('ref: refs/heads/main\n', 'utf8')],
      ['.git/config', Buffer.from('[core]\n', 'utf8')],
    ]);

    const contents = await readArchiveContents({
      body: bytes(built),
      hadRepository: false,
    });
    expect(contents.files.map((one) => one.path)).toEqual(['greet.ts']);
  });

  /**
   * A file with no trailing newline still has a last line, an empty file has
   * none, and a binary file has no lines to count -- reporting a number for
   * it would be a number about nothing.
   */
  it('counts lines honestly, including the cases that have none', async () => {
    const built = buildTar([
      ['no-trailing-newline.txt', Buffer.from('one\ntwo', 'utf8')],
      ['empty.txt', Buffer.alloc(0)],
      ['binary.bin', Buffer.from([0x01, 0x00, 0x02, 0x0a])],
    ]);

    const contents = await readArchiveContents({
      body: bytes(built),
      hadRepository: false,
    });
    const byPath = Object.fromEntries(
      contents.files.map((one) => [one.path, one.lineCount]),
    );

    expect(byPath['no-trailing-newline.txt']).toBe(2);
    expect(byPath['empty.txt']).toBe(0);
    expect(byPath['binary.bin']).toBeNull();
    // A file whose lines cannot be counted contributes none to the total
    // rather than a guess.
    expect(contents.linesAdded).toBe(2);
  });

  /**
   * A symbolic link has no content to count, but it is something the agent
   * left, so it is listed as a link to where it points rather than skipped
   * without a word.
   */
  it('lists a symbolic link as a link', async () => {
    const built = buildTar([
      ['greet.ts', Buffer.from('export const greet = 1;\n', 'utf8')],
      ['latest.ts', Buffer.alloc(0), 'greet.ts'],
    ]);

    const contents = await readArchiveContents({
      body: bytes(built),
      hadRepository: false,
    });

    expect(contents.files.find((one) => one.path === 'latest.ts')).toEqual({
      path: 'latest.ts',
      byteCount: 0,
      lineCount: null,
      status: 'added',
      linkTarget: 'greet.ts',
    });
  });

  /**
   * The stored body failing partway -- an I/O error, or an object removed
   * between the store's existence check and its lazy open -- fails this read.
   * It must not escape as an uncaught error, which ends the whole process:
   * neither from the body nor from the file whose content it cuts off.
   */
  it('rejects the read when the stored body fails partway', async () => {
    // A header and the first 100 bytes of the file it announces.
    const built = buildTar([['greet.ts', Buffer.alloc(2048, 'x')]]);
    function* failing(): Generator<Uint8Array> {
      yield new Uint8Array(built.subarray(0, 512 + 100));
      throw new Error('EIO: i/o error, read');
    }

    await expect(
      readArchiveContents({
        body: Readable.from(failing()),
        hadRepository: false,
      }),
    ).rejects.toThrow('EIO: i/o error, read');
  });

  // A page is read for an agent, a page at a time: reading the whole archive
  // for each would cost every page as much as the last.
  it('lists one page in archive order and reads no further than one entry past it', async () => {
    const entry = (name: string) =>
      buildTar([[name, Buffer.from(`${name}\n`)]]).subarray(0, 1024);
    async function* stored(): AsyncGenerator<Uint8Array> {
      for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) {
        yield await Promise.resolve(new Uint8Array(entry(name)));
      }
      throw new Error('read past the page');
    }

    const page = await readArchivePage({
      body: stored(),
      hadRepository: false,
      from: 1,
      limit: 2,
    });
    expect(page).toEqual({
      files: [
        { path: 'b.txt', byteCount: 6, lineCount: 1, status: 'added' },
        { path: 'c.txt', byteCount: 6, lineCount: 1, status: 'added' },
      ],
      more: true,
    });

    const last = await readArchivePage({
      body: bytes(
        buildTar(
          ['a.txt', 'b.txt', 'c.txt'].map(
            (name) => [name, Buffer.from(`${name}\n`)] as const,
          ),
        ),
      ),
      hadRepository: false,
      from: 2,
      limit: 2,
    });
    expect(last.files.map((file) => file.path)).toEqual(['c.txt']);
    expect(last.more).toBe(false);
  });
});
