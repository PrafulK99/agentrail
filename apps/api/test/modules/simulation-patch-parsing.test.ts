import { constants } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  listPatchFiles,
  readPatchFile,
  readPatchFilePage,
} from '../../src/modules/simulations/patch-parsing.js';

/**
 * A patch git actually printed, with the run images' own command, over one of
 * each shape a file's change can take (see the fixtures README).
 */
const stored = readFileSync(
  fileURLToPath(
    new URL('../fixtures/simulations/changes.diff', import.meta.url),
  ),
);

/**
 * Storage hands a patch over in chunks of whatever size it likes, so a line --
 * or one character of it -- can end in the next chunk.
 */
async function* inChunksOf(
  bytes: Uint8Array,
  size: number,
): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) {
    yield await Promise.resolve(bytes.subarray(at, at + size));
  }
}

describe('reading a stored patch', () => {
  it('names each file and how it changed, the way git said it', async () => {
    expect(await listPatchFiles(inChunksOf(stored, 7))).toEqual([
      // Quoted by git, byte by byte, and decoded back to its name.
      {
        path: 'café.txt',
        status: 'added',
        binary: false,
        linesAdded: 1,
        linesRemoved: 0,
      },
      // Ended with a tab by git, which is not part of the name.
      {
        path: 'has space.txt',
        status: 'added',
        binary: false,
        linesAdded: 1,
        linesRemoved: 0,
      },
      {
        path: 'kept.txt',
        status: 'modified',
        binary: false,
        linesAdded: 2,
        linesRemoved: 1,
      },
      // No `---`/`+++` lines: only the header names it.
      {
        path: 'logo.png',
        status: 'added',
        binary: true,
        linesAdded: 0,
        linesRemoved: 0,
      },
      {
        path: 'new-name.txt',
        previousPath: 'old-name.txt',
        status: 'renamed',
        binary: false,
        linesAdded: 1,
        linesRemoved: 1,
      },
      {
        path: 'removed.txt',
        status: 'deleted',
        binary: false,
        linesAdded: 0,
        linesRemoved: 1,
      },
      {
        path: 'run.bash',
        status: 'modified',
        binary: false,
        linesAdded: 0,
        linesRemoved: 0,
      },
    ]);
  });

  it('hands back each file exactly as stored, and nothing more', async () => {
    const files = await listPatchFiles(inChunksOf(stored, 7));
    const parts = await Promise.all(
      files.map((file) => readPatchFile(inChunksOf(stored, 7), file.path)),
    );
    expect(parts.join('')).toBe(stored.toString('utf8'));
    expect(
      await readPatchFile(inChunksOf(stored, 7), 'never-changed.txt'),
    ).toBeUndefined();
  });

  it('lists a change of type once, and hands back both of its parts', async () => {
    // What git printed, with the images' command, for two files an agent
    // replaced with symlinks, one of them binary: each old file deleted and
    // the new one added, both under one `diff --git` line.
    const text = [
      'diff --git a/a.txt b/a.txt',
      'deleted file mode 100644',
      'index 5626abf..0000000',
      '--- a/a.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-one',
      'diff --git a/a.txt b/a.txt',
      'new file mode 120000',
      'index 0000000..47dc3e3',
      '--- /dev/null',
      '+++ b/a.txt',
      '@@ -0,0 +1 @@',
      '+AGENTS.md',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const binary = [
      'diff --git a/logo.png b/logo.png',
      'deleted file mode 100644',
      'index 029ace0fcbb58feb758971feed0457fd34dbb60b..0000000000000000000000000000000000000000',
      'GIT binary patch',
      'literal 0',
      'HcmV?d00001',
      '',
      'literal 16',
      'XcmeAS@N?(olHy`uVBq!ia0vnc8m<D~',
      '',
      'diff --git a/logo.png b/logo.png',
      'new file mode 120000',
      'index 0000000..47dc3e3',
      '--- /dev/null',
      '+++ b/logo.png',
      '@@ -0,0 +1 @@',
      '+AGENTS.md',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const patch = Buffer.from(text + binary, 'utf8');

    expect(await listPatchFiles(inChunksOf(patch, 7))).toEqual([
      {
        path: 'a.txt',
        status: 'modified',
        binary: false,
        linesAdded: 1,
        linesRemoved: 1,
      },
      // Partly bytes, so, as for any binary file, no lines are counted.
      {
        path: 'logo.png',
        status: 'modified',
        binary: true,
        linesAdded: 0,
        linesRemoved: 0,
      },
    ]);
    expect(await readPatchFile(inChunksOf(patch, 7), 'a.txt')).toBe(text);
    expect(await readPatchFile(inChunksOf(patch, 7), 'logo.png')).toBe(binary);
  });

  it('lists two files that git headed alike as two', async () => {
    // What git printed, with the images' command, for an agent that renamed
    // `y` to `z b/y b/z` and added `y b/z`: a path may hold ` b/`, so both
    // sections begin with the same `diff --git` line.
    const added = [
      'diff --git a/y b/z b/y b/z',
      'new file mode 100644',
      'index 0000000..f1a5da2',
      '--- /dev/null',
      '+++ b/y b/z\t',
      '@@ -0,0 +1 @@',
      '+planted',
      '',
    ].join('\n');
    const renamed = [
      'diff --git a/y b/z b/y b/z',
      'similarity index 100%',
      'rename from y',
      'rename to z b/y b/z',
      '',
    ].join('\n');
    const patch = Buffer.from(added + renamed, 'utf8');

    expect(await listPatchFiles(inChunksOf(patch, 7))).toEqual([
      {
        path: 'y b/z',
        status: 'added',
        binary: false,
        linesAdded: 1,
        linesRemoved: 0,
      },
      {
        path: 'z b/y b/z',
        previousPath: 'y',
        status: 'renamed',
        binary: false,
        linesAdded: 0,
        linesRemoved: 0,
      },
    ]);
    expect(await readPatchFile(inChunksOf(patch, 7), 'y b/z')).toBe(added);
    expect(await readPatchFile(inChunksOf(patch, 7), 'z b/y b/z')).toBe(
      renamed,
    );
  });

  it("reads no further than the next file's first line", async () => {
    const part = [
      'diff --git a/kept.txt b/kept.txt',
      'index 1111111..2222222 100644',
      '--- a/kept.txt',
      '+++ b/kept.txt',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '',
    ].join('\n');
    // The next file could be a bundle of any size; none of it is needed.
    async function* patch(): AsyncGenerator<Uint8Array> {
      yield await Promise.resolve(
        Buffer.from(`${part}diff --git a/next.js b/next.js\n`),
      );
      throw new Error('read on into the next file');
    }

    expect(await readPatchFile(patch(), 'kept.txt')).toBe(part);
  });

  it('keeps a character whole when a chunk ends inside it', async () => {
    const patch = Buffer.from(
      [
        'diff --git a/menu.txt b/menu.txt',
        'index 1111111..2222222 100644',
        '--- a/menu.txt',
        '+++ b/menu.txt',
        '@@ -1 +1 @@',
        '-crème',
        '+crème brûlée',
        '',
      ].join('\n'),
      'utf8',
    );
    // One byte at a time splits every two-byte character in half.
    expect(await readPatchFile(inChunksOf(patch, 1), 'menu.txt')).toBe(
      patch.toString('utf8'),
    );
  });

  it('counts a line longer than any string this runtime can hold', async () => {
    const after = [
      'diff --git a/kept.txt b/kept.txt',
      'index 1111111..2222222 100644',
      '--- a/kept.txt',
      '+++ b/kept.txt',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '',
    ].join('\n');
    // A minified bundle added as one line, handed over a mebibyte at a time.
    async function* patch(): AsyncGenerator<Uint8Array> {
      yield Buffer.from(
        [
          'diff --git a/bundle.min.js b/bundle.min.js',
          'new file mode 100644',
          'index 0000000..3333333',
          '--- /dev/null',
          '+++ b/bundle.min.js',
          '@@ -0,0 +1 @@',
          '+',
        ].join('\n'),
      );
      const mebibyte = Buffer.alloc(2 ** 20, 'x');
      for (let left = constants.MAX_STRING_LENGTH; left > 0; left -= 2 ** 20) {
        yield await Promise.resolve(mebibyte);
      }
      yield Buffer.from(`\n${after}`);
    }

    expect(await listPatchFiles(patch())).toEqual([
      {
        path: 'bundle.min.js',
        status: 'added',
        binary: false,
        linesAdded: 1,
        linesRemoved: 0,
      },
      {
        path: 'kept.txt',
        status: 'modified',
        binary: false,
        linesAdded: 1,
        linesRemoved: 1,
      },
    ]);
    expect(await readPatchFile(patch(), 'kept.txt')).toBe(after);
  }, 60_000);

  // An agent reads a long file's part a page at a time; each page reads only
  // as far as itself, never the rest of the file or the files after it.
  it("reads one page of a file's part and no further", async () => {
    const part = [
      'diff --git a/big.txt b/big.txt',
      'new file mode 100644',
      'index 0000000..1111111',
      '--- /dev/null',
      '+++ b/big.txt',
      '@@ -0,0 +1,60 @@',
      ...Array.from({ length: 60 }, (_, index) => `+line ${String(index)}`),
      '',
    ].join('\n');
    async function* patch(): AsyncGenerator<Uint8Array> {
      yield await Promise.resolve(Buffer.from(part.slice(0, 400)));
      throw new Error('read past the page');
    }

    expect(
      await readPatchFilePage(patch(), 'big.txt', { from: 20, limit: 100 }),
    ).toEqual({ text: part.slice(20, 120), more: true });
    const last = await readPatchFilePage(
      inChunksOf(Buffer.from(part), 64),
      'big.txt',
      { from: part.length - 10, limit: 100 },
    );
    expect(last).toEqual({ text: part.slice(part.length - 10), more: false });
  });

  it('ends a page before a character it would split, and the next page starts with it', async () => {
    const part = [
      'diff --git a/e.txt b/e.txt',
      '--- a/e.txt',
      '+++ b/e.txt',
      '@@ -1 +1 @@',
      `+${'x'.repeat(30)}😀 tail`,
      '',
    ].join('\n');
    const read = (from: number) =>
      readPatchFilePage(inChunksOf(Buffer.from(part), 7), 'e.txt', {
        from,
        // The page would end between the emoji's two halves.
        limit: part.indexOf('😀') + 1,
      });

    const first = await read(0);
    expect(first?.text).toBe(part.slice(0, part.indexOf('😀')));
    const second = await read(first?.text.length ?? 0);
    expect(second?.text.startsWith('😀')).toBe(true);
    expect(`${first?.text ?? ''}${second?.text ?? ''}`).toBe(part);
  });
});
