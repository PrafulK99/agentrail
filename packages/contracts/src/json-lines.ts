/**
 * The lines of a JSON Lines file, read a chunk at a time and split on `\n`
 * only (a `\r` before it is dropped), as the format and the engine split
 * them. Not `readline`: it also ends a line at U+2028 and U+2029, which JSON
 * keeps raw inside a string, so a page holding one -- paddle.com's does --
 * split its observation in two and the scan could never be scored.
 */
export async function* jsonLines(
  input: AsyncIterable<Uint8Array | string>,
  // Include one final empty element after a delimiter, but none for an empty file.
  options: { readonly trailingEmpty?: boolean } = {},
): AsyncGenerator<string> {
  // A character split between two chunks is carried to the next by
  // `stream: true`. Only newly decoded text is searched; the unfinished
  // line is kept in pieces and joined once its newline arrives.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let endedWithLf = false;
  let pieces: string[] = [];
  const line = (text: string) =>
    text.endsWith('\r') ? text.slice(0, -1) : text;
  for await (const chunk of input) {
    const text =
      typeof chunk === 'string'
        ? decoder.decode() + chunk
        : decoder.decode(chunk, { stream: true });
    if (text.length > 0) endedWithLf = text.endsWith('\n');
    let start = 0;
    let end = text.indexOf('\n');
    while (end !== -1) {
      pieces.push(text.slice(start, end));
      yield line(pieces.join(''));
      pieces = [];
      start = end + 1;
      end = text.indexOf('\n', start);
    }
    if (start < text.length) pieces.push(text.slice(start));
  }
  pieces.push(decoder.decode());
  const last = pieces.join('');
  if (last.length > 0) yield last;
  else if (options.trailingEmpty && endedWithLf) yield '';
}
