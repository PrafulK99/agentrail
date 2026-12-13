import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extract } from 'tar-stream';

/**
 * What the agent left behind, read out of the stored archive.
 *
 * The archive is the code as the agent left it, with `node_modules`
 * excluded by the runner before it was made -- on a measured run that is the
 * difference between 832 KB and 28 KB. Nothing here is stored: the archive is
 * read on the way out, exactly as the event stream is.
 *
 * **Read as a stream, never extracted.** No temp directory, no subprocess, no
 * file written anywhere. An archive has no ceiling on what it may contain, so
 * the entries are counted as they pass rather than held.
 *
 * **What this cannot tell you.** A run that started from a repository has a
 * baseline, and comparing against it needs the git history that the archive
 * carries but this service cannot read. So the status of each file is known
 * only for a run that started from an empty project, where the baseline is
 * empty and every file is one the agent added. For a repository run the files
 * are listed and their status says it is undetermined, with the reason --
 * an absence we chose is not the same as an absence we observed.
 */

export interface ArchivedFile {
  /** Relative to the workspace root, with no leading `./`. */
  readonly path: string;
  readonly byteCount: number;
  /**
   * Lines in the file as stored. Null for what this cannot count: a file
   * holding a NUL byte -- a binary file has no lines, and inventing a number
   * for it would be a number about nothing -- or a symbolic link.
   */
  readonly lineCount: number | null;
  /**
   * What happened to it, where that is knowable. `added` only for a run whose
   * baseline was empty; `undetermined` when a baseline exists and cannot be
   * compared here.
   */
  readonly status: 'added' | 'undetermined';
  /**
   * Where a symbolic link points, present only for one. A link has no
   * content of its own, so its byte count is 0 and its line count null; it is
   * listed as what it is rather than left out without a word.
   */
  readonly linkTarget?: string;
}

export interface ArchiveContents {
  readonly files: readonly ArchivedFile[];
  /**
   * Added lines across every file whose lines could be counted. Null, like
   * removed lines, when a baseline exists and was not compared: the archive
   * holds the repository's lines as well as the agent's, and cannot tell the
   * two apart.
   */
  readonly linesAdded: number | null;
  /**
   * Removed lines. Always 0 for an empty baseline, and null when the baseline
   * exists and was not compared -- which is not the same as nothing removed.
   */
  readonly linesRemoved: number | null;
  /** Present when per-file status could not be established, saying why. */
  readonly undeterminedReason?: string;
}

/**
 * `.git` is in the archive deliberately -- it is what makes a diff derivable
 * later -- but it is history, not work the agent did, so it is not listed as
 * a changed file. Excluded by name rather than silently skipped, so the
 * reason is in one place.
 */
const NOT_THE_AGENT_S_WORK = ['.git/', './.git/'];

export interface ArchiveReadRequest {
  readonly body: AsyncIterable<Uint8Array>;
  /**
   * Whether the run started from a repository. With no repository the
   * baseline is empty, so every file in the archive is one the agent created
   * and the count is exact.
   */
  readonly hadRepository: boolean;
}

/** One page of the archive's listing, in the order the archive holds it. */
export interface ArchivePage {
  readonly files: readonly ArchivedFile[];
  /** Whether listed entries follow this page. */
  readonly more: boolean;
  readonly undeterminedReason?: string;
}

const UNDETERMINED_REASON =
  'this run started from a repository, and comparing against that ' +
  'baseline needs the git history the archive carries but this ' +
  'service cannot read';

/** What one regular file's bytes say about it, counted as they pass. */
function countedFile(
  stream: NodeJS.ReadableStream,
  done: (counted: { byteCount: number; lineCount: number | null }) => void,
): void {
  let bytes = 0;
  let newlines = 0;
  let endsWithNewline = true;
  let binary = false;
  stream.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    for (const byte of chunk) {
      if (byte === 0x0a) newlines += 1;
      else if (byte === 0x00) binary = true;
    }
    endsWithNewline = chunk[chunk.length - 1] === 0x0a;
  });
  stream.on('end', () => {
    done({
      byteCount: bytes,
      // A last line with no newline after it is still a line. An empty file
      // has none at all.
      lineCount: binary
        ? null
        : bytes === 0
          ? 0
          : newlines + (endsWithNewline ? 0 : 1),
    });
  });
  stream.resume();
}

/**
 * Up to `limit` of the archive's listed entries from the `from`-th, in the
 * archive's own order, which a stored archive never changes. Entries before
 * the page pass uncounted, and reading stops as soon as the page is full and
 * one more entry shows that more remain: a page never reads the rest.
 */
export async function readArchivePage(
  request: ArchiveReadRequest & {
    readonly from: number;
    readonly limit: number;
  },
): Promise<ArchivePage> {
  const files: ArchivedFile[] = [];
  const status = request.hadRepository ? 'undetermined' : 'added';
  let listed = 0;
  let more = false;
  const stop = new AbortController();

  const parser = extract();
  parser.on('entry', (header, stream, next) => {
    stream.on('error', () => undefined);
    const isListed =
      (header.type === 'file' || header.type === 'symlink') &&
      !excluded(header.name);
    if (isListed && listed >= request.from + request.limit) {
      more = true;
      stop.abort();
      return;
    }
    const onPage = isListed && listed >= request.from;
    if (isListed) listed += 1;
    if (onPage && header.type === 'symlink') {
      files.push({
        path: normalise(header.name),
        byteCount: 0,
        lineCount: null,
        status,
        linkTarget: header.linkname ?? '',
      });
    }
    if (onPage && header.type === 'file') {
      countedFile(stream, (counted) => {
        files.push({ path: normalise(header.name), ...counted, status });
        next();
      });
      return;
    }
    stream.on('end', next);
    stream.resume();
  });

  try {
    await pipeline(Readable.from(request.body), parser, {
      signal: stop.signal,
    });
  } catch (error) {
    // Stopping on purpose once the page is full is not a failed read.
    if (!(
      stop.signal.aborted && (error as { name?: string }).name === 'AbortError'
    )) {
      throw error;
    }
  }
  return {
    files,
    more,
    ...(request.hadRepository
      ? { undeterminedReason: UNDETERMINED_REASON }
      : {}),
  };
}

export async function readArchiveContents(
  request: ArchiveReadRequest,
): Promise<ArchiveContents> {
  const files: ArchivedFile[] = [];
  const status = request.hadRepository ? 'undetermined' : 'added';

  const parser = extract();
  parser.on('entry', (header, stream, next) => {
    // A body that fails inside a file fails that file's entry too. The
    // pipeline below rejects with the error; unheard here, the entry would
    // throw it again, uncaught.
    stream.on('error', () => undefined);
    if (header.type === 'symlink' && !excluded(header.name)) {
      files.push({
        path: normalise(header.name),
        byteCount: 0,
        lineCount: null,
        status,
        linkTarget: header.linkname ?? '',
      });
    }
    if (header.type !== 'file' || excluded(header.name)) {
      stream.on('end', next);
      stream.resume();
      return;
    }

    countedFile(stream, (counted) => {
      files.push({ path: normalise(header.name), ...counted, status });
      next();
    });
  });

  // `pipeline`, not `.pipe()`: a body that fails partway -- an I/O error, or
  // an object removed between the check and the read -- rejects this read.
  // `.pipe()` forwards data but not the source's errors, so that failure
  // escaped as an uncaught exception and took the process down.
  await pipeline(Readable.from(request.body), parser);

  files.sort((left, right) => left.path.localeCompare(right.path));
  const linesAdded = request.hadRepository
    ? null
    : files.reduce((total, one) => total + (one.lineCount ?? 0), 0);

  return {
    files,
    linesAdded,
    linesRemoved: request.hadRepository ? null : 0,
    ...(request.hadRepository
      ? { undeterminedReason: UNDETERMINED_REASON }
      : {}),
  };
}

function excluded(name: string): boolean {
  return NOT_THE_AGENT_S_WORK.some((prefix) => name.startsWith(prefix));
}

/** `tar -C … -cf … .` writes every path with a `./` on the front. */
function normalise(name: string): string {
  return name.startsWith('./') ? name.slice(2) : name;
}
