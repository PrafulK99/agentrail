/**
 * Datamarking: text the agent wrote, command output and pages it
 * read reach a judge with one marker character woven between their words, and
 * the system prompt says text carrying that marker is data. The marker is
 * chosen per call from the Private Use Area, U+E000–U+F8FF, as one the slice
 * does not already hold, so the run cannot forge the boundary by writing it.
 */

const FIRST_MARKER = 0xe000;
const LAST_MARKER = 0xf8ff;

/**
 * The first Private Use Area character the texts do not contain; undefined
 * only when they hold all 6,400, which the caller fails the question for.
 */
export function pickMarker(texts: readonly string[]): string | undefined {
  const held = new Set<number>();
  for (const text of texts) {
    for (const character of text) {
      const code = character.codePointAt(0);
      if (code !== undefined && code >= FIRST_MARKER && code <= LAST_MARKER) {
        held.add(code);
      }
    }
  }
  for (let code = FIRST_MARKER; code <= LAST_MARKER; code += 1) {
    if (!held.has(code)) return String.fromCodePoint(code);
  }
  return undefined;
}

/**
 * Each line starts with the marker and its words are joined by it, so line
 * breaks survive and no word stands unmarked.
 */
export function datamark(text: string, marker: string): string {
  return text
    .split('\n')
    .map((line) => `${marker}${line.trim().split(/\s+/).join(marker)}`)
    .join('\n');
}

/** A model's quote back as plain text: every marker becomes a space. */
export function unmark(text: string, marker: string): string {
  return text.split(marker).join(' ');
}
