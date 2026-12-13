import { constants } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  before,
  changedFiles,
  readLines,
} from '../../src/modules/simulation-judging/record-loading.js';

import {
  readCodexSessionSearch,
  CodexSessionLineError,
} from '../../src/modules/simulations/codex-session-search.js';
/**
 * A patch git printed with the run images' own command, over one of each
 * shape a file's change can take (see the fixtures README).
 */
const stored = readFileSync(
  fileURLToPath(
    new URL('../fixtures/simulations/changes.diff', import.meta.url),
  ),
);

/** Storage hands a patch over in chunks of whatever size it likes. */
async function* inChunksOf(
  bytes: Uint8Array,
  size: number,
): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) {
    yield await Promise.resolve(bytes.subarray(at, at + size));
  }
}

describe("reading the agent's diff for judging", () => {
  it('gives back each touched text file as it was before the agent', async () => {
    const changes = await changedFiles(inChunksOf(stored, 7));
    // The files as the workspace archive holds them at the end.
    const atEnd = new Map([
      ['kept.txt', 'one\n2\nthree\nfour\n'],
      ['new-name.txt', 'line a\nline b\nline c\nline d\nline E\n'],
    ]);

    // The binary logo and the mode-only change name no `---`/`+++` sides.
    expect(
      new Map(changes.map((change) => [change.path, before(change, atEnd)])),
    ).toEqual(
      new Map([
        ['café.txt', null],
        ['has space.txt', null],
        ['kept.txt', 'one\ntwo\nthree\n'],
        ['new-name.txt', 'line a\nline b\nline c\nline d\nline e\n'],
        ['removed.txt', 'gone\n'],
      ]),
    );
  });

  it('keeps the deleted file when a symlink replaces it at the same path', async () => {
    const patch = [
      'diff --git a/config b/config',
      'deleted file mode 100644',
      '--- a/config',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-original contents',
      'diff --git a/config b/config',
      'new file mode 120000',
      '--- /dev/null',
      '+++ b/config',
      '@@ -0,0 +1 @@',
      '+target',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const changes = await changedFiles(inChunksOf(Buffer.from(patch), 1));
    expect(changes).toMatchObject([
      { path: 'config', created: false, deleted: true },
    ]);
    expect(before(changes[0]!, new Map())).toBe('original contents\n');
  });

  it('restores a zero-context deletion after an earlier replacement hunk', async () => {
    const patch = [
      'diff --git a/code.txt b/code.txt',
      '--- a/code.txt',
      '+++ b/code.txt',
      '@@ -1 +1 @@',
      '-original',
      '+replacement',
      '@@ -4 +3,0 @@',
      '-removed',
      '',
    ].join('\n');
    const changes = await changedFiles(inChunksOf(Buffer.from(patch), 1));
    const atEnd = new Map([['code.txt', 'replacement\ntwo\nthree\nfive\n']]);
    expect(before(changes[0]!, atEnd)).toBe(
      'original\ntwo\nthree\nremoved\nfive\n',
    );
  });

  it('preserves CRLF and the missing original newline across one-byte chunks', async () => {
    const patch = [
      'diff --git a/code.txt b/code.txt',
      '--- a/code.txt',
      '+++ b/code.txt',
      '@@ -1,3 +1,3 @@',
      ' unchanged\r',
      '-original\r',
      '-last',
      '\\ No newline at end of file',
      '+replacement\r',
      '+last\r',
      '',
    ].join('\n');
    const changes = await changedFiles(inChunksOf(Buffer.from(patch), 1));
    expect(
      before(
        changes[0]!,
        new Map([['code.txt', 'unchanged\r\nreplacement\r\nlast\r\n']]),
      ),
    ).toBe('unchanged\r\noriginal\r\nlast');
  });

  // An agent that downloads and unpacks a toolchain into its folder leaves a
  // patch of hundreds of megabytes; one line it wrote, in a file it created or
  // one that was there before, can be longer than any string this runtime
  // can hold.
  it('reads a patch holding a line longer than any string this runtime can hold', async () => {
    const mebibyte = Buffer.alloc(2 ** 20, 'x');
    async function* hugeLine(): AsyncGenerator<Uint8Array> {
      for (let left = constants.MAX_STRING_LENGTH; left > 0; left -= 2 ** 20) {
        yield await Promise.resolve(mebibyte);
      }
    }
    const header = (lines: string[]) => Buffer.from(lines.join('\n'));
    async function* patch(): AsyncGenerator<Uint8Array> {
      yield header([
        'diff --git a/sdk/bundle.min.js b/sdk/bundle.min.js',
        'new file mode 100644',
        'index 0000000..3333333',
        '--- /dev/null',
        '+++ b/sdk/bundle.min.js',
        '@@ -0,0 +1 @@',
        '+',
      ]);
      yield* hugeLine();
      yield header([
        '',
        'diff --git a/app.js b/app.js',
        'index 4444444..5555555 100644',
        '--- a/app.js',
        '+++ b/app.js',
        '@@ -1 +1 @@',
        '-const before = 1;',
        '+',
      ]);
      yield* hugeLine();
      yield header([
        '',
        'diff --git a/kept.txt b/kept.txt',
        'index 1111111..2222222 100644',
        '--- a/kept.txt',
        '+++ b/kept.txt',
        '@@ -1 +1 @@',
        '-old',
        '+new',
        '',
      ]);
    }

    const changes = await changedFiles(patch());

    expect(changes.map((change) => change.path)).toEqual([
      'sdk/bundle.min.js',
      'app.js',
      'kept.txt',
    ]);
    // `before` counts the lines it replaces, so one line stands for the long one.
    expect(before(changes[1]!, new Map([['app.js', 'x\n']]))).toBe(
      'const before = 1;\n',
    );
    expect(before(changes[2]!, new Map([['kept.txt', 'new\n']]))).toBe('old\n');
  }, 60_000);
});

describe('reading JSONL parts of a stored Codex attempt', () => {
  const record = JSON.stringify({
    type: 'session_meta',
    payload: { text: 'a\u2028b\u2029c' },
  });
  const lines = (text: string) => readLines(inChunksOf(Buffer.from(text), 1));

  it('keeps Unicode separators across one-byte chunks with LF, CRLF or no final delimiter', async () => {
    expect(await lines(record)).toEqual([record]);
    expect(await lines(record + '\n')).toEqual([record, '']);
    expect(await lines(record + '\r\n')).toEqual([record, '']);
  });

  it('rejects a terminated malformed session record and tolerates an interrupted final write', async () => {
    const terminated = await lines('{\n');
    expect(() => readCodexSessionSearch(terminated)).toThrow(
      CodexSessionLineError,
    );
    expect(readCodexSessionSearch(await lines('{'))).toEqual(new Map());
    expect(await lines('')).toEqual([]);
  });
});
