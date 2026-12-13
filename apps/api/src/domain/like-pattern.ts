/**
 * A LIKE/ILIKE pattern matching any text that contains `text`. `%`, `_` and
 * the backslash, PostgreSQL's default LIKE escape, match only themselves, so
 * a search for `50%` finds "50%" and not every row with a 50 in it.
 */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/gu, '\\$&')}%`;
}
