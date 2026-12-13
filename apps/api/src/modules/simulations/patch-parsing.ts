/**
 * The patch a run image stores, split into one entry per file.
 *
 * It is what `git diff --binary` printed. What is derived -- the path, how the
 * file changed, the counted lines -- is read from git's own header lines,
 * which is the only place a patch says them; a file's part of the patch is
 * handed back as stored, decoded as UTF-8 (a byte that is not UTF-8 reads as
 * U+FFFD), and nothing here re-renders it.
 *
 * **Read as a stream, never whole.** A patch has no ceiling on its size, as
 * nothing a run records does, so it is read a line at a time: listing it holds
 * one file's header lines, and reading one file holds that file's part alone.
 * Nor does a line have a ceiling -- a minified file can be one line of
 * megabytes -- so a line that is only counted is never held.
 */

export type PatchFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface PatchFile {
  readonly path: string;
  /** Where a renamed file was before. */
  readonly previousPath?: string;
  readonly status: PatchFileStatus;
  /** Git printed the bytes, not lines; nothing is counted. */
  readonly binary: boolean;
  readonly linesAdded: number;
  readonly linesRemoved: number;
}

export const BINARY_PATCH = 'GIT binary patch';
export const OLD_PATH = '--- ';
export const NEW_PATH = '+++ ';
export const NULL_PATH = '/dev/null';
export const DIFF_HEADER = 'diff --git ';

/**
 * Every file the patch touches, in the order git printed them. A change of
 * type -- a file that became a symlink or a submodule, or the reverse -- is
 * printed as the old one deleted and the new one added, both under the same
 * `diff --git` line, and is listed once, as modified. Two different files can
 * print the same line too, as a path may hold ` b/`, so parts are joined only
 * when they name the same file.
 */
export async function listPatchFiles(
  body: AsyncIterable<Uint8Array>,
): Promise<PatchFile[]> {
  const files: PatchFile[] = [];
  // Whether the section being read repeats the last one's `diff --git` line.
  let repeated = false;
  for await (const { file, continued } of sectionsOf(body)) {
    const last = files.at(-1);
    if (repeated && last?.path === file.path) {
      files[files.length - 1] = joined(last, file);
    } else {
      files.push(file);
    }
    repeated = continued;
  }
  return files;
}

/** The two parts of a change of type, as the one file they change. */
function joined(first: PatchFile, second: PatchFile): PatchFile {
  const binary = first.binary || second.binary;
  return {
    path: second.path,
    status: 'modified',
    binary,
    // A part printed as bytes has no lines, so, as for any binary file, none
    // are counted.
    linesAdded: binary ? 0 : first.linesAdded + second.linesAdded,
    linesRemoved: binary ? 0 : first.linesRemoved + second.linesRemoved,
  };
}

/**
 * One file's part of the patch, exactly as stored: from its `diff --git` line
 * up to the next file's, which for a change of type takes in both of its
 * parts. Reading stops there. Undefined when the patch does not touch that
 * path.
 */
export async function readPatchFile(
  body: AsyncIterable<Uint8Array>,
  path: string,
): Promise<string | undefined> {
  const parts: string[] = [];
  for await (const { text, continued } of sectionsOf(body, path)) {
    if (text !== undefined) parts.push(text);
    if (parts.length > 0 && !continued) break;
  }
  return parts.length === 0 ? undefined : parts.join('');
}

/**
 * One page of a file's part of the patch: from character `from`, at most
 * `limit`, ending before a character it would split. Reading stops as soon as
 * the page is held and one more character shows that the part goes on, so a
 * page never reads the rest of a file or the files after it. Undefined when
 * the patch does not touch that path.
 */
export async function readPatchFilePage(
  body: AsyncIterable<Uint8Array>,
  path: string,
  page: { readonly from: number; readonly limit: number },
): Promise<{ text: string; more: boolean } | undefined> {
  // A page may end one unit early to keep a character whole, so it needs to
  // see two units past its end to know whether more remain.
  const enough = page.from + page.limit + 2;
  const parts: string[] = [];
  let held = 0;
  let cut = false;
  for await (const { text, continued, stopped } of sectionsOf(
    body,
    path,
    (heldNow) => held + heldNow >= enough,
  )) {
    if (text !== undefined) {
      parts.push(text);
      held += text.length;
    }
    cut = stopped;
    if (stopped || (parts.length > 0 && !continued)) break;
  }
  if (parts.length === 0) return undefined;
  const whole = parts.join('');
  let end = Math.min(page.from + page.limit, whole.length);
  const last = whole.charCodeAt(end - 1);
  if (end < whole.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: whole.slice(page.from, end), more: cut || end < whole.length };
}

/** What a file's header lines say about it. */
type FileDescription = Omit<PatchFile, 'linesAdded' | 'linesRemoved'>;

/**
 * One file's part of the patch. Everything before the first hunk -- or before
 * the bytes of a binary file -- describes the file; everything from it on is
 * the file's lines, even one that happens to begin `+++`.
 */
class Section {
  private readonly descriptionLines: string[] = [];
  private description: FileDescription | undefined;
  private binary = false;
  private added = 0;
  private removed = 0;
  /** The stored text, held only while this could be the file asked for. */
  private text: string[] | undefined;
  private textLength = 0;

  constructor(
    readonly header: string,
    rawHeader: string,
    private readonly wanted: string | undefined,
  ) {
    this.text = wanted === undefined ? undefined : [rawHeader];
  }

  add(line: string, raw: string): void {
    if (this.text) {
      this.text.push(raw);
      this.textLength += raw.length;
    }
    if (this.description === undefined) {
      if (line.startsWith('@@') || line.startsWith(BINARY_PATCH)) {
        this.binary ||= line.startsWith(BINARY_PATCH);
        this.describe();
        return;
      }
      if (line.startsWith('Binary files ')) this.binary = true;
      this.descriptionLines.push(line);
      return;
    }
    // A binary file's bytes are printed as base85 lines, which are not lines
    // of the file.
    if (this.binary) return;
    if (line.startsWith('+')) this.added += 1;
    else if (line.startsWith('-')) this.removed += 1;
  }

  /**
   * Whether the next line is needed whole: a header line describes the file,
   * and the file asked for is handed back as stored. Any other line is only
   * counted by its first character.
   */
  keepsWholeLines(): boolean {
    return this.description === undefined || this.text !== undefined;
  }

  /** How much of the file asked for is held; 0 until it is known to be it. */
  heldOfWanted(): number {
    return this.description !== undefined && this.text !== undefined
      ? this.textLength
      : 0;
  }

  finish(): { file: PatchFile; text: string | undefined } {
    const description = this.description ?? this.describe();
    return {
      file: {
        ...description,
        linesAdded: this.added,
        linesRemoved: this.removed,
      },
      text: this.text?.join(''),
    };
  }

  /**
   * Read once the header lines are over, at the first hunk or at the end of a
   * file that has none. From then on the text is kept only for the file that
   * was asked for.
   */
  private describe(): FileDescription {
    const description = describeFile(
      this.header,
      this.descriptionLines,
      this.binary,
    );
    this.description = description;
    if (description.path !== this.wanted) this.text = undefined;
    return description;
  }
}

function describeFile(
  header: string,
  lines: readonly string[],
  binary: boolean,
): FileDescription {
  const valueOf = (prefix: string) =>
    lines.find((line) => line.startsWith(prefix))?.slice(prefix.length);
  const has = (prefix: string) => lines.some((line) => line.startsWith(prefix));

  const renamedFrom = valueOf('rename from ');
  const renamedTo = valueOf('rename to ');
  const before = valueOf(OLD_PATH);
  const after = valueOf(NEW_PATH);

  return {
    // A binary file or a mode change has no `---`/`+++` lines, and only the
    // header names it.
    path:
      (renamedTo === undefined ? undefined : unquote(renamedTo)) ??
      (after === undefined ? undefined : sidePath(after, 'b/')) ??
      (before === undefined ? undefined : sidePath(before, 'a/')) ??
      headerPath(header.slice(DIFF_HEADER.length)),
    ...(renamedFrom === undefined
      ? {}
      : { previousPath: unquote(renamedFrom) }),
    status: has('new file mode ')
      ? 'added'
      : has('deleted file mode ')
        ? 'deleted'
        : renamedFrom === undefined
          ? 'modified'
          : 'renamed',
    binary,
  };
}

/**
 * The patch, one file at a time. Text before the first `diff --git` line
 * belongs to no file, as git never prints any. A section is `continued` when
 * the next begins with the same `diff --git` line, as the second part of a
 * change of type does.
 */
async function* sectionsOf(
  body: AsyncIterable<Uint8Array>,
  wanted?: string,
  /** Given how much of the wanted file is held: stop reading here. */
  enough?: (held: number) => boolean,
): AsyncGenerator<{
  file: PatchFile;
  text: string | undefined;
  continued: boolean;
  /** Reading stopped inside this section, so its text is not all of it. */
  stopped: boolean;
}> {
  let section: Section | undefined;
  const lines = linesOf(body, () => section?.keepsWholeLines() ?? false);
  for await (const raw of lines) {
    const line = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    if (line.startsWith(DIFF_HEADER)) {
      if (section) {
        yield {
          ...section.finish(),
          continued: line === section.header,
          stopped: false,
        };
      }
      section = new Section(line, raw, wanted);
    } else {
      section?.add(line, raw);
      if (section && enough?.(section.heldOfWanted())) {
        yield { ...section.finish(), continued: false, stopped: true };
        return;
      }
    }
  }
  if (section) yield { ...section.finish(), continued: false, stopped: false };
}

/**
 * The stored bytes as lines, each with its own newline, so joining the lines
 * held whole gives back exactly what was stored. A character split across two
 * chunks is decoded once both halves have arrived.
 *
 * `whole` is asked as each line starts, given its first character. A line it
 * does not need whole is held only as far as its first characters -- enough
 * to see whether it starts a file, and then all of it, since a `diff --git`
 * line is only as long as the paths it names.
 */
export async function* linesOf(
  body: AsyncIterable<Uint8Array>,
  whole: (first: string) => boolean,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const line = new LineHolder(whole);
  for await (const chunk of body) {
    const text = decoder.decode(chunk, { stream: true });
    let from = 0;
    while (from < text.length) {
      const newline = text.indexOf('\n', from);
      const to = newline === -1 ? text.length : newline + 1;
      line.add(text.slice(from, to));
      from = to;
      if (newline !== -1) yield line.take();
    }
  }
  line.add(decoder.decode());
  if (line.started) yield line.take();
}

/** As much of the line being read as was asked for. */
class LineHolder {
  started = false;
  private held = '';
  private holdsAll = false;

  constructor(private readonly whole: (first: string) => boolean) {}

  add(piece: string): void {
    if (piece.length === 0) return;
    if (!this.started) {
      this.started = true;
      this.holdsAll = this.whole(piece.charAt(0));
    }
    if (this.holdsAll) {
      this.held += piece;
      return;
    }
    const room = DIFF_HEADER.length - this.held.length;
    if (room <= 0) return;
    this.held += piece.slice(0, room);
    if (this.held === DIFF_HEADER) {
      this.holdsAll = true;
      this.held += piece.slice(room);
    }
  }

  take(): string {
    const held = this.held;
    this.held = '';
    this.started = false;
    return held;
  }
}

/**
 * `a/src/x.ts`, `"b/caf\303\251.txt"` or `/dev/null`. Git ends the path with a
 * tab when it holds a space, so the end is unambiguous.
 */
export function sidePath(value: string, side: 'a/' | 'b/'): string | undefined {
  const raw = value.endsWith('\t') ? value.slice(0, -1) : value;
  if (raw === NULL_PATH) return undefined;
  return unquote(raw).slice(side.length);
}

/**
 * `a/<path> b/<path>`, each side quoted when the path needs it. Without a
 * rename the two paths are the same, which is what makes an unquoted header
 * with a space in it readable at all.
 */
function headerPath(value: string): string {
  if (value.startsWith('"')) {
    return unquote(value.slice(0, closingQuote(value) + 1)).slice(2);
  }
  const length = (value.length - ' b/'.length - 'a/'.length) / 2;
  return value.slice(2, 2 + length);
}

function closingQuote(value: string): number {
  let at = 1;
  while (at < value.length && value.charAt(at) !== '"') {
    at += value.charAt(at) === '\\' ? 2 : 1;
  }
  return at;
}

const ESCAPED: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/**
 * Git quotes a path holding a quote, a backslash, a control character or --
 * by default -- any byte outside ASCII, writing each such byte as an octal
 * escape. The bytes are UTF-8, so they are decoded together.
 */
function unquote(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  const bytes: number[] = [];
  for (let at = 1; at < value.length - 1; at += 1) {
    const char = value.charAt(at);
    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }
    at += 1;
    const next = value.charAt(at);
    if (/[0-7]/.test(next)) {
      bytes.push(Number.parseInt(value.slice(at, at + 3), 8));
      at += 2;
    } else {
      bytes.push(ESCAPED[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}
