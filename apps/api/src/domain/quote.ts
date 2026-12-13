/**
 * Checking a model's quote by code: judging's evidence and the Brand Vault's
 * excerpts both count a quote only when it is in the text the model was given.
 */

/** A line of the text a quote is looked for in, with where it came from. */
export interface QuotedLine {
  readonly seq: number;
  readonly text: string;
}

/**
 * The lab's rule: curly quotes become straight, dashes become hyphens, `**`
 * and backticks go, and whitespace goes. A model copying a passage changes
 * these and nothing that matters.
 */
export function normaliseQuote(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, '');
}

/**
 * Where a quote is in the lines, and the line it starts in. A quote may run
 * across lines; it is found in the lines read as one text. The text returned
 * is the lines' own words over that span, not the model's copy: a model that
 * drops the datamark between words (domain/datamark.ts) still matches, and
 * what is stored keeps its spaces.
 */
export function locateQuote(
  quote: string,
  lines: readonly QuotedLine[],
): QuotedLine | undefined {
  const wanted = normaliseQuote(quote);
  if (wanted === '') return undefined;
  let joined = '';
  const origins: { readonly line: number; readonly at: number }[] = [];
  lines.forEach((line, index) => {
    for (const { kept, at } of normalisedCharacters(line.text)) {
      joined += kept;
      origins.push({ line: index, at });
    }
  });
  const start = joined.indexOf(wanted);
  if (start === -1) return undefined;
  const first = origins[start];
  const last = origins[start + wanted.length - 1];
  if (first === undefined || last === undefined) return undefined;
  const firstLine = lines[first.line];
  if (firstLine === undefined) return undefined;
  const text = lines
    .slice(first.line, last.line + 1)
    .map((line, offset) => {
      const from = offset === 0 ? first.at : 0;
      const to =
        first.line + offset === last.line ? last.at + 1 : line.text.length;
      return line.text.slice(from, to);
    })
    .join('\n');
  return { seq: firstLine.seq, text };
}

/**
 * normaliseQuote one character at a time, keeping where each kept character
 * stood in the original text. It drops the same characters in the same
 * order: `**` pairs and backticks, then whitespace.
 */
function normalisedCharacters(
  text: string,
): { readonly kept: string; readonly at: number }[] {
  const kept: { kept: string; at: number }[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const character = text.charAt(at);
    if (character === '*' && text.charAt(at + 1) === '*') {
      at += 1;
      continue;
    }
    if (character === '`' || /\s/.test(character)) continue;
    kept.push({ kept: normaliseQuote(character), at });
  }
  return kept;
}
